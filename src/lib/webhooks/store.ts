/**
 * Supabase implementation of WebhookDeliveryStore (service role) +
 * workspace webhook-config access against the `integrations` table.
 *
 * Writes are service-role only (migration 004 gives webhook_deliveries
 * no client write policies); config reads/writes additionally require
 * the caller to be a workspace owner/admin — enforced in the route via
 * workspace_members, on top of migration 002's table-level restriction.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import {
  decryptToken,
  encryptToken,
  TokenVaultError,
} from "@/lib/oauth/crypto";
import { parseWebhookConfig, type WebhookConfig } from "./config";
import type { WebhookDelivery, WebhookDeliveryStore } from "./dispatch";
import type { WebhookEnvelope } from "./events";

/**
 * Webhook-secret encryption (SEC-06).
 *
 * Per-subscription HMAC secrets are credentials: they were stored as
 * raw TEXT (legacy `integrations.config` JSONB here, and the
 * `zapier_webhook_subscriptions.secret` column via
 * src/lib/integrations/rest/outbox.ts), so a database/backup leak
 * exposed every secret. Secrets are now stored ONLY as AES-256-GCM
 * ciphertext in the existing `v1.<iv>.<tag>.<ciphertext>` format
 * (encryptToken/decryptToken, keyed by TOKEN_ENCRYPTION_KEY — the
 * same vault as the OAuth tokens) and decrypted only at delivery
 * time, in memory.
 *
 * Migration: rows written before this change hold plaintext. Reads
 * stay compatible — a stored value WITHOUT the `v1.` prefix is
 * treated as a legacy plaintext secret and returned as-is, so
 * existing deliveries keep signing. The row is re-encrypted on its
 * next save (see saveWorkspaceWebhookConfig / the platform store's
 * createSubscription). There is no SQL-side migration: the key lives
 * in the server environment, never in the database, so SQL cannot
 * encrypt. Fail closed on write: when TOKEN_ENCRYPTION_KEY is unset
 * or malformed, saving a secret throws TokenVaultError instead of
 * falling back to plaintext — the route surfaces that as a 503 with
 * the operator-actionable message.
 */
export function encryptStoredWebhookSecret(plaintext: string): string {
  if (!plaintext) return "";
  // Defensive: never double-encrypt a value that is already
  // ciphertext (re-save paths pass the stored value through).
  if (plaintext.startsWith("v1.")) return plaintext;
  return encryptToken(plaintext);
}

/** Decrypts a stored secret; legacy plaintext rows pass through. */
export function decryptStoredWebhookSecret(stored: string): string {
  if (!stored) return "";
  if (!stored.startsWith("v1.")) return stored;
  try {
    return decryptToken(stored);
  } catch (err) {
    if (err instanceof TokenVaultError) {
      throw new TokenVaultError(
        `Stored webhook secret could not be decrypted (wrong TOKEN_ENCRYPTION_KEY or corrupted data). ${err.message}`
      );
    }
    throw err;
  }
}

function rowToDelivery(row: Record<string, unknown>): WebhookDelivery {
  return {
    id: String(row.id),
    workspace_id: String(row.workspace_id),
    event_type: String(row.event_type),
    payload: row.payload as WebhookEnvelope,
    target_url: String(row.target_url),
    status: row.status as WebhookDelivery["status"],
    attempts: Number(row.attempts ?? 0),
    max_attempts: Number(row.max_attempts ?? 3),
    last_error: (row.last_error as string | null) ?? null,
    next_retry_at: (row.next_retry_at as string | null) ?? null,
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };
}

export function createSupabaseWebhookStore(
  admin: SupabaseClient
): WebhookDeliveryStore {
  return {
    async createDelivery(row) {
      const { data, error } = await admin
        .from("webhook_deliveries")
        .insert({
          workspace_id: row.workspace_id,
          event_type: row.event_type,
          payload: row.payload as unknown as Record<string, unknown>,
          target_url: row.target_url,
          status: row.status,
          attempts: row.attempts,
          max_attempts: row.max_attempts,
          last_error: row.last_error,
          next_retry_at: row.next_retry_at,
        })
        .select("*")
        .single();
      if (error || !data) {
        throw new Error(`Failed to record webhook delivery: ${error?.message ?? "no row"}`);
      }
      return rowToDelivery(data as Record<string, unknown>);
    },
    async updateDelivery(id, patch) {
      const { error } = await admin
        .from("webhook_deliveries")
        .update({ ...patch, updated_at: new Date().toISOString() })
        .eq("id", id);
      if (error) {
        throw new Error(`Failed to update webhook delivery: ${error.message}`);
      }
    },
    async getDelivery(id) {
      const { data } = await admin
        .from("webhook_deliveries")
        .select("*")
        .eq("id", id)
        .maybeSingle();
      return data ? rowToDelivery(data as Record<string, unknown>) : null;
    },
    async listDeliveries(workspaceId, limit = 20) {
      const { data } = await admin
        .from("webhook_deliveries")
        .select("*")
        .eq("workspace_id", workspaceId)
        .order("created_at", { ascending: false })
        .limit(limit);
      return (data ?? []).map((r) => rowToDelivery(r as Record<string, unknown>));
    },
    async listDueRetries(nowIso, limit = 25) {
      const { data } = await admin
        .from("webhook_deliveries")
        .select("*")
        .eq("status", "failed")
        .not("next_retry_at", "is", null)
        .lte("next_retry_at", nowIso)
        .order("next_retry_at", { ascending: true })
        .limit(limit);
      return (data ?? [])
        .map((r) => rowToDelivery(r as Record<string, unknown>))
        .filter((d) => d.attempts < d.max_attempts);
    },
  };
}

export async function getWorkspaceWebhookConfig(
  admin: SupabaseClient,
  workspaceId: string
): Promise<WebhookConfig | null> {
  const { data } = await admin
    .from("integrations")
    .select("config")
    .eq("workspace_id", workspaceId)
    .eq("provider", "webhooks")
    .maybeSingle();
  const parsed = parseWebhookConfig(data?.config ?? null);
  if (!parsed) return null;
  // SEC-06: the stored secret is ciphertext (or legacy plaintext
  // until the row is re-saved); callers always get the usable value.
  return { ...parsed, secret: decryptStoredWebhookSecret(parsed.secret) };
}

export async function saveWorkspaceWebhookConfig(
  admin: SupabaseClient,
  workspaceId: string,
  config: WebhookConfig
): Promise<void> {
  // SEC-06: encrypt before storage. Throws TokenVaultError when the
  // vault key is unset/malformed — the caller surfaces that as a
  // configuration error; a plaintext fallback is never written.
  const stored: WebhookConfig = {
    ...config,
    secret: encryptStoredWebhookSecret(config.secret),
  };
  const { error } = await admin.from("integrations").upsert(
    {
      workspace_id: workspaceId,
      provider: "webhooks",
      status: config.enabled ? "connected" : "disconnected",
      config: stored as unknown as Record<string, unknown>,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "workspace_id,provider" }
  );
  if (error) {
    throw new Error(`Failed to save webhook config: ${error.message}`);
  }
}
