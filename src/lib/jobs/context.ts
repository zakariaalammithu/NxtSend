/**
 * Supabase-backed JobsContext (service role).
 *
 * Usage counts are real row counts (head-only selects). The
 * emailsPerMonth metric counts outbound email-channel messages in the
 * current period — messages recorded by the email adapter carry
 * provider IDs; simulated/demo rows are excluded via is_demo = false.
 * Webhook retries reuse the signed dispatch path (never a raw fetch).
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import type { JobsContext } from "./types";
import {
  createSupabaseWebhookStore,
  getWorkspaceWebhookConfig,
} from "@/lib/webhooks/store";
import { runDeliveryAttempt } from "@/lib/webhooks/dispatch";
import {
  attemptPlatformDelivery,
  createPlatformStore,
} from "@/lib/integrations/rest/outbox";
import { resolveWorkspaceEntitlement } from "@/lib/billing/entitlement";
import { assertLinkedInLaunchAllowed } from "@/lib/data/campaigns";
import type { StepType } from "@/types";
import { SupabaseExecutorStore } from "@/lib/executor/supabase-store";
import { createCampaignRoutingAdapter } from "@/lib/email";
import { downloadVoiceNoteAsAttachment } from "@/lib/voice/storage";

export function createSupabaseJobsContext(admin: SupabaseClient): JobsContext {
  const webhookStore = createSupabaseWebhookStore(admin);
  return {
    async listWorkspaces() {
      const { data, error } = await admin.from("workspaces").select("id");
      if (error) throw new Error(`Failed to list workspaces: ${error.message}`);
      return (data ?? []).map((r) => String((r as { id: string }).id));
    },
    async getWorkspacePlan(workspaceId) {
      // Status-aware entitlement (P9 B1): the shared resolver reads
      // plan + status + current_period_end, so a cancelled/lapsed
      // subscription enforces Free quotas here too — not just the
      // plan that was stored when the subscription was last active.
      const entitlement = await resolveWorkspaceEntitlement(admin, workspaceId);
      return entitlement.plan;
    },
    async countWorkspaceMetric(workspaceId, metric, periodStartIso) {
      if (metric === "leads") {
        const { count } = await admin
          .from("leads")
          .select("id", { count: "exact", head: true })
          .eq("workspace_id", workspaceId);
        return count ?? 0;
      }
      if (metric === "campaigns") {
        const { count } = await admin
          .from("campaigns")
          .select("id", { count: "exact", head: true })
          .eq("workspace_id", workspaceId)
          .neq("status", "archived");
        return count ?? 0;
      }
      const { count } = await admin
        .from("messages")
        .select("id", { count: "exact", head: true })
        .eq("workspace_id", workspaceId)
        .eq("channel", "email")
        .eq("direction", "outbound")
        .eq("is_demo", false)
        .gte("sent_at", periodStartIso);
      return count ?? 0;
    },
    async upsertUsageRecord(workspaceId, metric, periodStart, quantity) {
      const { error } = await admin.from("usage_records").upsert(
        {
          workspace_id: workspaceId,
          metric,
          period_start: periodStart,
          quantity,
          updated_at: new Date().toISOString(),
        },
        { onConflict: "workspace_id,metric,period_start" }
      );
      if (error) throw new Error(`Failed to upsert usage record: ${error.message}`);
    },
    async listDueWebhookRetries(nowIso) {
      const due = await webhookStore.listDueRetries(nowIso);
      return due.map((d) => ({
        id: d.id,
        workspace_id: d.workspace_id,
        status: d.status,
        attempts: d.attempts,
        max_attempts: d.max_attempts,
      }));
    },
    async retryWebhookDelivery(deliveryId) {
      const delivery = await webhookStore.getDelivery(deliveryId);
      if (!delivery) return { status: "missing" };
      const config = await getWorkspaceWebhookConfig(admin, delivery.workspace_id);
      if (!config || !config.enabled) return { status: "no_config" };
      // Re-point the attempt at the CURRENT subscription URL.
      const updated = await runDeliveryAttempt(
        { store: webhookStore },
        config,
        { ...delivery, target_url: config.url }
      );
      return { status: updated.status };
    },
    // ── Zapier REST Hook outbox (migration 025) ──────────────────
    // Platform-parameterised methods first (migration 029); the
    // Zapier-specific methods below delegate to them so both
    // spellings stay available.
    async listDuePlatformRetries(platform, nowIso) {
      const store = createPlatformStore(admin, platform);
      const due = await store.listDueDeliveries(nowIso);
      return due.map((d) => ({
        id: d.id,
        workspace_id: d.workspace_id,
        status: d.status,
        attempts: d.attempts,
        max_attempts: d.max_attempts,
      }));
    },
    async retryPlatformDelivery(platform, deliveryId) {
      const store = createPlatformStore(admin, platform);
      const delivery = await store.getDelivery(deliveryId);
      if (!delivery) return { status: "missing" };
      const result = await attemptPlatformDelivery({ store }, delivery);
      return { status: result.status };
    },
    async cleanupStalePlatformSubscriptions(platform, olderThanIso) {
      const store = createPlatformStore(admin, platform);
      const stale = await store.listStaleInactive(olderThanIso);
      for (const sub of stale) {
        await store.deleteSubscription(sub.id);
      }
      return stale.length;
    },
    async listDueZapierRetries(nowIso) {
      // Legacy spelling — delegates to the platform method so
      // Zapier retries stay platform-filtered (migration 029).
      const store = createPlatformStore(admin, "zapier");
      const due = await store.listDueDeliveries(nowIso);
      return due.map((d) => ({
        id: d.id,
        workspace_id: d.workspace_id,
        status: d.status,
        attempts: d.attempts,
        max_attempts: d.max_attempts,
      }));
    },
    async retryZapierDelivery(deliveryId) {
      const store = createPlatformStore(admin, "zapier");
      const delivery = await store.getDelivery(deliveryId);
      if (!delivery) return { status: "missing" };
      const result = await attemptPlatformDelivery({ store }, delivery);
      return { status: result.status };
    },
    async cleanupStaleZapierSubscriptions(olderThanIso) {
      const store = createPlatformStore(admin, "zapier");
      const stale = await store.listStaleInactive(olderThanIso);
      for (const sub of stale) {
        await store.deleteSubscription(sub.id);
      }
      return stale.length;
    },
    getSequenceExecutor() {
      // Live worker: the executor runs against the same service-role
      // client, sending through the mailbox-routing adapter
      // (P5 Stage G): a campaign whose selected email account
      // (campaigns.email_account_id) is an OAuth-connected Gmail /
      // Outlook mailbox sends through that mailbox (From = the
      // mailbox address); every other campaign sends through Resend.
      // A selected mailbox whose grant is missing/inactive REFUSES
      // (never a silent Resend fallback — the From identity would
      // change). All adapters fail closed on suppression.
      // skipMessageRecord: the executor records the message itself
      // (via the store's insertMessage, with the campaign link) — an
      // adapter recording its own row would double-record every send.
      return {
        store: new SupabaseExecutorStore(admin),
        adapter: createCampaignRoutingAdapter(admin),
        // Step voice notes stored in the private bucket resolve to
        // real attachments at send time (P6 Stage C).
        resolveVoiceAttachment: (path: string) =>
          downloadVoiceNoteAsAttachment(admin, path),
      };
    },
    async activateDueScheduledCampaigns(nowIso: string) {
      // WF-17: flip every "scheduled" campaign whose start time has
      // arrived to "active" and activate its pending enrollments.
      // Per-campaign errors never abort the run: a campaign that
      // cannot launch (LNK-03 — LinkedIn steps with no provider
      // connected) stays "scheduled" and is reported as held, so a
      // later run retries it once a provider is connected.
      const { data, error } = await admin
        .from("campaigns")
        .select("id, workspace_id, name")
        .eq("status", "scheduled")
        .lte("scheduled_start_at", nowIso);
      if (error) {
        throw new Error(
          `Failed to list due scheduled campaigns: ${error.message}`
        );
      }
      const activated: string[] = [];
      const held: Array<{ id: string; reason: string }> = [];
      for (const row of data ?? []) {
        const id = String((row as { id: string }).id);
        const workspaceId = String((row as { workspace_id: string }).workspace_id);
        const name = String((row as { name: string }).name);
        try {
          const { data: steps, error: stepsError } = await admin
            .from("campaign_steps")
            .select("step_type")
            .eq("campaign_id", id);
          if (stepsError) {
            throw new Error(`Failed to load steps: ${stepsError.message}`);
          }
          // LNK-03: same guard as a manual launch — a LinkedIn-step
          // campaign with no provider connected must not activate
          // into a campaign that could send nothing. The step_type
          // values come from the DB as strings; the guard only reads
          // membership in LINKEDIN_STEP_TYPES, so the cast is safe.
          assertLinkedInLaunchAllowed(
            (steps ?? []) as Array<{ step_type: StepType }>
          );
          const { error: updateError } = await admin
            .from("campaigns")
            .update({ status: "active", updated_at: new Date().toISOString() })
            .eq("id", id)
            .eq("status", "scheduled");
          if (updateError) {
            throw new Error(`Failed to activate: ${updateError.message}`);
          }
          await admin
            .from("enrollments")
            .update({ status: "active" })
            .eq("campaign_id", id)
            .eq("status", "pending");
          await admin.from("campaign_activity").insert({
            workspace_id: workspaceId,
            campaign_id: id,
            actor_id: null,
            action: "campaign_resumed",
            details: `Campaign "${name}" activated at its scheduled start time.`,
            simulated: false,
          });
          activated.push(id);
        } catch (err) {
          held.push({
            id,
            reason: err instanceof Error ? err.message : String(err),
          });
        }
      }
      return { activated, held };
    },
  };
}
