/**
 * Shared validation module (SEC-07).
 *
 * Pins: resource schemas reject wrong types / missing required
 * fields / bad enums; the legacy webhook config accepts only the
 * six legacy events (the two platform-only events are rejected);
 * readValidatedJsonBody caps oversized bodies (413), rejects bad
 * JSON and non-object bodies (400), and returns per-field messages.
 *
 * !!! The "zod" import below is the repo's COMPAT SHIM, not real
 * zod: tsconfig maps "zod" to src/lib/compat/zod.ts, which is what
 * the Next.js app runs, and vitest.config.ts carries the same alias,
 * so tests exercise the code exactly as production runs it.
 */
import { describe, it, expect } from "vitest";

import {
  leadInputSchema,
  leadPatchSchema,
  campaignInputSchema,
  checkoutSchema,
  workspacePlanSchema,
  webhookConfigSchema,
  workspaceTransferSchema,
  inboxReplySchema,
  sessionEventSchema,
} from "../schemas";
import { validateBody, readValidatedJsonBody } from "../helpers";

function req(body: unknown, rawBody?: string): Request {
  return new Request("http://localhost/api/test", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: rawBody ?? JSON.stringify(body),
  });
}

describe("validateBody — resource schemas", () => {
  it("leadInputSchema: every field optional by design; a bad email is rejected", () => {
    expect(
      validateBody(leadInputSchema, { email: "ada@example.com", first_name: "Ada" }).ok
    ).toBe(true);
    // No fields at all is valid — the data layer supplies defaults.
    expect(validateBody(leadInputSchema, {}).ok).toBe(true);
    const bad = validateBody(leadInputSchema, { email: "not-an-email" });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.issues.join(" ")).toMatch(/email/);
  });

  it("leadPatchSchema: rejects an empty patch (nothing to update)", () => {
    expect(validateBody(leadPatchSchema, {}).ok).toBe(false);
    // A null field counts as absent under the shim (.optional()
    // maps null to undefined), so it is still an empty patch.
    expect(validateBody(leadPatchSchema, { first_name: null }).ok).toBe(false);
    expect(validateBody(leadPatchSchema, { first_name: "Ada" }).ok).toBe(true);
  });

  it("campaignInputSchema: name and at least one step are required", () => {
    const step = { step_type: "email", content: "hi" };
    expect(validateBody(campaignInputSchema, { name: "Q1", steps: [step] }).ok).toBe(true);
    expect(validateBody(campaignInputSchema, {}).ok).toBe(false);
    expect(validateBody(campaignInputSchema, { name: "Q1" }).ok).toBe(false);
    expect(validateBody(campaignInputSchema, { name: "Q1", steps: [] }).ok).toBe(false);
  });

  it("checkoutSchema: rejects an unknown plan", () => {
    expect(validateBody(checkoutSchema, { plan: "starter" }).ok).toBe(true);
    expect(validateBody(checkoutSchema, { plan: "enterprise" }).ok).toBe(false);
  });

  it("workspacePlanSchema: a negative amount is rejected (no silent full-refund)", () => {
    expect(
      validateBody(workspacePlanSchema, { action: "refund", amount: 10 }).ok
    ).toBe(true);
    expect(
      validateBody(workspacePlanSchema, { action: "refund", amount: -5 }).ok
    ).toBe(false);
    expect(
      validateBody(workspacePlanSchema, { action: "refund", amount: 0 }).ok
    ).toBe(false);
  });

  it("webhookConfigSchema: legacy six events only — platform-only events are rejected", () => {
    expect(
      validateBody(webhookConfigSchema, {
        url: "https://example.com/hook",
        events: ["lead.created", "campaign.status_changed"],
      }).ok
    ).toBe(true);
    // conversation.reply_created / subscription.changed belong to the
    // platform system; the legacy dispatcher never emits them.
    const bad = validateBody(webhookConfigSchema, {
      url: "https://example.com/hook",
      events: ["conversation.reply_created"],
    });
    expect(bad.ok).toBe(false);
  });

  it("workspaceTransferSchema: confirm must be literally true", () => {
    expect(
      validateBody(workspaceTransferSchema, { newOwnerId: "11111111-1111-4111-8111-111111111111", confirm: true })
        .ok
    ).toBe(true);
    expect(
      validateBody(workspaceTransferSchema, { newOwnerId: "11111111-1111-4111-8111-111111111111", confirm: false })
        .ok
    ).toBe(false);
  });

  it("inboxReplySchema: empty text is refused unless a voice note rides along", () => {
    expect(
      validateBody(inboxReplySchema, { content: "", idempotencyKey: "k-1" }).ok
    ).toBe(false);
    expect(
      validateBody(inboxReplySchema, { content: "hi", idempotencyKey: "k-1" }).ok
    ).toBe(true);
    expect(
      validateBody(inboxReplySchema, {
        content: "",
        idempotencyKey: "k-1",
        voiceNote: { url: "https://example.com/a.mp3", durationSeconds: 12 },
      }).ok
    ).toBe(true);
  });

  it("sessionEventSchema: only login/logout are accepted (no silent coercion)", () => {
    expect(validateBody(sessionEventSchema, { event: "login" }).ok).toBe(true);
    expect(validateBody(sessionEventSchema, { event: "session_revoked" }).ok).toBe(false);
    expect(validateBody(sessionEventSchema, { event: "password_reset" }).ok).toBe(false);
  });

  it("unknown keys are stripped, never passed through", () => {
    const parsed = validateBody(leadInputSchema, {
      email: "ada@example.com",
      admin: true,
    });
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.data.email).toBe("ada@example.com");
      expect((parsed.data as Record<string, unknown>).admin).toBeUndefined();
    }
  });
});

describe("readValidatedJsonBody — transport gates", () => {
  it("valid body → data", async () => {
    const parsed = await readValidatedJsonBody(req({ email: "ada@example.com" }), leadInputSchema);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.data.email).toBe("ada@example.com");
  });

  it("malformed JSON → 400", async () => {
    const parsed = await readValidatedJsonBody(
      req(null, "{not json"),
      leadInputSchema
    );
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.response.status).toBe(400);
  });

  it("non-object JSON (array) → 400", async () => {
    const parsed = await readValidatedJsonBody(req(null, "[1,2]"), leadInputSchema);
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.response.status).toBe(400);
  });

  it("body over the byte cap → 413", async () => {
    const parsed = await readValidatedJsonBody(
      req({ email: "ada@example.com", pad: "x".repeat(300 * 1024) }),
      leadInputSchema,
      { maxBytes: 1024 }
    );
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.response.status).toBe(413);
  });

  it("validation failure → 400 with per-field messages in the body", async () => {
    const parsed = await readValidatedJsonBody(req({ email: "bad" }), leadInputSchema);
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) {
      expect(parsed.response.status).toBe(400);
      const json = (await parsed.response.json()) as { error: string };
      expect(json.error).toMatch(/email/);
    }
  });
});
