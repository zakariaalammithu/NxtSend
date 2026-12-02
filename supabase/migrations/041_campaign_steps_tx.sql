-- Migration 041 — Fix-Flows (WF-04, WF-10, WF-16, WF-17, WF-12)
--
--  * WF-04: atomic campaign step replacement.
--    `replace_steps_tx(p_campaign_id, p_steps)` deletes + inserts +
--    bumps the campaign version in ONE transaction, and archives the
--    previous step set into `campaign_step_versions` before replacing
--    it, so a failed replace can never leave a campaign step-less.
--  * WF-10: single-statement batched tag operations (no N+1
--    per-lead update loop, no half-renamed tag on a mid-loop failure).
--  * WF-16: `workspaces.timezone` + `workspace_safety_settings.timezone`
--    (IANA name, e.g. 'Asia/Dhaka'; NULL/empty means UTC).
--  * WF-17: `campaigns.scheduled_start_at` — the campaign stays
--    draft/scheduled until then; the executor must skip it before then.
--  * WF-12: `inbox_drafts` — one autosaved composer draft per
--    (workspace, conversation, user).
--
-- Safe / idempotent: every object is created IF NOT EXISTS (or
-- CREATE OR REPLACE), every column added only when missing, so the
-- file can be re-run against a database that already has part of it.

-- ── WF-04: step versions ────────────────────────────────────────────────

create table if not exists public.campaign_step_versions (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid not null references public.campaigns (id) on delete cascade,
  version integer not null,
  steps jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  unique (campaign_id, version)
);

-- Campaigns get a monotonically-bumped version so a replace can be
-- reasoned about (and so a stale writer can be detected later).
alter table public.campaigns
  add column if not exists steps_version integer not null default 1;

-- ── WF-17: scheduled start ─────────────────────────────────────────────

alter table public.campaigns
  add column if not exists scheduled_start_at timestamptz;

-- ── WF-16: workspace timezone ──────────────────────────────────────────

alter table public.workspaces
  add column if not exists timezone text;

alter table public.workspace_safety_settings
  add column if not exists timezone text;

-- ── WF-12: inbox drafts ────────────────────────────────────────────────

create table if not exists public.inbox_drafts (
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  conversation_id uuid not null references public.conversations (id) on delete cascade,
  user_id uuid not null,
  body text not null default '',
  updated_at timestamptz not null default now(),
  primary key (workspace_id, conversation_id, user_id)
);

-- ── WF-04: atomic step replacement ─────────────────────────────────────

create or replace function public.replace_steps_tx(
  p_campaign_id uuid,
  p_steps jsonb
)
returns setof public.campaign_steps
language plpgsql
security definer
set search_path = public
as $$
declare
  v_version integer;
  v_prev jsonb;
begin
  -- Archive the current step set (if any) BEFORE touching it, so a
  -- failed insert can never destroy the previous sequence.
  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'step_type', step_type,
        'step_order', step_order,
        'delay_hours', delay_hours,
        'subject', subject,
        'content', content,
        'config', coalesce(config, '{}'::jsonb)
      ) order by step_order
    ),
    '[]'::jsonb
  )
  into v_prev
  from public.campaign_steps
  where campaign_id = p_campaign_id;

  -- Bump the version and archive the previous set in the same txn.
  update public.campaigns
    set steps_version = steps_version + 1,
        updated_at = now()
    where id = p_campaign_id
    returning steps_version into v_version;

  if v_version is null then
    raise exception 'campaign not found: %', p_campaign_id;
  end if;

  insert into public.campaign_step_versions (campaign_id, version, steps)
  values (p_campaign_id, v_version - 1, v_prev);

  delete from public.campaign_steps where campaign_id = p_campaign_id;

  -- Any bad row (e.g. an invalid step_type) aborts the whole
  -- transaction here: the delete above is rolled back with it, so
  -- the campaign keeps its previous steps.
  if jsonb_array_length(coalesce(p_steps, '[]'::jsonb)) > 0 then
    insert into public.campaign_steps
      (campaign_id, step_order, step_type, delay_hours, subject, content, config)
    select
      p_campaign_id,
      (row_number() over ())::int,
      (s ->> 'step_type')::public.step_type,
      coalesce((s ->> 'delay_hours')::int, 0),
      s ->> 'subject',
      s ->> 'content',
      coalesce(s -> 'config', '{}'::jsonb)
    from jsonb_array_elements(p_steps) as s;
  end if;

  return query
    select *
    from public.campaign_steps
    where campaign_id = p_campaign_id
    order by step_order;
end;
$$;

-- ── WF-10: distinct tags without a full lead read ─────────────────────

create or replace function public.list_workspace_tags(
  p_workspace_id uuid
)
returns text[]
language sql
security definer
set search_path = public
as $$
  select coalesce(array_agg(distinct t order by t), '{}'::text[])
  from public.leads, unnest(tags) as t
  where workspace_id = p_workspace_id;
$$;

-- ── WF-10: batched tag operations ──────────────────────────────────────
-- Each function is ONE UPDATE statement: either every matching lead
-- is updated or none is (statement atomicity), and the caller gets
-- the exact number of rows changed.

-- Rename a tag on every lead of a workspace.
create or replace function public.rename_workspace_tag(
  p_workspace_id uuid,
  p_from text,
  p_to text
)
returns integer
language sql
security definer
set search_path = public
as $$
  with updated as (
    update public.leads
    set tags = (
      select coalesce(
        array_agg(distinct case when t = p_from then p_to else t end),
        '{}'::text[]
      )
      from unnest(tags) as t
    )
    where workspace_id = p_workspace_id
      and p_from = any (tags)
    returning id
  )
  select count(*)::integer from updated;
$$;

-- Remove a tag from every lead of a workspace.
create or replace function public.delete_workspace_tag(
  p_workspace_id uuid,
  p_tag text
)
returns integer
language sql
security definer
set search_path = public
as $$
  with updated as (
    update public.leads
    set tags = array_remove(tags, p_tag)
    where workspace_id = p_workspace_id
      and p_tag = any (tags)
    returning id
  )
  select count(*)::integer from updated;
$$;

-- Apply a tag to an explicit list of leads (only those missing it).
create or replace function public.apply_tag_to_leads(
  p_workspace_id uuid,
  p_lead_ids uuid[],
  p_tag text
)
returns integer
language sql
security definer
set search_path = public
as $$
  with updated as (
    update public.leads
    set tags = array_append(tags, p_tag)
    where workspace_id = p_workspace_id
      and id = any (p_lead_ids)
      and not (p_tag = any (tags))
    returning id
  )
  select count(*)::integer from updated;
$$;

-- Remove a tag from an explicit list of leads (only those having it).
create or replace function public.remove_tag_from_leads(
  p_workspace_id uuid,
  p_lead_ids uuid[],
  p_tag text
)
returns integer
language sql
security definer
set search_path = public
as $$
  with updated as (
    update public.leads
    set tags = array_remove(tags, p_tag)
    where workspace_id = p_workspace_id
      and id = any (p_lead_ids)
      and p_tag = any (tags)
    returning id
  )
  select count(*)::integer from updated;
$$;
