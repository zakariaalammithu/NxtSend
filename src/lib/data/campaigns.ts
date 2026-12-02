/**
 * Campaigns repository — one interface, two backends.
 *
 * Covers campaign CRUD, sequence steps, lifecycle actions
 * (pause/resume/archive/duplicate/delete) and the campaign activity log.
 * Every lifecycle action appends an activity entry through the same store:
 * - Demo backend: the localStorage demo store, seeded from MOCK_CAMPAIGNS /
 *   MOCK_CAMPAIGN_STEPS. Activity entries are flagged `simulated: true`.
 * - Supabase backend: the `campaigns` / `campaign_steps` tables, with
 *   activity written to the `campaign_activity` table (migration 003).
 *
 * IMPORTANT: nothing in THIS module executes a sequence — it only
 * records lifecycle state. Execution lives in src/lib/executor
 * (Round-2 Stage F): the `follow_up_due` worker advances enrollments
 * in active campaigns, sending email steps through the email adapter
 * and BLOCKING LinkedIn steps while no authorized provider is
 * connected (LNK-01) — launching a LinkedIn-step campaign is refused
 * here by the LNK-03 guard in `updateCampaign`/`setCampaignStatus`.
 */

import type {
  Campaign,
  CampaignAudienceSource,
  CampaignStatus,
  CampaignStep,
  CampaignType,
  StepType,
  WarmupLimits,
} from "@/types";
import { createClient } from "@/lib/supabase/client";
import { enforcePlanLimit } from "@/lib/billing/limits";
import { resolveWorkspaceEntitlement } from "@/lib/billing/entitlement";
import { getLinkedInProviderState } from "@/lib/linkedin/state";
import type { ProviderState } from "@/lib/env";
import { MOCK_CAMPAIGNS, MOCK_CAMPAIGN_STEPS } from "@/lib/db/mock/data";
import { generateId } from "@/lib/utils";
import { getDataMode, type DataMode } from "./mode";
import { loadDemoCollection, saveDemoCollection, getDemoStorage } from "./demo-store";
import { DEMO_USER_ID } from "./workspace";
import { withCampaignWebhookEvents } from "./webhook-emission";
import { withFollowUpProducer } from "./followup-producer";

const DEMO_CAMPAIGNS_KEY = "nxtsend_demo_campaigns_v1";
const DEMO_STEPS_KEY = "nxtsend_demo_campaign_steps_v1";
const DEMO_ACTIVITY_KEY = "nxtsend_demo_campaign_activity_v1";
const DEMO_ENROLLMENTS_KEY = "nxtsend_demo_enrollments_v1";

export interface CampaignStepDraft {
  step_type: StepType;
  delay_hours: number;
  subject?: string;
  content?: string;
  config?: Record<string, unknown>;
}

export interface CreateCampaignInput {
  name: string;
  type: CampaignType;
  status?: CampaignStatus;
  steps: CampaignStepDraft[];
  /**
   * WF-17: optional scheduled start. A campaign with a future
   * `scheduled_start_at` stays draft/scheduled until then; the
   * executor must skip it before then (see
   * `isCampaignScheduledInFuture`). Null clears a previous schedule.
   * Persisted in the `campaigns.scheduled_start_at` column
   * (migration 041).
   */
  scheduled_start_at?: string | null;
  /**
   * Wizard metadata (description, audience source, warm-up limits).
   * The demo backend persists these on the campaign record; the
   * Supabase backend persists them in the `campaigns.config` JSONB
   * column (migration 011 — until 011 is applied to a live project,
   * live create/update of these fields fails at the database and the
   * classic columns still save once 011 is in place).
   */
  description?: string;
  audience_source?: CampaignAudienceSource | null;
  warmup_limits?: WarmupLimits;
  /** Sender's warm-up program day at save time (snapshot; see Campaign.warmup_day). */
  warmup_day?: number | null;
  /**
   * Connected accounts the campaign sends from (migration 011
   * columns on `campaigns`). The demo backend stores them on the
   * record; the Supabase backend writes the columns (only when the
   * caller provides them, so classic creates keep working before
   * 011 is applied).
   */
  sender_account_id?: string | null;
  email_account_id?: string | null;
}

export interface ActivityEntry {
  id: string;
  workspace_id: string;
  campaign_id: string | null;
  action: string;
  details: string;
  /** True when the entry was recorded by the demo/simulated backend. */
  simulated: boolean;
  created_at: string;
}

export interface EnrollmentRecord {
  id: string;
  campaign_id: string;
  lead_id: string;
  status: string;
  current_step: number;
  enrolled_at: string;
  /** When the previous step executed (migration 010); null before step 1. */
  last_step_at?: string | null;
}

export interface CampaignsRepository {
  readonly mode: DataMode;
  listCampaigns(workspaceId: string): Promise<Campaign[]>;
  getCampaign(workspaceId: string, id: string): Promise<Campaign | null>;
  getCampaignSteps(campaignId: string): Promise<CampaignStep[]>;
  createCampaign(workspaceId: string, input: CreateCampaignInput): Promise<Campaign>;
  updateCampaign(
    id: string,
    patch: Partial<
      Pick<
        Campaign,
        "name" | "type" | "status" | "description" | "audience_source" | "warmup_limits" | "warmup_day" | "sender_account_id" | "email_account_id"
      >
    > & { scheduled_start_at?: string | null }
  ): Promise<Campaign>;
  replaceCampaignSteps(
    campaignId: string,
    steps: CampaignStepDraft[]
  ): Promise<CampaignStep[]>;
  /**
   * WF-04: previous step sets archived by every successful replace
   * (migration 041 `campaign_step_versions`; demo: localStorage).
   * Newest first.
   */
  listStepVersions(
    campaignId: string
  ): Promise<Array<{ version: number; steps: CampaignStepDraft[]; created_at: string }>>;
  /** WF-04: restore a previously archived step set (replaces current steps). */
  restoreStepVersion(campaignId: string, version: number): Promise<CampaignStep[]>;
  setCampaignStatus(
    workspaceId: string,
    id: string,
    status: CampaignStatus
  ): Promise<void>;
  duplicateCampaign(workspaceId: string, id: string): Promise<Campaign>;
  deleteCampaign(workspaceId: string, id: string): Promise<void>;
  listActivity(workspaceId: string, campaignId?: string): Promise<ActivityEntry[]>;
  appendActivity(
    workspaceId: string,
    entry: { campaign_id?: string | null; action: string; details: string }
  ): Promise<void>;
  /**
   * Assigns leads to a campaign as enrollment records (status "pending").
   * This records the assignment only — no step is executed at enroll
   * time. Execution happens in the sequence executor (src/lib/executor):
   * the follow_up_due worker in live mode, the campaign page's demo
   * runner in Demo Mode. Already-enrolled leads are skipped, not
   * duplicated.
   */
  enrollLeads(
    workspaceId: string,
    campaignId: string,
    leadIds: string[]
  ): Promise<{ enrolled: number; skipped: number }>;
  /**
   * Removes one lead's enrollment from a campaign (the lead record
   * itself is kept). Used by the wizard's Step 4 audience review.
   * Removing a missing enrollment is a no-op.
   */
  removeEnrollment(campaignId: string, leadId: string): Promise<void>;
  listEnrollments(
    campaignId: string,
    opts?: { limit?: number; offset?: number }
  ): Promise<EnrollmentRecord[]>;
  /** WF-20: total enrollment count for a campaign (for pagination). */
  countEnrollments(campaignId: string): Promise<number>;
  /**
   * Advances/mutates one enrollment. Used by the sequence executor
   * (step progress, terminal states); lifecycle UI actions do not
   * call this.
   */
  updateEnrollment(
    enrollmentId: string,
    patch: {
      status?: string;
      current_step?: number;
      last_step_at?: string | null;
    }
  ): Promise<void>;
}

const STATUS_ACTIVITY: Partial<Record<CampaignStatus, { action: string; verb: string }>> = {
  active: { action: "campaign_resumed", verb: "resumed" },
  paused: { action: "campaign_paused", verb: "paused" },
  archived: { action: "campaign_archived", verb: "archived" },
  draft: { action: "campaign_status_changed", verb: "moved to draft" },
  // WF-17: a campaign created with a future start persists as
  // "scheduled" and the daily job flips it to "active" at the time.
  scheduled: { action: "campaign_status_changed", verb: "scheduled" },
};

// ============================================================================
// WF-05 — launch validation (pure; shared by the wizard UI and any
// future server-side launch endpoint). Returns one error string per
// blocker; an empty array means the campaign may launch. The LinkedIn
// provider guard itself (LNK-03, `linkedin_provider_required`) lives
// in `setCampaignStatus` (Fix-Exec); this function also surfaces the
// missing-sender-account half so the wizard can name it up front.
// ============================================================================

export const LINKEDIN_STEP_TYPES: ReadonlySet<StepType> = new Set<StepType>([
  "connection_request",
  "linkedin_message",
  "like_post",
  "view_profile",
  "endorse_skills",
]);

// ============================================================================
// LNK-03 — server-side LinkedIn launch guard (Fix-Exec). A campaign
// whose sequence contains LinkedIn steps may NOT move to `active`
// while no LinkedIn provider is connected: the executor would only
// block its steps, so launching would silently send nothing. Draft
// creation stays allowed. The error carries code
// `linkedin_provider_required` so UI surfaces can name the blocker.
// ============================================================================

export const LINKEDIN_PROVIDER_REQUIRED_CODE = "linkedin_provider_required";

export class LinkedInProviderRequiredError extends Error {
  readonly code = LINKEDIN_PROVIDER_REQUIRED_CODE;
  constructor() {
    super(
      "linkedin_provider_required: this campaign has LinkedIn steps but no LinkedIn provider is connected, so launching would send nothing. Connect an approved LinkedIn provider first, or remove the LinkedIn steps."
    );
    this.name = "LinkedInProviderRequiredError";
  }
}

/**
 * Throws `LinkedInProviderRequiredError` when `steps` contain a
 * LinkedIn step and the provider is not connected. `providerState`
 * is injectable for tests (a connected provider cannot be simulated
 * through env/mode in this build — the state never becomes
 * "connected" without a real verified adapter).
 */
export function assertLinkedInLaunchAllowed(
  steps: Array<{ step_type: StepType }>,
  providerState: ProviderState = getLinkedInProviderState()
): void {
  if (!steps.some((s) => LINKEDIN_STEP_TYPES.has(s.step_type))) return;
  if (providerState === "connected") return;
  throw new LinkedInProviderRequiredError();
}

export const MESSAGE_STEP_TYPES: ReadonlySet<StepType> = new Set<StepType>([
  "connection_request",
  "linkedin_message",
  "email",
]);

export interface LaunchValidationInput {
  name: string;
  steps: Array<{ step_type: StepType; content?: string | null; subject?: string | null }>;
  sender_account_id?: string | null;
  email_account_id?: string | null;
  /** Enrolled leads; 0 means the campaign would launch to nobody. */
  enrolledLeadCount: number;
  /** Names of OTHER campaigns in the workspace (for duplicate detection). */
  existingNames?: string[];
}

export function validateCampaignLaunch(input: LaunchValidationInput): string[] {
  const errors: string[] = [];
  if (!input.name.trim()) {
    errors.push("Campaign name is required.");
  }
  if (input.steps.length === 0) {
    errors.push("Add at least one step before launching.");
  }
  const hasEmail = input.steps.some((s) => s.step_type === "email");
  const hasLinkedIn = input.steps.some((s) => LINKEDIN_STEP_TYPES.has(s.step_type));
  input.steps.forEach((step, i) => {
    if (
      MESSAGE_STEP_TYPES.has(step.step_type) &&
      !(step.content ?? "").trim() &&
      !(step.subject ?? "").trim()
    ) {
      errors.push(
        `Step ${i + 1} (${step.step_type}) has no message content — write the message or remove the step.`
      );
    }
  });
  if (hasEmail && !input.email_account_id) {
    errors.push(
      "This sequence sends email but no email account is connected — connect an email account before launching."
    );
  }
  if (hasLinkedIn && !input.sender_account_id) {
    errors.push(
      "This sequence has LinkedIn steps but no LinkedIn sender account is selected — pick a sender account before launching."
    );
  }
  if (input.enrolledLeadCount === 0) {
    errors.push(
      "No leads are enrolled — launching now would send to nobody. Enroll at least one lead first."
    );
  }
  const nameKey = input.name.trim().toLowerCase();
  if (
    nameKey &&
    (input.existingNames ?? []).some((n) => n.trim().toLowerCase() === nameKey)
  ) {
    errors.push(`A campaign named "${input.name.trim()}" already exists — pick a different name.`);
  }
  return errors;
}

// ============================================================================
// WF-17 — scheduled start
// ============================================================================

/** Campaigns carry `scheduled_start_at` at runtime (migration 041
 *  column); the shared Campaign type predates the column, so access
 *  goes through this helper rather than a type change. */
export function getCampaignScheduledStartAt(campaign: Campaign): string | null {
  const value = (campaign as Campaign & { scheduled_start_at?: unknown })
    .scheduled_start_at;
  return typeof value === "string" && value ? value : null;
}

/** True when the campaign is scheduled for a future start (the
 *  executor must skip it until then; a null/invalid/past value
 *  means "not scheduled"). */
export function isCampaignScheduledInFuture(
  campaign: Campaign,
  now: Date = new Date()
): boolean {
  const at = getCampaignScheduledStartAt(campaign);
  if (!at) return false;
  const start = new Date(at);
  if (Number.isNaN(start.getTime())) return false;
  return start.getTime() > now.getTime();
}

// ============================================================================
// WF-16 — workspace timezone (pure helpers)
// ============================================================================

/**
 * Validates an IANA timezone name; anything unknown/empty falls back
 * to UTC rather than throwing (a bad stored value must never break
 * sending math). The executor's safety window and warm-up day
 * boundaries call this before doing any timezone math (Fix-Exec
 * wires it into the gate; the setting itself is stored by migration
 * 041 on `workspaces.timezone` / `workspace_safety_settings.timezone`
 * and edited from workspace settings).
 */
export function resolveWorkspaceTimezone(raw?: string | null): string {
  if (!raw || typeof raw !== "string") return "UTC";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: raw });
    return raw;
  } catch {
    return "UTC";
  }
}

const ISO_WEEKDAY: Record<string, number> = {
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
  Sun: 7,
};

/** Date/time parts of `date` as seen in `timeZone`. */
export function partsInTimezone(
  date: Date,
  timeZone: string
): { year: number; month: number; day: number; hour: number; minute: number; weekdayIso: number } {
  const tz = resolveWorkspaceTimezone(timeZone);
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    hourCycle: "h23",
    weekday: "short",
  }).formatToParts(date);
  const get = (type: string): string =>
    parts.find((p) => p.type === type)?.value ?? "";
  return {
    year: Number(get("year")),
    month: Number(get("month")),
    day: Number(get("day")),
    hour: Number(get("hour")),
    minute: Number(get("minute")),
    weekdayIso: ISO_WEEKDAY[get("weekday")] ?? 0,
  };
}

function minutesOf(hhmm: string): number | null {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(hhmm.trim());
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

/**
 * Is `now` inside the workspace working-hours window, interpreted in
 * the workspace timezone (WF-16)? `workingDays` are ISO weekday
 * numbers (1 = Monday … 7 = Sunday). An unparseable window reads as
 * "outside hours" (fail closed); end <= start means an empty window.
 */
export function isWithinWorkingWindowInTimezone(
  now: Date,
  workingHoursStart: string,
  workingHoursEnd: string,
  workingDays: number[],
  timeZone: string
): boolean {
  const start = minutesOf(workingHoursStart);
  const end = minutesOf(workingHoursEnd);
  if (start === null || end === null || end <= start) return false;
  const parts = partsInTimezone(now, timeZone);
  if (!workingDays.includes(parts.weekdayIso)) return false;
  const at = parts.hour * 60 + parts.minute;
  return at >= start && at < end;
}

/**
 * UTC instant of local midnight starting the day that contains
 * `date` in `timeZone` — the timezone-aware day boundary warm-up
 * and daily-cap math must use instead of UTC midnight (WF-16).
 */
export function dayStartInTimezone(date: Date, timeZone: string): Date {
  const tz = resolveWorkspaceTimezone(timeZone);
  const parts = partsInTimezone(date, tz);
  // The wall-clock reading of an instant, expressed as a UTC epoch —
  // built from formatToParts so it never depends on the runtime's own
  // local timezone (Date.parse of a locale string would).
  const wallAsUtc = (instant: Date): number => {
    const fmt = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
    const get = (type: Intl.DateTimeFormatPartTypes): number =>
      Number(fmt.formatToParts(instant).find((x) => x.type === type)?.value ?? 0);
    let hour = get("hour");
    let day = get("day");
    if (hour === 24) {
      hour = 0;
      day += 1;
    }
    return Date.UTC(get("year"), get("month") - 1, day, hour, get("minute"), get("second"));
  };
  // The true midnight is the instant whose wall reading is exactly
  // the target date at 00:00:00. Fixed-point iteration on the error
  // (wall reading − target wall time): one pass handles the offset, a
  // second settles it across a DST transition inside the same day.
  // (Blindly re-subtracting the offset a second time subtracts it
  // twice and lands a day early — the earlier version of this helper
  // did exactly that.)
  const targetWall = Date.UTC(parts.year, parts.month - 1, parts.day, 0, 0, 0);
  let guess = targetWall;
  for (let i = 0; i < 3; i++) {
    const error = wallAsUtc(new Date(guess)) - targetWall;
    if (error === 0) break;
    guess -= error;
  }
  return new Date(guess);
}

// ============================================================================
// WF-04 — step-draft validation (shared by both backends so a bad
// draft is rejected BEFORE any delete runs)
// ============================================================================

const KNOWN_STEP_TYPES: ReadonlySet<string> = new Set([
  "connection_request",
  "linkedin_message",
  "email",
  "wait",
  "condition",
  "like_post",
  "view_profile",
  "endorse_skills",
]);

export function validateStepDrafts(steps: CampaignStepDraft[]): string | null {
  for (let i = 0; i < steps.length; i++) {
    const s = steps[i];
    if (!KNOWN_STEP_TYPES.has(s.step_type)) {
      return `Step ${i + 1} has an unknown step_type "${s.step_type}".`;
    }
    if (!Number.isFinite(s.delay_hours) || s.delay_hours < 0) {
      return `Step ${i + 1} has an invalid delay_hours (${String(s.delay_hours)}).`;
    }
  }
  return null;
}

export interface StepVersionRecord {
  version: number;
  steps: CampaignStepDraft[];
  created_at: string;
}

const DEMO_STEP_VERSIONS_KEY = "nxtsend_demo_campaign_step_versions_v1";

function loadDemoStepVersions(): Record<string, StepVersionRecord[]> {
  try {
    const raw = getDemoStorage().getItem(DEMO_STEP_VERSIONS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, StepVersionRecord[]>;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function saveDemoStepVersions(all: Record<string, StepVersionRecord[]>): void {
  try {
    getDemoStorage().setItem(DEMO_STEP_VERSIONS_KEY, JSON.stringify(all));
  } catch {
    // Demo storage full/unavailable — versions are best-effort; the
    // replace itself already succeeded or failed on its own merits.
  }
}

// ============================================================================
// Demo backend
// ============================================================================

function seedDemoSteps(): CampaignStep[] {
  // The mock module ships one example sequence; it belongs to the first
  // mock campaign. Other seeded campaigns honestly start with no steps.
  return MOCK_CAMPAIGN_STEPS.map((s) => ({
    id: s.id,
    campaign_id: "cmp_demo_001",
    step_order: s.step_order,
    step_type: s.step_type,
    delay_hours: s.delay_hours,
    subject: s.subject,
    content: s.content,
    config: {},
  }));
}

class DemoCampaignsRepository implements CampaignsRepository {
  readonly mode: DataMode = "demo";

  private loadCampaigns(): Campaign[] {
    return loadDemoCollection<Campaign>(DEMO_CAMPAIGNS_KEY, () =>
      MOCK_CAMPAIGNS.map((c) => ({ ...c }))
    );
  }
  private saveCampaigns(items: Campaign[]): void {
    saveDemoCollection(DEMO_CAMPAIGNS_KEY, items);
  }
  private loadSteps(): CampaignStep[] {
    return loadDemoCollection<CampaignStep>(DEMO_STEPS_KEY, seedDemoSteps);
  }
  private saveSteps(items: CampaignStep[]): void {
    saveDemoCollection(DEMO_STEPS_KEY, items);
  }
  private loadActivity(): ActivityEntry[] {
    return loadDemoCollection<ActivityEntry>(DEMO_ACTIVITY_KEY, () => []);
  }
  private saveActivity(items: ActivityEntry[]): void {
    saveDemoCollection(DEMO_ACTIVITY_KEY, items);
  }

  async listCampaigns(workspaceId: string): Promise<Campaign[]> {
    return this.loadCampaigns()
      .filter((c) => c.workspace_id === workspaceId)
      .sort((a, b) => b.created_at.localeCompare(a.created_at));
  }

  async getCampaign(workspaceId: string, id: string): Promise<Campaign | null> {
    return (
      this.loadCampaigns().find(
        (c) => c.id === id && c.workspace_id === workspaceId
      ) ?? null
    );
  }

  async getCampaignSteps(campaignId: string): Promise<CampaignStep[]> {
    return this.loadSteps()
      .filter((s) => s.campaign_id === campaignId)
      .sort((a, b) => a.step_order - b.step_order);
  }

  async createCampaign(
    workspaceId: string,
    input: CreateCampaignInput
  ): Promise<Campaign> {
    const now = new Date().toISOString();
    const campaign: Campaign = {
      id: `cmp_demo_${generateId()}`,
      workspace_id: workspaceId,
      name: input.name,
      type: input.type,
      status: input.status ?? "draft",
      created_by: DEMO_USER_ID,
      created_at: now,
      updated_at: now,
      // Wizard metadata persists in the demo store (the Supabase
      // backend stores the same fields in `campaigns.config`, 011).
      ...(input.description !== undefined
        ? { description: input.description }
        : {}),
      ...(input.audience_source !== undefined
        ? { audience_source: input.audience_source }
        : {}),
      ...(input.warmup_limits !== undefined
        ? { warmup_limits: input.warmup_limits }
        : {}),
      ...(input.warmup_day !== undefined
        ? { warmup_day: input.warmup_day }
        : {}),
      ...(input.sender_account_id !== undefined
        ? { sender_account_id: input.sender_account_id }
        : {}),
      ...(input.email_account_id !== undefined
        ? { email_account_id: input.email_account_id }
        : {}),
    };
    // WF-17: scheduled start rides on the record in demo mode (the
    // Supabase backend writes the real column — see below).
    if (input.scheduled_start_at !== undefined) {
      (campaign as Campaign & { scheduled_start_at?: string | null }).scheduled_start_at =
        input.scheduled_start_at;
    }
    const campaigns = this.loadCampaigns();
    campaigns.unshift(campaign);
    this.saveCampaigns(campaigns);

    await this.replaceCampaignSteps(campaign.id, input.steps);
    await this.appendActivity(workspaceId, {
      campaign_id: campaign.id,
      action: "campaign_created",
      details: `Campaign "${campaign.name}" created (${input.steps.length} steps, status ${campaign.status}). Simulated demo store — no messages were sent.`,
    });
    return campaign;
  }

  async updateCampaign(
    id: string,
    patch: Partial<
      Pick<
        Campaign,
        "name" | "type" | "status" | "description" | "audience_source" | "warmup_limits" | "warmup_day" | "sender_account_id" | "email_account_id"
      >
    > & { scheduled_start_at?: string | null }
  ): Promise<Campaign> {
    // LNK-03: launching a LinkedIn-step campaign requires a
    // connected LinkedIn provider (server-side enforcement).
    if (patch.status === "active") {
      assertLinkedInLaunchAllowed(await this.getCampaignSteps(id));
    }
    const campaigns = this.loadCampaigns();
    const idx = campaigns.findIndex((c) => c.id === id);
    if (idx < 0) throw new Error(`Campaign not found: ${id}`);
    const updated = {
      ...campaigns[idx],
      ...patch,
      updated_at: new Date().toISOString(),
    };
    campaigns[idx] = updated;
    this.saveCampaigns(campaigns);
    return updated;
  }

  async replaceCampaignSteps(
    campaignId: string,
    steps: CampaignStepDraft[]
  ): Promise<CampaignStep[]> {
    // WF-04 (demo): validate BEFORE deleting anything, and archive
    // the previous set first — a failed replace leaves the campaign
    // exactly as it was.
    const validationError = validateStepDrafts(steps);
    if (validationError) {
      throw new Error(`Failed to replace campaign steps: ${validationError}`);
    }
    const previous = await this.getCampaignSteps(campaignId);
    const allVersions = loadDemoStepVersions();
    const versions = allVersions[campaignId] ?? [];
    versions.unshift({
      version: versions.length + 1,
      steps: previous.map((s) => ({
        step_type: s.step_type,
        delay_hours: s.delay_hours,
        subject: s.subject,
        content: s.content,
        config: s.config,
      })),
      created_at: new Date().toISOString(),
    });
    allVersions[campaignId] = versions.slice(0, 20);
    saveDemoStepVersions(allVersions);
    const others = this.loadSteps().filter((s) => s.campaign_id !== campaignId);
    const mine: CampaignStep[] = steps.map((s, i) => ({
      id: `step_${generateId()}`,
      campaign_id: campaignId,
      step_order: i + 1,
      step_type: s.step_type,
      delay_hours: s.delay_hours,
      subject: s.subject,
      content: s.content,
      config: s.config ?? {},
    }));
    this.saveSteps([...others, ...mine]);
    return mine;
  }

  async listStepVersions(campaignId: string): Promise<StepVersionRecord[]> {
    return loadDemoStepVersions()[campaignId] ?? [];
  }

  async restoreStepVersion(
    campaignId: string,
    version: number
  ): Promise<CampaignStep[]> {
    const record = (loadDemoStepVersions()[campaignId] ?? []).find(
      (v) => v.version === version
    );
    if (!record) throw new Error(`Step version ${version} not found for campaign ${campaignId}`);
    return this.replaceCampaignSteps(campaignId, record.steps);
  }

  async setCampaignStatus(
    workspaceId: string,
    id: string,
    status: CampaignStatus
  ): Promise<void> {
    const campaign = await this.getCampaign(workspaceId, id);
    if (!campaign) throw new Error(`Campaign not found: ${id}`);
    await this.updateCampaign(id, { status });
    const meta = STATUS_ACTIVITY[status];
    if (meta) {
      await this.appendActivity(workspaceId, {
        campaign_id: id,
        action: meta.action,
        details: `Campaign "${campaign.name}" ${meta.verb}.`,
      });
    }
  }

  async duplicateCampaign(workspaceId: string, id: string): Promise<Campaign> {
    const source = await this.getCampaign(workspaceId, id);
    if (!source) throw new Error(`Campaign not found: ${id}`);
    const steps = await this.getCampaignSteps(id);
    const copy = await this.createCampaign(workspaceId, {
      name: `${source.name} (Copy)`,
      type: source.type,
      status: "draft",
      steps: steps.map((s) => ({
        step_type: s.step_type,
        delay_hours: s.delay_hours,
        subject: s.subject,
        content: s.content,
        config: s.config,
      })),
      description: source.description,
      audience_source: source.audience_source ?? undefined,
      warmup_limits: source.warmup_limits,
      warmup_day: source.warmup_day,
      sender_account_id: source.sender_account_id,
      email_account_id: source.email_account_id,
    });
    await this.appendActivity(workspaceId, {
      campaign_id: copy.id,
      action: "campaign_duplicated",
      details: `Duplicated from campaign "${source.name}".`,
    });
    return copy;
  }

  async deleteCampaign(workspaceId: string, id: string): Promise<void> {
    const campaign = await this.getCampaign(workspaceId, id);
    this.saveCampaigns(this.loadCampaigns().filter((c) => c.id !== id));
    this.saveSteps(this.loadSteps().filter((s) => s.campaign_id !== id));
    saveDemoCollection(
      DEMO_ENROLLMENTS_KEY,
      this.loadEnrollments().filter((e) => e.campaign_id !== id)
    );
    if (campaign) {
      await this.appendActivity(workspaceId, {
        campaign_id: null,
        action: "campaign_deleted",
        details: `Campaign "${campaign.name}" deleted.`,
      });
    }
  }

  async listActivity(workspaceId: string, campaignId?: string): Promise<ActivityEntry[]> {
    return this.loadActivity()
      .filter((a) => a.workspace_id === workspaceId)
      .filter((a) => !campaignId || a.campaign_id === campaignId)
      .sort((a, b) => b.created_at.localeCompare(a.created_at));
  }

  async appendActivity(
    workspaceId: string,
    entry: { campaign_id?: string | null; action: string; details: string }
  ): Promise<void> {
    const items = this.loadActivity();
    items.unshift({
      id: `act_${generateId()}`,
      workspace_id: workspaceId,
      campaign_id: entry.campaign_id ?? null,
      action: entry.action,
      details: entry.details,
      simulated: true, // demo backend: every entry is simulated by definition
      created_at: new Date().toISOString(),
    });
    this.saveActivity(items);
  }

  private loadEnrollments(): EnrollmentRecord[] {
    return loadDemoCollection<EnrollmentRecord>(DEMO_ENROLLMENTS_KEY, () => []);
  }

  async enrollLeads(
    workspaceId: string,
    campaignId: string,
    leadIds: string[]
  ): Promise<{ enrolled: number; skipped: number }> {
    const campaign = await this.getCampaign(workspaceId, campaignId);
    if (!campaign) throw new Error(`Campaign not found: ${campaignId}`);
    const existing = this.loadEnrollments().filter(
      (e) => e.campaign_id === campaignId
    );
    const existingLeadIds = new Set(existing.map((e) => e.lead_id));
    const fresh = leadIds.filter((id) => !existingLeadIds.has(id));
    const now = new Date().toISOString();
    const all = this.loadEnrollments();
    for (const leadId of fresh) {
      all.unshift({
        id: `enr_${generateId()}`,
        campaign_id: campaignId,
        lead_id: leadId,
        status: "pending",
        current_step: 0,
        enrolled_at: now,
      });
    }
    saveDemoCollection(DEMO_ENROLLMENTS_KEY, all);
    if (fresh.length > 0) {
      await this.appendActivity(workspaceId, {
        campaign_id: campaignId,
        action: "leads_enrolled",
        details: `Enrolled ${fresh.length} lead(s) into "${campaign.name}" (assignment recorded; sequence execution is simulated in demo mode).`,
      });
    }
    return { enrolled: fresh.length, skipped: leadIds.length - fresh.length };
  }

  async removeEnrollment(campaignId: string, leadId: string): Promise<void> {
    saveDemoCollection(
      DEMO_ENROLLMENTS_KEY,
      this.loadEnrollments().filter(
        (e) => !(e.campaign_id === campaignId && e.lead_id === leadId)
      )
    );
  }

  async listEnrollments(
    campaignId: string,
    opts?: { limit?: number; offset?: number }
  ): Promise<EnrollmentRecord[]> {
    // WF-20: paginate — the detail page must not pull every enrollment.
    const all = this.loadEnrollments()
      .filter((e) => e.campaign_id === campaignId)
      .sort((a, b) => b.enrolled_at.localeCompare(a.enrolled_at));
    if (opts?.limit === undefined) return all;
    return all.slice(opts.offset ?? 0, (opts.offset ?? 0) + opts.limit);
  }

  async countEnrollments(campaignId: string): Promise<number> {
    return this.loadEnrollments().filter((e) => e.campaign_id === campaignId)
      .length;
  }

  async updateEnrollment(
    enrollmentId: string,
    patch: {
      status?: string;
      current_step?: number;
      last_step_at?: string | null;
    }
  ): Promise<void> {
    const all = this.loadEnrollments();
    const idx = all.findIndex((e) => e.id === enrollmentId);
    if (idx < 0) throw new Error(`Enrollment not found: ${enrollmentId}`);
    all[idx] = { ...all[idx], ...patch };
    saveDemoCollection(DEMO_ENROLLMENTS_KEY, all);
  }
}

// ============================================================================
// Supabase backend
// ============================================================================

type Row = Record<string, unknown>;

/** Builds the `campaigns.config` JSONB payload from wizard metadata. */
function configFromMetadata(input: {
  description?: string;
  audience_source?: CampaignAudienceSource | null;
  warmup_limits?: WarmupLimits;
  /** Sender's warm-up program day at save time (snapshot; see Campaign.warmup_day). */
  warmup_day?: number | null;
}): Record<string, unknown> {
  const config: Record<string, unknown> = {};
  if (input.description !== undefined) config.description = input.description;
  if (input.audience_source !== undefined)
    config.audience_source = input.audience_source;
  if (input.warmup_limits !== undefined)
    config.warmup_limits = input.warmup_limits;
  if (input.warmup_day !== undefined) config.warmup_day = input.warmup_day;
  return config;
}

function rowToCampaign(row: Row): Campaign {
  // Wizard metadata (description / audience source / warm-up limits)
  // lives in the `campaigns.config` JSONB column (migration 011) and
  // is read back out of the `config` object when present.
  const config =
    row.config && typeof row.config === "object"
      ? (row.config as Record<string, unknown>)
      : {};
  const campaign: Campaign = {
    id: String(row.id),
    workspace_id: String(row.workspace_id),
    name: String(row.name ?? ""),
    type: (row.type as CampaignType) ?? "linkedin",
    status: (row.status as CampaignStatus) ?? "draft",
    created_by: String(row.created_by ?? ""),
    created_at: String(row.created_at ?? new Date().toISOString()),
    updated_at: String(row.updated_at ?? new Date().toISOString()),
    ...(typeof config.description === "string"
      ? { description: config.description }
      : {}),
    ...(config.audience_source &&
    typeof config.audience_source === "object"
      ? {
          audience_source: config.audience_source as CampaignAudienceSource,
        }
      : {}),
    ...(config.warmup_limits && typeof config.warmup_limits === "object"
      ? { warmup_limits: config.warmup_limits as WarmupLimits }
      : {}),
    ...(config.warmup_day === null || typeof config.warmup_day === "number"
      ? { warmup_day: config.warmup_day as number | null }
      : {}),
    // Account references are real columns (migration 011); rows from
    // a pre-011 select simply lack the keys and stay undefined.
    ...(row.sender_account_id !== undefined
      ? {
          sender_account_id:
            (row.sender_account_id as string | null) ?? null,
        }
      : {}),
    ...(row.email_account_id !== undefined
      ? {
          email_account_id: (row.email_account_id as string | null) ?? null,
        }
      : {}),
  };
  // WF-17: scheduled start is a real column (migration 041). The
  // shared Campaign type predates it, so it rides on the object at
  // runtime and is read via getCampaignScheduledStartAt().
  if (typeof row.scheduled_start_at === "string" && row.scheduled_start_at) {
    (campaign as Campaign & { scheduled_start_at?: string | null }).scheduled_start_at =
      row.scheduled_start_at;
  }
  return campaign;
}

function rowToStep(row: Row): CampaignStep {
  return {
    id: String(row.id),
    campaign_id: String(row.campaign_id),
    step_order: Number(row.step_order ?? 0),
    step_type: row.step_type as StepType,
    delay_hours: Number(row.delay_hours ?? 0),
    subject: (row.subject as string) ?? undefined,
    content: (row.content as string) ?? undefined,
    config:
      row.config && typeof row.config === "object"
        ? (row.config as Record<string, unknown>)
        : {},
  };
}

function rowToActivity(row: Row): ActivityEntry {
  return {
    id: String(row.id),
    workspace_id: String(row.workspace_id),
    campaign_id: (row.campaign_id as string) ?? null,
    action: String(row.action ?? ""),
    details: String(row.details ?? ""),
    simulated: Boolean(row.simulated),
    created_at: String(row.created_at ?? new Date().toISOString()),
  };
}

class SupabaseCampaignsRepository implements CampaignsRepository {
  readonly mode: DataMode = "supabase";

  private client() {
    const supabase = createClient();
    if (!supabase) {
      throw new Error("Supabase client unavailable while data mode is 'supabase'");
    }
    return supabase;
  }

  private async actorId(): Promise<string | null> {
    const {
      data: { user },
    } = await this.client().auth.getUser();
    return user?.id ?? null;
  }

  /**
   * Internal lifecycle logging is best-effort: a failed activity write
   * (e.g. migration 003 not applied yet) must not fail the lifecycle action
   * itself, which has already committed. The public appendActivity()
   * remains strict and throws.
   */
  private async logActivity(
    workspaceId: string,
    entry: { campaign_id?: string | null; action: string; details: string }
  ): Promise<void> {
    try {
      await this.appendActivity(workspaceId, entry);
    } catch (err) {
      console.error("[NxtSend] Failed to record campaign activity:", err);
    }
  }

  async listCampaigns(workspaceId: string): Promise<Campaign[]> {
    const { data, error } = await this.client()
      .from("campaigns")
      .select("*")
      .eq("workspace_id", workspaceId)
      .order("created_at", { ascending: false });
    if (error) throw new Error(`Failed to load campaigns: ${error.message}`);
    return (data ?? []).map((r) => rowToCampaign(r as Row));
  }

  async getCampaign(workspaceId: string, id: string): Promise<Campaign | null> {
    const { data, error } = await this.client()
      .from("campaigns")
      .select("*")
      .eq("workspace_id", workspaceId)
      .eq("id", id)
      .maybeSingle();
    if (error) throw new Error(`Failed to load campaign: ${error.message}`);
    return data ? rowToCampaign(data as Row) : null;
  }

  async getCampaignSteps(campaignId: string): Promise<CampaignStep[]> {
    const { data, error } = await this.client()
      .from("campaign_steps")
      .select("*")
      .eq("campaign_id", campaignId)
      .order("step_order", { ascending: true });
    if (error) throw new Error(`Failed to load campaign steps: ${error.message}`);
    return (data ?? []).map((r) => rowToStep(r as Row));
  }

  async createCampaign(
    workspaceId: string,
    input: CreateCampaignInput
  ): Promise<Campaign> {
    const supabase = this.client();
    // SEC-15: plan quota is enforced server-side before the insert —
    // a free workspace cannot create a 4th campaign. The effective
    // plan comes from the subscription row (never workspaces.plan).
    await enforcePlanLimit({
      metric: "campaigns",
      additional: 1,
      resolvePlan: async () =>
        (await resolveWorkspaceEntitlement(supabase, workspaceId)).plan,
      countUsed: async () => {
        const { count, error } = await supabase
          .from("campaigns")
          .select("id", { count: "exact", head: true })
          .eq("workspace_id", workspaceId);
        if (error) throw new Error(`Failed to check campaign quota: ${error.message}`);
        return count ?? 0;
      },
    });
    const createdBy = await this.actorId();
    // Wizard metadata persists in the `config` JSONB column
    // (migration 011); rowToCampaign reads it back on every load.
    const { data, error } = await supabase
      .from("campaigns")
      .insert({
        workspace_id: workspaceId,
        name: input.name,
        type: input.type,
        status: input.status ?? "draft",
        created_by: createdBy,
        config: configFromMetadata(input),
        // Account reference columns (migration 011) — written only
        // when the caller provides them.
        ...(input.sender_account_id !== undefined
          ? { sender_account_id: input.sender_account_id }
          : {}),
        ...(input.email_account_id !== undefined
          ? { email_account_id: input.email_account_id }
          : {}),
        // WF-17: scheduled start (migration 041 column) — written
        // only when the caller provides it, so classic creates keep
        // working before 041 is applied.
        ...(input.scheduled_start_at !== undefined
          ? { scheduled_start_at: input.scheduled_start_at }
          : {}),
      })
      .select("*")
      .single();
    if (error) throw new Error(`Failed to create campaign: ${error.message}`);
    const campaign = rowToCampaign(data as Row);

    await this.replaceCampaignSteps(campaign.id, input.steps);
    await this.logActivity(workspaceId, {
      campaign_id: campaign.id,
      action: "campaign_created",
      details: `Campaign "${campaign.name}" created (${input.steps.length} steps, status ${campaign.status}).`,
    });
    return campaign;
  }

  async updateCampaign(
    id: string,
    patch: Partial<
      Pick<
        Campaign,
        "name" | "type" | "status" | "description" | "audience_source" | "warmup_limits" | "warmup_day" | "sender_account_id" | "email_account_id"
      >
    > & { scheduled_start_at?: string | null }
  ): Promise<Campaign> {
    // LNK-03: launching a LinkedIn-step campaign requires a
    // connected LinkedIn provider (server-side enforcement).
    if (patch.status === "active") {
      assertLinkedInLaunchAllowed(await this.getCampaignSteps(id));
    }
    const dbPatch: Record<string, unknown> = {
      updated_at: new Date().toISOString(),
    };
    if (patch.name !== undefined) dbPatch.name = patch.name;
    if (patch.type !== undefined) dbPatch.type = patch.type;
    if (patch.status !== undefined) dbPatch.status = patch.status;
    // WF-17: null clears a previous schedule.
    if (patch.scheduled_start_at !== undefined)
      dbPatch.scheduled_start_at = patch.scheduled_start_at;
    // Account references are plain columns (migration 011); null
    // clears the reference (e.g. after the account was deleted).
    if (patch.sender_account_id !== undefined)
      dbPatch.sender_account_id = patch.sender_account_id;
    if (patch.email_account_id !== undefined)
      dbPatch.email_account_id = patch.email_account_id;
    // Wizard metadata merges into the existing `config` JSONB
    // (migration 011) so updating one field never wipes the others.
    const metadata = configFromMetadata(patch);
    if (Object.keys(metadata).length > 0) {
      const { data: existing, error: readError } = await this.client()
        .from("campaigns")
        .select("config")
        .eq("id", id)
        .maybeSingle();
      if (readError) {
        throw new Error(`Failed to update campaign: ${readError.message}`);
      }
      const existingConfig =
        existing?.config && typeof existing.config === "object"
          ? (existing.config as Record<string, unknown>)
          : {};
      dbPatch.config = { ...existingConfig, ...metadata };
    }
    const { data, error } = await this.client()
      .from("campaigns")
      .update(dbPatch)
      .eq("id", id)
      .select("*")
      .single();
    if (error) throw new Error(`Failed to update campaign: ${error.message}`);
    return rowToCampaign(data as Row);
  }

  /**
   * WF-04: atomic step replacement through the migration-041 RPC
   * `replace_steps_tx` — delete + insert + version bump + archiving
   * the previous set happen in ONE database transaction, so an insert
   * failure can never leave the campaign step-less. Falls back to the
   * legacy delete-then-insert ONLY when the RPC does not exist yet
   * (041 not applied); the fallback validates the drafts first and
   * archives the previous set best-effort before deleting.
   */
  async replaceCampaignSteps(
    campaignId: string,
    steps: CampaignStepDraft[]
  ): Promise<CampaignStep[]> {
    const supabase = this.client();
    const validationError = validateStepDrafts(steps);
    if (validationError) {
      throw new Error(`Failed to replace campaign steps: ${validationError}`);
    }
    const payload = steps.map((s) => ({
      step_type: s.step_type,
      delay_hours: s.delay_hours,
      subject: s.subject ?? null,
      content: s.content ?? null,
      config: s.config ?? {},
    }));
    const { data, error } = await supabase.rpc("replace_steps_tx", {
      p_campaign_id: campaignId,
      p_steps: payload,
    });
    if (!error) {
      return ((data ?? []) as Row[]).map((r) => rowToStep(r));
    }
    const message = error.message ?? "";
    const rpcMissing =
      message.includes("replace_steps_tx") ||
      message.includes("Could not find the function") ||
      message.includes("PGRST202") ||
      message.includes("function public.replace_steps_tx") ||
      /does not exist/i.test(message);
    if (!rpcMissing) {
      // The RPC ran and failed (e.g. an invalid step_type): the
      // transaction rolled back, the previous steps survived — surface
      // the failure, do NOT fall back to the non-atomic path.
      throw new Error(`Failed to replace campaign steps: ${message}`);
    }
    // Legacy path (pre-041 database): archive first, then delete+insert.
    const previous = await this.getCampaignSteps(campaignId);
    try {
      const versions = await this.listStepVersions(campaignId);
      const nextVersion = (versions[0]?.version ?? 0) + 1;
      await supabase.from("campaign_step_versions").insert({
        campaign_id: campaignId,
        version: nextVersion,
        steps: previous.map((s) => ({
          step_type: s.step_type,
          delay_hours: s.delay_hours,
          subject: s.subject,
          content: s.content,
          config: s.config,
        })),
      });
    } catch (err) {
      console.error("[NxtSend] Failed to archive previous step set:", err);
    }
    const { error: delError } = await supabase
      .from("campaign_steps")
      .delete()
      .eq("campaign_id", campaignId);
    if (delError) {
      throw new Error(`Failed to replace campaign steps: ${delError.message}`);
    }
    if (steps.length === 0) return [];
    const rows = steps.map((s, i) => ({
      campaign_id: campaignId,
      step_order: i + 1,
      step_type: s.step_type,
      delay_hours: s.delay_hours,
      subject: s.subject ?? null,
      content: s.content ?? null,
      config: s.config ?? {},
    }));
    const { data: inserted, error: insertError } = await supabase
      .from("campaign_steps")
      .insert(rows)
      .select("*");
    if (insertError) {
      throw new Error(`Failed to save campaign steps: ${insertError.message}`);
    }
    return (inserted ?? []).map((r) => rowToStep(r as Row));
  }

  async listStepVersions(campaignId: string): Promise<StepVersionRecord[]> {
    const { data, error } = await this.client()
      .from("campaign_step_versions")
      .select("version, steps, created_at")
      .eq("campaign_id", campaignId)
      .order("version", { ascending: false })
      .limit(20);
    if (error) return [];
    return (data ?? []).map((r) => {
      const row = r as Row;
      const steps = Array.isArray(row.steps)
        ? (row.steps as CampaignStepDraft[])
        : [];
      return {
        version: Number(row.version ?? 0),
        steps,
        created_at: String(row.created_at ?? ""),
      };
    });
  }

  async restoreStepVersion(
    campaignId: string,
    version: number
  ): Promise<CampaignStep[]> {
    const versions = await this.listStepVersions(campaignId);
    const record = versions.find((v) => v.version === version);
    if (!record) {
      throw new Error(`Step version ${version} not found for campaign ${campaignId}`);
    }
    return this.replaceCampaignSteps(campaignId, record.steps);
  }

  async setCampaignStatus(
    workspaceId: string,
    id: string,
    status: CampaignStatus
  ): Promise<void> {
    const campaign = await this.getCampaign(workspaceId, id);
    if (!campaign) throw new Error(`Campaign not found: ${id}`);
    await this.updateCampaign(id, { status });
    const meta = STATUS_ACTIVITY[status];
    if (meta) {
      await this.logActivity(workspaceId, {
        campaign_id: id,
        action: meta.action,
        details: `Campaign "${campaign.name}" ${meta.verb}.`,
      });
    }
  }

  async duplicateCampaign(workspaceId: string, id: string): Promise<Campaign> {
    const source = await this.getCampaign(workspaceId, id);
    if (!source) throw new Error(`Campaign not found: ${id}`);
    const steps = await this.getCampaignSteps(id);
    const copy = await this.createCampaign(workspaceId, {
      name: `${source.name} (Copy)`,
      type: source.type,
      status: "draft",
      steps: steps.map((s) => ({
        step_type: s.step_type,
        delay_hours: s.delay_hours,
        subject: s.subject,
        content: s.content,
        config: s.config,
      })),
      description: source.description,
      audience_source: source.audience_source ?? undefined,
      warmup_limits: source.warmup_limits,
      warmup_day: source.warmup_day,
      sender_account_id: source.sender_account_id,
      email_account_id: source.email_account_id,
    });
    await this.logActivity(workspaceId, {
      campaign_id: copy.id,
      action: "campaign_duplicated",
      details: `Duplicated from campaign "${source.name}".`,
    });
    return copy;
  }

  async deleteCampaign(workspaceId: string, id: string): Promise<void> {
    const campaign = await this.getCampaign(workspaceId, id);
    const supabase = this.client();
    // WF-23: delete children EXPLICITLY — do not rely solely on the
    // FK ON DELETE CASCADE (which only holds if migration 001 was
    // applied live, something the repo cannot prove). Messages keep
    // their history: their campaign_id is SET NULL by the FK.
    for (const table of [
      "campaign_step_versions",
      "campaign_steps",
      "campaign_enrollments",
      "campaign_activity",
    ]) {
      const { error } = await supabase
        .from(table)
        .delete()
        .eq("campaign_id", id);
      if (error) {
        throw new Error(`Failed to delete campaign children (${table}): ${error.message}`);
      }
    }
    const { error } = await supabase
      .from("campaigns")
      .delete()
      .eq("id", id)
      .eq("workspace_id", workspaceId);
    if (error) throw new Error(`Failed to delete campaign: ${error.message}`);
    if (campaign) {
      await this.logActivity(workspaceId, {
        campaign_id: null,
        action: "campaign_deleted",
        details: `Campaign "${campaign.name}" deleted.`,
      });
    }
  }

  async listActivity(workspaceId: string, campaignId?: string): Promise<ActivityEntry[]> {
    let query = this.client()
      .from("campaign_activity")
      .select("*")
      .eq("workspace_id", workspaceId)
      .order("created_at", { ascending: false })
      .limit(100);
    if (campaignId) {
      query = query.eq("campaign_id", campaignId);
    }
    const { data, error } = await query;
    if (error) throw new Error(`Failed to load activity: ${error.message}`);
    return (data ?? []).map((r) => rowToActivity(r as Row));
  }

  async appendActivity(
    workspaceId: string,
    entry: { campaign_id?: string | null; action: string; details: string }
  ): Promise<void> {
    const actorId = await this.actorId();
    const { error } = await this.client()
      .from("campaign_activity")
      .insert({
        workspace_id: workspaceId,
        campaign_id: entry.campaign_id ?? null,
        actor_id: actorId,
        action: entry.action,
        details: entry.details,
        simulated: false,
      });
    if (error) throw new Error(`Failed to record activity: ${error.message}`);
  }

  async enrollLeads(
    workspaceId: string,
    campaignId: string,
    leadIds: string[]
  ): Promise<{ enrolled: number; skipped: number }> {
    if (leadIds.length === 0) return { enrolled: 0, skipped: 0 };
    const campaign = await this.getCampaign(workspaceId, campaignId);
    if (!campaign) throw new Error(`Campaign not found: ${campaignId}`);
    const rows = leadIds.map((leadId) => ({
      campaign_id: campaignId,
      lead_id: leadId,
      status: "pending" as const,
      current_step: 0,
    }));
    // The UNIQUE (campaign_id, lead_id) constraint + ignoreDuplicates makes
    // re-enrolling an already-enrolled lead a no-op instead of an error.
    const { data, error } = await this.client()
      .from("campaign_enrollments")
      .upsert(rows, { onConflict: "campaign_id,lead_id", ignoreDuplicates: true })
      .select("id");
    if (error) throw new Error(`Failed to enroll leads: ${error.message}`);
    const enrolled = data?.length ?? 0;
    if (enrolled > 0) {
      await this.logActivity(workspaceId, {
        campaign_id: campaignId,
        action: "leads_enrolled",
        details: `Enrolled ${enrolled} lead(s) into "${campaign.name}" (assignment recorded; no steps executed yet).`,
      });
    }
    return { enrolled, skipped: leadIds.length - enrolled };
  }

  async removeEnrollment(campaignId: string, leadId: string): Promise<void> {
    const { error } = await this.client()
      .from("campaign_enrollments")
      .delete()
      .eq("campaign_id", campaignId)
      .eq("lead_id", leadId);
    if (error) throw new Error(`Failed to remove enrollment: ${error.message}`);
  }

  async listEnrollments(
    campaignId: string,
    opts?: { limit?: number; offset?: number }
  ): Promise<EnrollmentRecord[]> {
    // WF-20: server-side pagination — never fetch all enrollments.
    let query = this.client()
      .from("campaign_enrollments")
      .select("*")
      .eq("campaign_id", campaignId)
      .order("enrolled_at", { ascending: false });
    if (opts?.limit !== undefined) {
      const offset = opts.offset ?? 0;
      query = query.range(offset, offset + opts.limit - 1);
    }
    const { data, error } = await query;
    if (error) throw new Error(`Failed to load enrollments: ${error.message}`);
    return (data ?? []).map((r) => {
      const row = r as Row;
      return {
        id: String(row.id),
        campaign_id: String(row.campaign_id),
        lead_id: String(row.lead_id),
        status: String(row.status ?? "pending"),
        current_step: Number(row.current_step ?? 0),
        enrolled_at: String(row.enrolled_at ?? new Date().toISOString()),
        last_step_at: (row.last_step_at as string | null) ?? null,
      };
    });
  }

  async countEnrollments(campaignId: string): Promise<number> {
    const { count, error } = await this.client()
      .from("campaign_enrollments")
      .select("id", { count: "exact", head: true })
      .eq("campaign_id", campaignId);
    if (error) throw new Error(`Failed to count enrollments: ${error.message}`);
    return count ?? 0;
  }

  async updateEnrollment(
    enrollmentId: string,
    patch: {
      status?: string;
      current_step?: number;
      last_step_at?: string | null;
    }
  ): Promise<void> {
    const { error } = await this.client()
      .from("campaign_enrollments")
      .update({ ...patch, updated_at: new Date().toISOString() })
      .eq("id", enrollmentId);
    if (error) throw new Error(`Failed to update enrollment: ${error.message}`);
  }
}

// ============================================================================
// Factory
// ============================================================================

export function createCampaignsRepository(
  mode: DataMode = getDataMode()
): CampaignsRepository {
  const repo =
    mode === "supabase"
      ? new SupabaseCampaignsRepository()
      : new DemoCampaignsRepository();
  return withFollowUpProducer(withCampaignWebhookEvents(repo));
}
