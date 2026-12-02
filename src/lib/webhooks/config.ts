/**
 * Webhook subscription configuration.
 *
 * Stored in the `integrations` table as provider = "webhooks" — the
 * config JSONB there is restricted to workspace owners/admins by
 * migration 002 (F8), which is exactly the audience allowed to manage
 * outbound webhooks. In Demo Mode the same shape is held in a
 * server-memory store and every delivery is labelled simulated.
 */

import { isConfiguredValue, type ProviderState } from "@/lib/env";
import { getDataMode, type DataMode } from "@/lib/data/mode";
import { validateGenericWebhookTargetUrl } from "@/lib/integrations/rest/outbox";
import { WEBHOOK_EVENT_TYPES, type WebhookEventType } from "./events";

export interface WebhookConfig {
  url: string;
  /** Shared HMAC secret — server-side only, never sent to the client. */
  secret: string;
  events: WebhookEventType[];
  enabled: boolean;
}

export function parseWebhookConfig(raw: unknown): WebhookConfig | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const url = typeof r.url === "string" ? r.url : "";
  const secret = typeof r.secret === "string" ? r.secret : "";
  if (!url) return null;
  const events = Array.isArray(r.events)
    ? r.events.filter(
        (e): e is WebhookEventType =>
          typeof e === "string" &&
          (WEBHOOK_EVENT_TYPES as readonly string[]).includes(e)
      )
    : [...WEBHOOK_EVENT_TYPES];
  return {
    url,
    secret,
    events: events.length > 0 ? events : [...WEBHOOK_EVENT_TYPES],
    enabled: r.enabled !== false,
  };
}

/** Public (browser-safe) view: the secret value is never included. */
export function publicWebhookConfig(config: WebhookConfig | null): {
  url: string | null;
  events: WebhookEventType[];
  enabled: boolean;
  hasSecret: boolean;
} {
  if (!config) {
    return { url: null, events: [], enabled: false, hasSecret: false };
  }
  return {
    url: config.url,
    events: config.events,
    enabled: config.enabled,
    hasSecret: isConfiguredValue(config.secret),
  };
}

export function getWebhookState(
  config: WebhookConfig | null,
  mode: DataMode = getDataMode()
): ProviderState {
  if (mode === "demo") return "demo";
  if (!config) return "not_connected";
  if (!isConfiguredValue(config.secret)) return "configuration_required";
  return "connected";
}

/**
 * URL policy (SEC-05): the legacy webhook validator is unified with
 * the platform validator family — a generic outbound webhook target
 * follows the generic rule (any public https host; http loopback only
 * on a local deployment). The old legacy rule allowed ANY https host,
 * including literal private IPs (169.254.169.254, 192.168.x.x), and
 * http://localhost unconditionally — even in production. That hole is
 * closed here: localhost http is allowed only when the deployment
 * is local (NODE_ENV !== "production"), and private IPs are refused
 * everywhere. The generic rule deliberately keeps the legacy
 * acceptance of Zapier catch hooks and of query strings / fragments
 * (stored targets keep delivering); SSRF protection comes from the
 * public-host check plus the delivery-time DNS check.
 *
 * This is the single validator for the legacy webhook config
 * (src/app/api/webhooks/config/route.ts) AND for the legacy
 * delivery path's per-hop re-validation (dispatch.ts).
 */
export function validateWebhookUrl(raw: string): { ok: true; url: string } | { ok: false; error: string } {
  return validateGenericWebhookTargetUrl(raw);
}
