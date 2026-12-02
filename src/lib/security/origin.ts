/**
 * Origin / Referer check for state-changing cookie-authenticated
 * routes (SEC-09 — the CSRF half; session cookies are SameSite=Lax,
 * which mitigates but does not stop cross-site POSTs from all
 * contexts, e.g. same-site subdomains or top-level GET-based
 * navigations that end in a state change).
 *
 * Rule: a request that carries an Origin (or, failing that, a
 * Referer) header must carry one whose origin matches this
 * deployment's own origin. A request with NEITHER header is allowed
 * through: non-browser clients (curl, Vercel Cron, server-to-server)
 * send neither, and same-origin form posts from older browsers may
 * omit Origin — rejecting them would break legitimate flows. A
 * present-but-foreign Origin is refused with 403.
 *
 * The request's own origin comes from `req.url` (the URL the route
 * received, which Next.js builds from the public Host header), with
 * NEXT_PUBLIC_APP_URL as an additional accepted origin for proxied
 * deployments whose Host header is rewritten. An explicit
 * `allowList` covers extra trusted origins (preview deployments).
 *
 * Apply this in the shared session-route helpers (the verify route
 * uses it directly; resolveCenterContext / resolveAdminGate are the
 * rollout points for the other session routes — see the report).
 * Token-authenticated routes (REST v1, cron, OAuth) do not need it:
 * Bearer/API-key auth is not ambient, so a cross-site page cannot
 * borrow it.
 */

export interface OriginCheckOptions {
  /** Extra trusted origins (exact `scheme://host[:port]`), e.g. preview deployments. */
  allowList?: string[];
  /** Override for the deployment's own origin (tests). Defaults to req.url + NEXT_PUBLIC_APP_URL. */
  ownOrigins?: string[];
}

function originOf(value: string | null): string | null {
  if (!value) return null;
  try {
    return new URL(value).origin;
  } catch {
    return null;
  }
}

/** The origins a same-origin request may carry. */
export function ownOrigins(req: Request, opts: OriginCheckOptions = {}): string[] {
  const origins = new Set<string>(opts.ownOrigins ?? []);
  const self = originOf(req.url);
  if (self) origins.add(self);
  const appUrl = originOf(process.env.NEXT_PUBLIC_APP_URL ?? null);
  if (appUrl) origins.add(appUrl);
  for (const extra of opts.allowList ?? []) {
    const parsed = originOf(extra);
    if (parsed) origins.add(parsed);
  }
  return Array.from(origins);
}

/**
 * True when the request is same-origin (or carries no Origin /
 * Referer at all — see the module header). False only when a
 * present Origin/Referer header names a foreign origin.
 */
export function isSameOriginRequest(
  req: Request,
  opts: OriginCheckOptions = {}
): boolean {
  const originHeader = req.headers.get("origin");
  const refererHeader = req.headers.get("referer");
  const presented = originHeader ?? refererHeader;
  if (!presented) return true; // Non-browser client — nothing to check.
  // A literal "null" Origin (sandboxed iframe / opaque redirect) is
  // never same-origin.
  if (presented.trim() === "null") return false;
  const presentedOrigin = originOf(presented);
  if (!presentedOrigin) return false; // Present but unparseable — fail closed.
  return ownOrigins(req, opts).includes(presentedOrigin);
}
