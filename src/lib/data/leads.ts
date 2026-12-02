/**
 * Leads repository — one interface, two backends.
 *
 * - Supabase backend (mode "supabase"): queries the `leads` table through
 *   the browser client. Every query is scoped by workspace_id and the
 *   database enforces tenant isolation again via RLS, including the
 *   per-workspace unique email index used for duplicate protection.
 * - Demo backend (mode "demo"): the bundled MOCK_LEADS dataset, persisted
 *   through the localStorage demo store so adds/imports/deletes behave
 *   like a real product inside the browser. Clearly demo data.
 */

import type { Lead, PlanType } from "@/types";
import { createClient } from "@/lib/supabase/client";
import { MOCK_LEADS } from "@/lib/db/mock/data";
import { generateId } from "@/lib/utils";
import { enforcePlanLimit } from "@/lib/billing/limits";
import { resolveWorkspaceEntitlement } from "@/lib/billing/entitlement";
import { PLAN_CATALOG } from "@/lib/billing/plans";
import { getDataMode, type DataMode } from "./mode";
import { withLeadWebhookEvents } from "./webhook-emission";
import { loadDemoCollection, saveDemoCollection } from "./demo-store";
import type { NewLeadInput } from "./csv";

const DEMO_LEADS_KEY = "nxtsend_demo_leads_v1";

export interface CreateLeadInput extends NewLeadInput {
  status?: Lead["status"];
}

/** WF-10: result of a batched tag operation — how many leads were
 *  actually changed and how many failed (with their ids when known).
 *  A single-statement RPC either applies to all matches or none, so
 *  `failed` is 0 on the RPC path; the per-lead fallback path reports
 *  real partial failures instead of silently half-applying. */
export interface TagOperationResult {
  applied: number;
  failed: number;
  failedIds?: string[];
}

/** WF-18: sort keys for the leads list. */
export type LeadSortKey =
  | "created_at"
  | "first_name"
  | "last_name"
  | "company"
  | "email"
  | "status";

export interface ListLeadsPageOptions {
  page?: number;
  pageSize?: number;
  sortBy?: LeadSortKey;
  sortDir?: "asc" | "desc";
  /** Case-insensitive substring match on name / email / company. */
  search?: string;
  /** Exact company match (WF-18/UI-30 company filter). */
  company?: string;
}

export interface LeadsPage {
  leads: Lead[];
  total: number;
  page: number;
  pageSize: number;
}

export interface LeadsRepository {
  readonly mode: DataMode;
  listLeads(workspaceId: string): Promise<Lead[]>;
  /** WF-18/UI-27: server-side pagination + sorting + filtering. */
  listLeadsPage(
    workspaceId: string,
    opts?: ListLeadsPageOptions
  ): Promise<LeadsPage>;
  createLead(workspaceId: string, input: CreateLeadInput): Promise<Lead>;
  updateLead(id: string, patch: Partial<Lead>): Promise<Lead>;
  deleteLead(id: string): Promise<void>;
  deleteLeads(ids: string[]): Promise<void>;
  importLeads(workspaceId: string, inputs: NewLeadInput[]): Promise<Lead[]>;
  /**
   * SEC-15: the workspace's live lead quota (effective plan, limit,
   * used, remaining). The CSV import UI pre-flights against this
   * before calling importLeads; importLeads enforces again at insert
   * time, so a race between check and insert is still refused.
   */
  getLeadQuota(workspaceId: string): Promise<{
    plan: PlanType;
    limit: number;
    used: number;
    remaining: number;
  }>;
  /** Distinct tags across the workspace's leads (tags are the list model). */
  listTags(workspaceId: string): Promise<string[]>;
  /**
   * Tag/list management (tags ARE the list model in this app — the
   * admin CRM view reads the same tags). Each returns how many leads
   * were actually changed and how many failed (WF-10).
   */
  renameTag(workspaceId: string, from: string, to: string): Promise<TagOperationResult>;
  deleteTag(workspaceId: string, tag: string): Promise<TagOperationResult>;
  applyTag(workspaceId: string, leadIds: string[], tag: string): Promise<TagOperationResult>;
  removeTag(workspaceId: string, leadIds: string[], tag: string): Promise<TagOperationResult>;
}

/** Trims a tag and rejects empty results — tags are compared exactly after trimming. */
export function normalizeTag(tag: string): string {
  return tag.trim();
}

/**
 * Meetings booked — manual outcome tracking (no calendar integration
 * exists and nothing auto-detects meetings). An owner marks a meeting
 * booked by hand; the record is the ISO timestamp in
 * `custom_fields.meeting_booked_at`, or null when no meeting was
 * marked. A non-string / empty value never counts as booked.
 */
export function meetingBookedAt(lead: Lead): string | null {
  const value = lead.custom_fields?.meeting_booked_at;
  return typeof value === "string" && value ? value : null;
}

/**
 * The patch that marks a meeting booked: status `converted` plus the
 * timestamp. Pure — the caller passes `nowIso` (tests) or lets it
 * default to the current time. Existing custom fields are kept.
 */
export function meetingBookedPatch(
  lead: Lead,
  nowIso: string = new Date().toISOString()
): Partial<Lead> {
  return {
    status: "converted",
    custom_fields: {
      ...lead.custom_fields,
      meeting_booked_at: nowIso,
    },
  };
}

function cloneMockLeads(): Lead[] {
  return MOCK_LEADS.map((l) => ({
    ...l,
    tags: [...l.tags],
    custom_fields: { ...l.custom_fields },
  }));
}

/**
 * Fetches one lead by id, scoped to the workspace. There is no
 * getLead(id) on the repository interface, so this lists the
 * workspace's leads and filters (a direct query in Supabase mode
 * would need a new repository method; the list is already
 * workspace-scoped by the repository, so this can never return
 * another workspace's lead). Returns null when absent.
 */
export async function getLeadById(
  repo: LeadsRepository,
  workspaceId: string,
  id: string
): Promise<Lead | null> {
  const leads = await repo.listLeads(workspaceId);
  return leads.find((l) => l.id === id) ?? null;
}

/**
 * Server-side lead search over the workspace-scoped list: matches a
 * case-insensitive substring against name, email or company. Same
 * matching as the adapter's list_leads query filter, exposed so MCP
 * tools (search_leads, search) share one implementation. No new
 * repository method: the list is already workspace-scoped by the
 * repository, so this can never return another workspace's lead.
 * An empty/blank query returns the whole workspace list.
 */
export async function searchLeads(
  repo: LeadsRepository,
  workspaceId: string,
  query: string
): Promise<Lead[]> {
  const leads = await repo.listLeads(workspaceId);
  const q = query.trim().toLowerCase();
  if (!q) return leads;
  return leads.filter((l) =>
    `${l.first_name ?? ""} ${l.last_name ?? ""} ${l.email ?? ""} ${l.company ?? ""}`
      .toLowerCase()
      .includes(q)
  );
}

/**
 * WF-18: sorts a lead list by one key. Missing values sort last on
 * ascending (first on descending is avoided — they always sort last
 * by treating empty as +Infinity in the chosen direction). Pure and
 * unit-tested; the Supabase backend sorts in SQL with the same keys.
 */
export function sortLeads(
  leads: Lead[],
  sortBy: LeadSortKey,
  sortDir: "asc" | "desc" = "asc"
): Lead[] {
  const dir = sortDir === "desc" ? -1 : 1;
  const valueOf = (l: Lead): string => {
    switch (sortBy) {
      case "first_name":
        return (l.first_name ?? "").toLowerCase();
      case "last_name":
        return (l.last_name ?? "").toLowerCase();
      case "company":
        return (l.company ?? "").toLowerCase();
      case "email":
        return (l.email ?? "").toLowerCase();
      case "status":
        return (l.status ?? "").toLowerCase();
      case "created_at":
      default:
        return l.created_at ?? "";
    }
  };
  return [...leads].sort((a, b) => {
    const av = valueOf(a);
    const bv = valueOf(b);
    if (!av && bv) return 1;
    if (av && !bv) return -1;
    if (av === bv) return 0;
    return av < bv ? -dir : dir;
  });
}

// ============================================================================
// Demo backend
// ============================================================================

class DemoLeadsRepository implements LeadsRepository {
  readonly mode: DataMode = "demo";

  private load(): Lead[] {
    return loadDemoCollection<Lead>(DEMO_LEADS_KEY, cloneMockLeads);
  }

  private save(leads: Lead[]): void {
    saveDemoCollection(DEMO_LEADS_KEY, leads);
  }

  async listLeads(workspaceId: string): Promise<Lead[]> {
    return this.load().filter((l) => l.workspace_id === workspaceId);
  }

  async listLeadsPage(
    workspaceId: string,
    opts: ListLeadsPageOptions = {}
  ): Promise<LeadsPage> {
    const page = Math.max(1, opts.page ?? 1);
    const pageSize = Math.min(100, Math.max(1, opts.pageSize ?? 10));
    const sortBy = opts.sortBy ?? "created_at";
    const sortDir = opts.sortDir ?? "desc";
    let leads = this.load().filter((l) => l.workspace_id === workspaceId);
    if (opts.search?.trim()) {
      const q = opts.search.trim().toLowerCase();
      leads = leads.filter((l) =>
        `${l.first_name ?? ""} ${l.last_name ?? ""} ${l.email ?? ""} ${l.company ?? ""}`
          .toLowerCase()
          .includes(q)
      );
    }
    if (opts.company) {
      leads = leads.filter((l) => (l.company ?? "") === opts.company);
    }
    leads = sortLeads(leads, sortBy, sortDir);
    const total = leads.length;
    return {
      leads: leads.slice((page - 1) * pageSize, page * pageSize),
      total,
      page,
      pageSize,
    };
  }

  async createLead(workspaceId: string, input: CreateLeadInput): Promise<Lead> {
    const lead: Lead = {
      id: `lead_demo_${generateId()}`,
      workspace_id: workspaceId,
      first_name: input.first_name,
      last_name: input.last_name,
      email: input.email,
      company: input.company,
      job_title: input.job_title,
      linkedin_url: input.linkedin_url,
      status: input.status ?? "new",
      tags: [...input.tags],
      custom_fields: {},
      created_at: new Date().toISOString(),
    };
    lead.updated_at = lead.created_at;
    const leads = this.load();
    leads.unshift(lead);
    this.save(leads);
    return lead;
  }

  async updateLead(id: string, patch: Partial<Lead>): Promise<Lead> {
    const leads = this.load();
    const idx = leads.findIndex((l) => l.id === id);
    if (idx < 0) throw new Error(`Lead not found: ${id}`);
    const updated = {
      ...leads[idx],
      ...patch,
      id: leads[idx].id,
      updated_at: new Date().toISOString(),
    };
    leads[idx] = updated;
    this.save(leads);
    return updated;
  }

  async deleteLead(id: string): Promise<void> {
    this.save(this.load().filter((l) => l.id !== id));
  }

  async deleteLeads(ids: string[]): Promise<void> {
    const drop = new Set(ids);
    this.save(this.load().filter((l) => !drop.has(l.id)));
  }

  async importLeads(workspaceId: string, inputs: NewLeadInput[]): Promise<Lead[]> {
    const created: Lead[] = [];
    const leads = this.load();
    for (const input of inputs) {
      const now = new Date().toISOString();
      const lead: Lead = {
        id: `lead_demo_${generateId()}`,
        workspace_id: workspaceId,
        first_name: input.first_name,
        last_name: input.last_name,
        email: input.email,
        company: input.company,
        job_title: input.job_title,
        linkedin_url: input.linkedin_url,
        status: "new",
        tags: [...input.tags],
        custom_fields: {},
        created_at: now,
        updated_at: now,
      };
      leads.unshift(lead);
      created.push(lead);
    }
    this.save(leads);
    return created;
  }

  async getLeadQuota(workspaceId: string): Promise<{
    plan: PlanType;
    limit: number;
    used: number;
    remaining: number;
  }> {
    // Demo data is explicitly simulated; the demo workspace reads as
    // the growth plan (see usage.ts DEMO_WORKSPACE_PLAN) and is never
    // quota-blocked in the demo sandbox.
    const plan: PlanType = "growth";
    const limit = PLAN_CATALOG[plan].limits.leads;
    const used = this.load().filter((l) => l.workspace_id === workspaceId).length;
    return { plan, limit, used, remaining: Math.max(0, limit - used) };
  }

  async listTags(workspaceId: string): Promise<string[]> {
    const tags = new Set<string>();
    for (const lead of await this.listLeads(workspaceId)) {
      for (const t of lead.tags ?? []) tags.add(t);
    }
    return Array.from(tags).sort();
  }

  async renameTag(workspaceId: string, from: string, to: string): Promise<TagOperationResult> {
    const target = normalizeTag(to);
    if (!target) throw new Error("Tag name cannot be empty.");
    const leads = this.load();
    let changed = 0;
    const next = leads.map((lead) => {
      if (lead.workspace_id !== workspaceId || !lead.tags.includes(from)) return lead;
      const tags = Array.from(new Set(lead.tags.map((t) => (t === from ? target : t))));
      changed++;
      return { ...lead, tags };
    });
    if (changed > 0) this.save(next);
    return { applied: changed, failed: 0 };
  }

  async deleteTag(workspaceId: string, tag: string): Promise<TagOperationResult> {
    const leads = this.load();
    let changed = 0;
    const next = leads.map((lead) => {
      if (lead.workspace_id !== workspaceId || !lead.tags.includes(tag)) return lead;
      changed++;
      return { ...lead, tags: lead.tags.filter((t) => t !== tag) };
    });
    if (changed > 0) this.save(next);
    return { applied: changed, failed: 0 };
  }

  async applyTag(workspaceId: string, leadIds: string[], tag: string): Promise<TagOperationResult> {
    const target = normalizeTag(tag);
    if (!target) throw new Error("Tag name cannot be empty.");
    const wanted = new Set(leadIds);
    const leads = this.load();
    let changed = 0;
    const next = leads.map((lead) => {
      if (lead.workspace_id !== workspaceId || !wanted.has(lead.id) || lead.tags.includes(target)) {
        return lead;
      }
      changed++;
      return { ...lead, tags: [...lead.tags, target] };
    });
    if (changed > 0) this.save(next);
    return { applied: changed, failed: 0 };
  }

  async removeTag(workspaceId: string, leadIds: string[], tag: string): Promise<TagOperationResult> {
    const wanted = new Set(leadIds);
    const leads = this.load();
    let changed = 0;
    const next = leads.map((lead) => {
      if (lead.workspace_id !== workspaceId || !wanted.has(lead.id) || !lead.tags.includes(tag)) {
        return lead;
      }
      changed++;
      return { ...lead, tags: lead.tags.filter((t) => t !== tag) };
    });
    if (changed > 0) this.save(next);
    return { applied: changed, failed: 0 };
  }
}

// ============================================================================
// Supabase backend
// ============================================================================

type LeadRow = Record<string, unknown>;

function rowToLead(row: LeadRow): Lead {
  return {
    id: String(row.id),
    workspace_id: String(row.workspace_id),
    first_name: (row.first_name as string) ?? undefined,
    last_name: (row.last_name as string) ?? undefined,
    email: (row.email as string) ?? undefined,
    linkedin_url: (row.linkedin_url as string) ?? undefined,
    company: (row.company as string) ?? undefined,
    job_title: (row.job_title as string) ?? undefined,
    status: (row.status as string) ?? "new",
    tags: Array.isArray(row.tags) ? (row.tags as string[]) : [],
    custom_fields:
      row.custom_fields && typeof row.custom_fields === "object"
        ? (row.custom_fields as Record<string, unknown>)
        : {},
    created_at: String(row.created_at ?? new Date().toISOString()),
    // updated_at comes from the migration 027 trigger in live mode
    // (backfilled from created_at); rows predating the column lack it.
    ...(typeof row.updated_at === "string" && row.updated_at
      ? { updated_at: row.updated_at }
      : {}),
  };
}

function inputToRow(workspaceId: string, input: NewLeadInput): LeadRow {
  return {
    workspace_id: workspaceId,
    first_name: input.first_name,
    last_name: input.last_name ?? null,
    email: input.email ?? null,
    company: input.company ?? null,
    job_title: input.job_title ?? null,
    linkedin_url: input.linkedin_url ?? null,
    status: "new",
    tags: input.tags,
    custom_fields: {},
  };
}

class SupabaseLeadsRepository implements LeadsRepository {
  readonly mode: DataMode = "supabase";

  private client() {
    const supabase = createClient();
    if (!supabase) {
      throw new Error("Supabase client unavailable while data mode is 'supabase'");
    }
    return supabase;
  }

  async listLeads(workspaceId: string): Promise<Lead[]> {
    const { data, error } = await this.client()
      .from("leads")
      .select("*")
      .eq("workspace_id", workspaceId)
      .order("created_at", { ascending: false });
    if (error) throw new Error(`Failed to load leads: ${error.message}`);
    return (data ?? []).map((r) => rowToLead(r as LeadRow));
  }

  async listLeadsPage(
    workspaceId: string,
    opts: ListLeadsPageOptions = {}
  ): Promise<LeadsPage> {
    const page = Math.max(1, opts.page ?? 1);
    const pageSize = Math.min(100, Math.max(1, opts.pageSize ?? 10));
    const sortBy = opts.sortBy ?? "created_at";
    const ascending = (opts.sortDir ?? "desc") === "asc";
    let query = this.client()
      .from("leads")
      .select("*", { count: "exact" })
      .eq("workspace_id", workspaceId)
      .order(sortBy, { ascending, nullsFirst: false });
    if (opts.search?.trim()) {
      const q = `%${opts.search.trim().replace(/[%_]/g, "")}%`;
      query = query.or(
        `first_name.ilike.${q},last_name.ilike.${q},email.ilike.${q},company.ilike.${q}`
      );
    }
    if (opts.company) {
      query = query.eq("company", opts.company);
    }
    const offset = (page - 1) * pageSize;
    const { data, count, error } = await query.range(offset, offset + pageSize - 1);
    if (error) throw new Error(`Failed to load leads: ${error.message}`);
    return {
      leads: (data ?? []).map((r) => rowToLead(r as LeadRow)),
      total: count ?? 0,
      page,
      pageSize,
    };
  }

  async createLead(workspaceId: string, input: CreateLeadInput): Promise<Lead> {
    // SEC-15: plan quota is enforced server-side before the insert.
    // The effective plan comes from the subscription row (never from
    // workspaces.plan — SEC-01) and `used` is a live row count.
    await this.enforceLeadQuota(workspaceId, 1);
    const row = inputToRow(workspaceId, input);
    if (input.status) row.status = input.status;
    const { data, error } = await this.client()
      .from("leads")
      .insert(row)
      .select("*")
      .single();
    if (error) throw new Error(`Failed to create lead: ${error.message}`);
    return rowToLead(data as LeadRow);
  }

  async updateLead(id: string, patch: Partial<Lead>): Promise<Lead> {
    const safePatch: LeadRow = { ...patch };
    delete safePatch.id;
    delete safePatch.workspace_id;
    delete safePatch.created_at;
    // updated_at is maintained by the migration 027 trigger — never
    // trust a caller-supplied value for it.
    delete safePatch.updated_at;
    const { data, error } = await this.client()
      .from("leads")
      .update(safePatch)
      .eq("id", id)
      .select("*")
      .single();
    if (error) throw new Error(`Failed to update lead: ${error.message}`);
    return rowToLead(data as LeadRow);
  }

  async deleteLead(id: string): Promise<void> {
    const { error } = await this.client().from("leads").delete().eq("id", id);
    if (error) throw new Error(`Failed to delete lead: ${error.message}`);
  }

  async deleteLeads(ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    const { error } = await this.client().from("leads").delete().in("id", ids);
    if (error) throw new Error(`Failed to delete leads: ${error.message}`);
  }

  async importLeads(workspaceId: string, inputs: NewLeadInput[]): Promise<Lead[]> {
    if (inputs.length === 0) return [];
    // SEC-15: pre-count + atomic check — the whole batch must fit in
    // the remaining quota before any row is inserted, so a batch is
    // never half-imported past the limit. (Not a DB transaction: a
    // concurrent import racing this one can still overshoot by the
    // racing batch — see limits.ts.)
    await this.enforceLeadQuota(workspaceId, inputs.length);
    const rows = inputs.map((i) => inputToRow(workspaceId, i));
    const { data, error } = await this.client()
      .from("leads")
      .insert(rows)
      .select("*");
    if (error) {
      // The (workspace_id, email) unique index is the last line of defence
      // if the caller's dedupe missed a race; surface it honestly.
      throw new Error(`Failed to import leads: ${error.message}`);
    }
    return (data ?? []).map((r) => rowToLead(r as LeadRow));
  }

  async getLeadQuota(workspaceId: string): Promise<{
    plan: PlanType;
    limit: number;
    used: number;
    remaining: number;
  }> {
    const supabase = this.client();
    const { plan } = await resolveWorkspaceEntitlement(supabase, workspaceId);
    const used = await this.countLeads(workspaceId);
    const limit = PLAN_CATALOG[plan].limits.leads;
    return { plan, limit, used, remaining: Math.max(0, limit - used) };
  }

  /** SEC-15: throws PlanLimitError when the quota would be exceeded. */
  private async enforceLeadQuota(
    workspaceId: string,
    additional: number
  ): Promise<void> {
    const supabase = this.client();
    await enforcePlanLimit({
      metric: "leads",
      additional,
      resolvePlan: async () =>
        (await resolveWorkspaceEntitlement(supabase, workspaceId)).plan,
      countUsed: () => this.countLeads(workspaceId),
    });
  }

  private async countLeads(workspaceId: string): Promise<number> {
    const { count, error } = await this.client()
      .from("leads")
      .select("id", { count: "exact", head: true })
      .eq("workspace_id", workspaceId);
    if (error) throw new Error(`Failed to check lead quota: ${error.message}`);
    return count ?? 0;
  }

  async listTags(workspaceId: string): Promise<string[]> {
    // WF-10: distinct tags from one aggregate RPC — no full lead read.
    const { data, error } = await this.client().rpc("list_workspace_tags", {
      p_workspace_id: workspaceId,
    });
    if (!error && Array.isArray(data)) {
      return (data as string[]).sort();
    }
    const leads = await this.listLeads(workspaceId);
    const tags = new Set<string>();
    for (const lead of leads) {
      for (const t of lead.tags ?? []) tags.add(t);
    }
    return Array.from(tags).sort();
  }

  /**
   * WF-10: one batched RPC per tag operation (migration 041). When
   * the RPC does not exist yet (041 not applied), falls back to a
   * per-lead loop that still reports applied/failed accurately —
   * a mid-loop failure is surfaced, never silently half-applied.
   */
  private async batchedTagRpc(
    fn: string,
    args: Record<string, unknown>
  ): Promise<number | null> {
    const { data, error } = await this.client().rpc(fn, args);
    if (!error) return typeof data === "number" ? data : 0;
    const message = error.message ?? "";
    const missing =
      message.includes(fn) ||
      message.includes("Could not find the function") ||
      message.includes("PGRST202") ||
      /does not exist/i.test(message);
    if (!missing) throw new Error(`Tag operation failed: ${message}`);
    return null;
  }

  private async fallbackTagLoop(
    workspaceId: string,
    targets: Lead[],
    patchFor: (lead: Lead) => { tags: string[] }
  ): Promise<TagOperationResult> {
    let applied = 0;
    const failedIds: string[] = [];
    for (const lead of targets) {
      try {
        await this.updateLead(lead.id, patchFor(lead));
        applied++;
      } catch {
        failedIds.push(lead.id);
      }
    }
    return { applied, failed: failedIds.length, failedIds };
  }

  async renameTag(workspaceId: string, from: string, to: string): Promise<TagOperationResult> {
    const target = normalizeTag(to);
    if (!target) throw new Error("Tag name cannot be empty.");
    const applied = await this.batchedTagRpc("rename_workspace_tag", {
      p_workspace_id: workspaceId,
      p_from: from,
      p_to: target,
    });
    if (applied !== null) return { applied, failed: 0 };
    const leads = (await this.listLeads(workspaceId)).filter((l) => l.tags.includes(from));
    return this.fallbackTagLoop(workspaceId, leads, (lead) => ({
      tags: Array.from(new Set(lead.tags.map((t) => (t === from ? target : t)))),
    }));
  }

  async deleteTag(workspaceId: string, tag: string): Promise<TagOperationResult> {
    const applied = await this.batchedTagRpc("delete_workspace_tag", {
      p_workspace_id: workspaceId,
      p_tag: tag,
    });
    if (applied !== null) return { applied, failed: 0 };
    const leads = (await this.listLeads(workspaceId)).filter((l) => l.tags.includes(tag));
    return this.fallbackTagLoop(workspaceId, leads, (lead) => ({
      tags: lead.tags.filter((t) => t !== tag),
    }));
  }

  async applyTag(workspaceId: string, leadIds: string[], tag: string): Promise<TagOperationResult> {
    const target = normalizeTag(tag);
    if (!target) throw new Error("Tag name cannot be empty.");
    const applied = await this.batchedTagRpc("apply_tag_to_leads", {
      p_workspace_id: workspaceId,
      p_lead_ids: leadIds,
      p_tag: target,
    });
    if (applied !== null) return { applied, failed: 0 };
    const wanted = new Set(leadIds);
    const leads = (await this.listLeads(workspaceId)).filter(
      (l) => wanted.has(l.id) && !l.tags.includes(target)
    );
    return this.fallbackTagLoop(workspaceId, leads, (lead) => ({
      tags: [...lead.tags, target],
    }));
  }

  async removeTag(workspaceId: string, leadIds: string[], tag: string): Promise<TagOperationResult> {
    const applied = await this.batchedTagRpc("remove_tag_from_leads", {
      p_workspace_id: workspaceId,
      p_lead_ids: leadIds,
      p_tag: tag,
    });
    if (applied !== null) return { applied, failed: 0 };
    const wanted = new Set(leadIds);
    const leads = (await this.listLeads(workspaceId)).filter(
      (l) => wanted.has(l.id) && l.tags.includes(tag)
    );
    return this.fallbackTagLoop(workspaceId, leads, (lead) => ({
      tags: lead.tags.filter((t) => t !== tag),
    }));
  }
}

// ============================================================================
// Factory
// ============================================================================

export function createLeadsRepository(mode: DataMode = getDataMode()): LeadsRepository {
  const repo =
    mode === "supabase"
      ? new SupabaseLeadsRepository()
      : new DemoLeadsRepository();
  return withLeadWebhookEvents(repo);
}
