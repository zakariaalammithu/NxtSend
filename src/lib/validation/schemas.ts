/**
 * Shared zod schemas — one per resource (SEC-07).
 *
 * Before this module, zero of the 330 API routes validated their
 * bodies server-side: routes trusted `req.json()` casts, so wrong
 * types, oversized strings and unexpected fields reached the
 * repositories. These schemas are the single source of body shapes
 * for the routes that enforce them (see ./helpers.ts and the
 * `bodySchema` option on withRestRoute).
 *
 * HONEST API NOTE — this repo does NOT use the real `zod` package:
 * tsconfig maps `"zod"` to the self-contained shim in
 * `src/lib/compat/zod.ts` (string/boolean/number/object/enum +
 * `.optional()` / `.refine()` only). The extra primitives this file
 * needs (arrays, open records, uuid/url/int checks) live in
 * ./primitives.ts as subclasses of the shim's own `ZodType` — the
 * shim itself is untouched. Consequences callers must know:
 *  - Unknown keys are STRIPPED by the shim's ZodObject (the result
 *    only ever contains shape keys). There is no `.strict()`:
 *    a request with an unexpected field is accepted and the field
 *    is dropped — it can never reach a repository. REST and admin
 *    schemas therefore behave the same way here (strip, never
 *    reject); the api.ts handlers additionally field-pick, so a
 *    stripped key can never reach a repository either way.
 *  - `.optional()` in the shim also accepts `null` and `""` as
 *    "missing" (maps them to `undefined`). A field that is
 *    `.nullable().optional()` in real zod is just `.optional()` here.
 *  - There is no `.default()`: routes apply defaults with `??`
 *    after validation (see the call sites).
 *  - There is no `.trim()` / `.toLowerCase()`: routes normalise
 *    (trim/lowercase) after validation where the old code did.
 *
 * Length caps mirror the tightest real constraint (DB column, UI
 * maxlength, or the handler's own guard) so a valid request that
 * passed before still passes now.
 */

import { z } from "zod";
import {
  hhmmString,
  intNumber,
  nonEmptyString,
  nonNegativeNumber,
  positiveNumber,
  urlString,
  uuidString,
  zodArray,
  zodRecord,
} from "./primitives";

/** Reusable field validators. */
export const uuidSchema = uuidString();
export const emailSchema = z.string().email("must be a valid email").max(254);
export const shortText = (max: number) => z.string().max(max);
export const nonEmptyText = (max: number) => nonEmptyString(max);
export const optionalText = (max: number) =>
  z.string().max(max).optional();
export const urlSchema = (max = 2048) => urlString(max);

/** Lead statuses accepted by the REST API and the data layer. */
export const leadStatusSchema = z.enum([
  "new",
  "contacted",
  "replied",
  "converted",
  "unresponsive",
]);

/**
 * One lead as accepted by POST /v1/leads and the CSV import path.
 * Every field is optional (the data layer supplies defaults); the
 * fields object is shared with leadPatchSchema below.
 */
const leadFields = {
  first_name: z.string().max(120).optional(),
  last_name: z.string().max(120).optional(),
  email: z.string().email("must be a valid email").max(254).optional(),
  company: z.string().max(200).optional(),
  job_title: z.string().max(200).optional(),
  linkedin_url: z.string().max(2048).optional(),
  status: leadStatusSchema.optional(),
  tags: zodArray(z.string().max(80), { max: 100 }).optional(),
  custom_fields: zodRecord().optional(),
};

export const leadInputSchema = z.object(leadFields);

/**
 * PATCH /v1/leads/[id] — every field optional, at least one present.
 * (The shim has no `.partial()`; the shape is shared with
 * leadInputSchema, which is already all-optional.)
 */
export const leadPatchSchema = z.object(leadFields).refine(
  (v) => Object.values(v).some((val) => val !== undefined),
  { message: "at least one field must be provided" }
);

/** POST /v1/leads/import — bulk create, max 100 per call (as documented). */
export const leadImportSchema = z.object({
  leads: zodArray(leadInputSchema, { min: 1, max: 100 }),
});

/** Sequence step types (src/types StepType + rest/api VALID_STEP_TYPES). */
export const stepTypeSchema = z.enum([
  "connection_request",
  "linkedin_message",
  "email",
  "wait",
  "condition",
  "like_post",
  "view_profile",
  "endorse_skills",
]);

export const campaignStepSchema = z.object({
  step_type: stepTypeSchema,
  // No `.default(0)`: parseCampaignSteps defaults a missing
  // delay_hours to 0 itself, so the schema leaves it optional.
  delay_hours: intNumber(0, 24 * 365).optional(),
  subject: z.string().max(500).optional(),
  content: z.string().max(100_000).optional(),
  config: zodRecord().optional(),
});

export const campaignTypeSchema = z.enum(["linkedin", "email", "mixed"]);

export const campaignStatusSchema = z.enum(["draft", "active", "paused", "archived"]);

/** POST /v1/campaigns — create. `status` may only be draft on create. */
export const campaignInputSchema = z.object({
  name: nonEmptyText(200),
  type: campaignTypeSchema.optional(),
  status: z.enum(["draft"]).optional(),
  description: z.string().max(2000).optional(),
  steps: zodArray(campaignStepSchema, { min: 1, max: 50 }),
});

/** PATCH /v1/campaigns/[id] — partial update. */
export const campaignPatchSchema = z
  .object({
    name: nonEmptyText(200).optional(),
    type: campaignTypeSchema.optional(),
    status: campaignStatusSchema.optional(),
    description: z.string().max(2000).optional(),
    // `.nullable()` in real zod; the shim's `.optional()` already
    // accepts null as missing (see the header note).
    sender_account_id: z.string().max(120).optional(),
    email_account_id: z.string().max(120).optional(),
  })
  .refine((v) => Object.values(v).some((val) => val !== undefined), {
    message: "at least one field must be provided",
  });

/** PUT /v1/campaigns/[id]/steps — full step replacement. */
export const replaceStepsSchema = z.object({
  steps: zodArray(campaignStepSchema, { min: 1, max: 50 }),
});

/** POST /v1/campaigns/[id]/leads — enroll leads by id. */
export const addLeadsToCampaignSchema = z.object({
  lead_ids: zodArray(z.string().max(120), { min: 1, max: 100 }),
});

/** POST /v1/conversations/:id/replies (REST) — text replies only:
 * content is required (no voice notes over the REST API). */
export const sendReplySchema = z.object({
  content: nonEmptyText(100_000),
  subject: z.string().max(500).optional(),
  idempotencyKey: z.string().max(200).optional(),
});

/**
 * POST /api/inbox/conversations/[id]/reply (session route) — the
 * dashboard reply box. Differs from the REST schema in two ways
 * that the route's own rules require:
 *  - `content` may be empty when a voice note is attached
 *    (voice-only replies; sendInboxReply enforces "empty text needs
 *    a voice note" itself), so it is optional here, not non-empty.
 *  - `idempotencyKey` is REQUIRED (a retry must never send twice).
 *  - `voiceNote` is accepted: either a storage `path` (must belong
 *    to the caller's workspace) or inline `dataBase64` audio. The
 *    route therefore uses a 16 MiB body cap instead of the default
 *    256 KiB — the audio rides inline as base64.
 */
export const inboxReplySchema = z
  .object({
    content: z.string().max(100_000).optional(),
    subject: z.string().max(500).optional(),
    idempotencyKey: z.string().min(1).max(200),
    voiceNote: z
      .object({
        path: z.string().max(500).optional(),
        dataBase64: z.string().max(20_000_000).optional(),
        contentType: z.string().max(100).optional(),
        filename: z.string().max(255).optional(),
        durationSec: nonNegativeNumber().optional(),
        language: z.string().max(20).optional(),
        transcript: z.string().max(100_000).optional(),
      })
      .optional(),
  })
  // Mirrors src/lib/inbox/reply.ts: a reply may be voice-only, but
  // empty text with no voice note is refused downstream
  // ("empty_content"). Enforced here too so the 400 happens at the
  // boundary. Note the shim maps "" to undefined for .optional()
  // fields, so Boolean(content) is false for "" and for absent.
  .refine((v) => Boolean(v.content) || v.voiceNote !== undefined, {
    message: "Reply content must not be empty.",
  });

/** POST /v1/webhooks/subscribe. */
export const subscribeWebhookSchema = z.object({
  event: z.enum([
    "lead.created",
    "lead.updated",
    "lead.added_to_campaign",
    "lead.removed_from_campaign",
    "campaign.created",
    "campaign.status_changed",
    "conversation.reply_created",
    "subscription.changed",
  ]),
  target_url: urlSchema(),
});

/** POST /v1/webhooks/unsubscribe. */
export const unsubscribeWebhookSchema = z.object({
  id: z.string().min(1).max(200),
});

/** POST /v1/follow-ups (scheduled replies) — body + scheduled_at. */
export const scheduleFollowUpSchema = z.object({
  conversation_id: z.string().min(1).max(200),
  body: nonEmptyText(100_000),
  scheduled_at: z.string().min(1).max(100),
});

/**
 * POST /api/webhooks/config — legacy webhook subscription. The event
 * list is the LEGACY six (src/lib/webhooks/events.ts
 * WEBHOOK_EVENT_TYPES) — NOT the platform eight: the legacy
 * dispatcher only ever emits these six, and the old code silently
 * filtered anything else out. `conversation.reply_created` and
 * `subscription.changed` belong to the platform system only
 * (subscribeWebhookSchema) and are rejected here.
 */
export const webhookConfigSchema = z.object({
  url: z.string().max(2048),
  events: zodArray(
    z.enum([
      "lead.created",
      "lead.updated",
      "lead.added_to_campaign",
      "lead.removed_from_campaign",
      "campaign.created",
      "campaign.status_changed",
    ]),
    { max: 20 }
  ).optional(),
  enabled: z.boolean().optional(),
});

/** POST /api/admin/users/status — suspend / reactivate. */
export const userStatusSchema = z.object({
  userId: uuidSchema,
  status: z.enum(["active", "suspended"]),
});

/** POST /api/admin/bootstrap — one-time super_admin promotion. */
export const bootstrapSchema = z.object({
  secret: z.string().min(1).max(500),
  email: emailSchema.optional(),
});

/** POST /api/billing/checkout. */
export const checkoutSchema = z.object({
  plan: z.enum(["starter", "growth", "agency"]),
  interval: z.enum(["monthly", "annual"]).optional(),
});

/** POST /api/integrations/n8n/api-keys — create an n8n API key. */
export const apiKeyCreateSchema = z.object({
  // No `.default()`: the route applies `?? ""` / `?? []`.
  name: z.string().max(120).optional(),
  scopes: zodArray(z.enum(["n8n.read", "n8n.write"])).optional(),
  expires_at: z.string().optional(),
});

/** POST /api/integrations/zapier/emit — `{type, data}`. The `type`
 * must additionally be one of the known Zapier webhook event types
 * (checked by isZapierWebhookEventType in the route); this schema
 * only pins the body shape. No `.default()`: the routes apply
 * `?? {}` for a missing `data`. */
export const emitWebhookEventSchema = z.object({
  type: z.string().min(1),
  data: zodRecord().optional(),
});

/**
 * Transport-only gate for admin routes whose fields are validated
 * downstream (e.g. PUT /api/admin/settings → updateAdminSettings,
 * the Integration Hub create/update routes → validate* in
 * hub-core). Pins the 256 KiB cap + "must be a JSON object" without
 * duplicating the downstream field rules. This is an open record
 * (keys pass through unchanged) — the downstream validator is the
 * authority on fields.
 */
export const looseObjectSchema = zodRecord();

/** POST /api/admin/users/role — change a user's platform role. */
export const userRoleSchema = z.object({
  userId: uuidSchema,
  role: z.enum(["user", "admin", "super_admin"]),
});

/** POST /api/admin/sessions — revoke another user's sessions. */
export const sessionRevokeSchema = z.object({
  userId: uuidSchema,
});

/** POST /api/admin/submissions/status — mark a submission read/unread. */
export const submissionStatusSchema = z.object({
  id: z.string().min(1),
  status: z.enum(["read", "unread"]),
});

/** POST /api/admin/submissions/retry-notification — `{id}` only. */
export const submissionIdSchema = z.object({
  id: z.string().min(1),
});

/** PATCH /api/admin/workspaces/[id] — suspend / unsuspend / transfer. */
export const workspaceActionSchema = z.object({
  action: z.enum(["suspend", "unsuspend", "transfer"]),
  newOwnerId: uuidSchema.optional(),
});

/**
 * POST /api/admin/workspaces/[id]/plan — super-admin plan grant /
 * cancel / refund. `plan` is required by the route for "grant" and
 * `paymentIntentId` for "refund" (those checks stay in the route
 * with their specific messages); the schema pins the types. A
 * non-positive `amount` is rejected here instead of being silently
 * treated as "full refund" by the route's fallback.
 */
export const workspacePlanSchema = z.object({
  action: z.enum(["grant", "cancel", "refund"]),
  plan: z.enum(["free", "starter", "growth", "agency"]).optional(),
  paymentIntentId: z.string().min(1).optional(),
  amount: positiveNumber().optional(),
});

/**
 * POST /api/admin/integration-hub/credentials/[id]/reveal|copy —
 * `{reason?}`. The body may be empty (the Hub validator treats a
 * missing body as `{}`); use readValidatedJsonBody with
 * allowEmpty. Unknown keys are stripped — only `reason` is read.
 */
export const disclosureSchema = z.object({
  reason: z.string().max(500).optional(),
});

/**
 * POST /api/admin/integration-hub/integrations/[slug]/copy-package
 * — `{format?, includeCredentialIds?}`. The body may be empty
 * (defaults: format "md", no credential ids); use allowEmpty.
 */
export const copyPackageSchema = z.object({
  format: z.enum(["md", "json"]).optional(),
  includeCredentialIds: zodArray(z.string().min(1)).optional(),
});

// ── Session routes (non-admin) ──────────────────────────────────────────────
// NOTE on ids: session routes run in Demo Mode too, where ids are
// `ws_demo_001` / `usr_demo_001` — NOT UUIDs. Workspace/user ids in
// THESE schemas are therefore `z.string().min(1)`, never uuidSchema
// (the admin routes above are live-only — requireAdminApi 503s in
// demo mode — so uuidSchema is correct there).

/** POST /api/workspaces — create a workspace. The 80-char limit
 * mirrors the route's own rule (kept as the second check). */
export const workspaceCreateSchema = z.object({
  name: nonEmptyString(80),
});

/** POST /api/workspaces/switch — switch the active workspace. */
export const workspaceSwitchSchema = z.object({
  workspaceId: z.string().min(1),
});

/** POST /api/workspaces/session-events — record a login/logout. */
export const sessionEventSchema = z.object({
  event: z.enum(["login", "logout"]),
});

/**
 * POST /api/workspaces/[id]/members — change a member's role. Only
 * "admin"/"member": ownership moves only via the transfer route, so
 * "owner" is rejected here (the route keeps its own check as well).
 */
export const workspaceMemberRoleSchema = z.object({
  userId: z.string().min(1),
  role: z.enum(["admin", "member"]),
});

/** DELETE /api/workspaces/[id]/members — remove a member. */
export const workspaceMemberRemoveSchema = z.object({
  userId: z.string().min(1),
});

/**
 * POST /api/workspaces/invites — invite by email. The email is
 * trimmed + lowercased in the ROUTE (the shim has no `.trim()`);
 * the schema only checks the format. No `.default()`: the route
 * applies `?? "member"` for a missing role.
 */
export const workspaceInviteSchema = z.object({
  workspaceId: z.string().min(1),
  email: emailSchema,
  role: z.enum(["admin", "member"]).optional(),
});

/** POST /api/workspaces/invites/accept (JSON branch) — `{token}`. */
export const inviteAcceptSchema = z.object({
  token: z.string().min(1),
});

/**
 * POST /api/workspaces/[id]/transfer — `{newOwnerId, confirm: true}`.
 * The shim has no `.literal()`; the boolean refine is the
 * equivalent check.
 */
export const workspaceTransferSchema = z.object({
  newOwnerId: z.string().min(1),
  confirm: z.boolean().refine((v) => v === true, "must be true"),
});

/** POST /api/notifications/read — `{id?} | {all: true}`. */
export const notificationReadSchema = z.object({
  id: z.string().min(1).optional(),
  all: z.boolean().optional(),
});

/**
 * POST /api/email/suppressions — add a manual suppression. The
 * email is trimmed + lowercased in the ROUTE (the shim has no
 * `.trim()`); the schema only checks the format. An unknown reason
 * is now 400 instead of silently becoming "manual block".
 */
export const suppressionAddSchema = z.object({
  email: emailSchema,
  reason: z
    .enum([
      "unsubscribed (manual)",
      "bounced (manual)",
      "spam complaint (manual)",
      "manual block",
    ])
    .optional(),
});

/** POST /api/referrals/record — `{ref?}`. Body may be empty. */
export const referralRecordSchema = z.object({
  ref: z.string().max(200).optional(),
});

/** POST /api/oauth/disconnect — `{connectionId}`. */
export const oauthDisconnectSchema = z.object({
  connectionId: z.string().min(1),
});

/** POST /api/muse/grants — `{client_id?}` (falls back to the query
 * param). Body may be empty. */
export const museGrantsSchema = z.object({
  client_id: z.string().min(1).optional(),
});

/** POST /api/email-auth/check — `{domain?}`. Body may be empty. */
export const emailAuthCheckSchema = z.object({
  domain: z.string().max(253).optional(),
});

/**
 * POST /api/inbox/demo-inbound — demo-only inbound seed `{from,
 * subject?, text?}`. `from` is a display address ("Name
 * <a@b.c>"), so it is a plain string here — parseAddress in the
 * route is the authority on whether it parses as an email.
 */
export const demoInboundSchema = z.object({
  from: z.string().min(1).max(500),
  subject: z.string().max(1000).optional(),
  text: z.string().max(100_000).optional(),
});

/** Workspace safety-settings save. */
export const safetySettingsSchema = z
  .object({
    daily_connection_cap: intNumber(1, 100).optional(),
    working_hours_start: hhmmString().optional(),
    working_hours_end: hhmmString().optional(),
    working_days: zodArray(intNumber(1, 7), { min: 1, max: 7 }).optional(),
    ramp_up_enabled: z.boolean().optional(),
  })
  .refine((v) => Object.values(v).some((val) => val !== undefined), {
    message: "at least one setting must be provided",
  });

/** Connected-account create (REST + data layer). */
export const accountInputSchema = z.object({
  channel: z.enum(["linkedin", "email"]),
  provider: z.string().max(120).optional(),
  display_name: z.string().max(200).optional(),
  handle_or_email: z.string().max(254).optional(),
  status: z.enum(["connected", "disconnected", "error"]).optional(),
});
