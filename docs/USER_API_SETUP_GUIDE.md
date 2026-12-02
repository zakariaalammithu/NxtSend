# NxtSend — Owner API Setup Guide

**Who this is for:** the owner (the person with access to the Supabase, Vercel,
Stripe, Resend and vendor dashboards). Every credential NxtSend needs, where it
comes from, where it goes, and how to prove it works.

**Status of this guide:** written from the repo at HEAD `3a39839` (plus the
uncommitted repair working tree). Every env var name, URL path, scope and
dashboard location below comes from `.env.example`, `SETUP.md`,
`docs/integrations/`, `docs/muse-integration/`, `docs/chatgpt-integration/`,
`docs/claude-integration/`, `docs/zapier-integration/`, `docs/n8n-integration/`,
or `src/lib/integrations-center/registry.ts`. Where the repo does **not** say
something, this guide says so explicitly instead of guessing:

> **"Not documented in the repo — confirm in the vendor console."**

**What has NOT been done from here (read first):**

- **No live grant flow, platform submission, or live Supabase/Stripe
  verification has been done from this environment.** Nothing in this guide
  claims a connection is verified. Every "How to test" step is something
  **you** run after adding the credential.
- No submission has been made to Meta (Muse), OpenAI (ChatGPT), Anthropic
  (Claude), Zapier, npm/n8n, Make, Pabbly, Albato or Activepieces. All of
  those surfaces are implemented and testable in the vendor's developer
  tooling, but none is listed/approved anywhere.
- No provider adapter has been authenticated against its real API from here.
  "Implemented" in this guide means "the code exists and is wired up" —
  not "proven against a live account".

**How NxtSend reports status (exact vocabulary, from `SETUP.md` §14):**
`Connected and Verified` · `Connected but Not Verified` · `Configuration
Required` · `Not Connected` · `Demo Mode` · `Error` · `Unsupported / No
Documented API`. A status claims "Verified" only from an actual successful
verification call — key presence alone maps to "Connected but Not Verified",
and a stored verification stops applying the moment its configuration is
removed.

**Two different ways credentials are stored — do not mix them up:**

| Pattern | Where the credential lives | Which integrations |
| --- | --- | --- |
| **Env vars (Vercel)** | Vercel → Project → Settings → Environment Variables, then redeploy. Local dev: `.env.local` (never commit it). | Supabase, Resend, Stripe, Gmail/Outlook OAuth clients, AI drafting keys, `TOKEN_ENCRYPTION_KEY`, `INTEGRATION_HUB_ENCRYPTION_KEY`, `CRON_SECRET`, the `*_ENABLED` / `*_PUBLIC_URL` / `*_API_BASE_URL` toggles, and the server-side **env fallbacks** for the adapter providers. |
| **Stored per-workspace connection** | Encrypted in Supabase (`integration_connections`, migration 030), entered in-app at **Dashboard → Integrations → <provider>** (the Integration Center detail page). Tried **first**; the env var is only a fallback. | All CRM, email-outreach, enrichment, verification, communication and productivity adapters. |

**Order of work (do it in this order):**

1. Part 0 — Supabase project + migrations + auth + super-admin bootstrap.
   Nothing else is real until this is done; without Supabase the app runs in
   Demo Mode and every provider route refuses with 503.
2. Set the three encryption/worker secrets (`TOKEN_ENCRYPTION_KEY`,
   `INTEGRATION_HUB_ENCRYPTION_KEY`, `CRON_SECRET`) — they gate the OAuth
   server, the Hub vault and the cron worker.
3. Resend + Stripe (the two revenue-critical paths), then Gmail/Outlook if
   you send from real mailboxes.
4. AI drafting keys (optional), then the MCP/automation platforms
   (Muse/ChatGPT/Claude/Zapier/n8n/Make/Pabbly/Albato/Activepieces) — these
   need **no** vendor credential, only the OAuth server + a submission or
   developer-mode step.
5. The per-workspace adapters (CRM, outreach, enrichment, verification,
   comms, productivity) — add credentials only for the providers you
   actually use.

**Conventions used below:** `<your-domain>` means your deployed origin, e.g.
`https://nxtsend.com` (production) or `https://nxtsend-seven.vercel.app`
(the current deployment named in the repo). `NEXT_PUBLIC_APP_URL` must be
that origin. Where a vendor console URL is given, it is copied verbatim from
the repo; where the repo only names a dashboard path in words, no URL is
invented.

---

## Part 0 — Foundation (do first)

### 0.1 Supabase (database & auth) — required for everything

| Item | Detail |
| --- | --- |
| **Required credential** | Project URL, anon (public) key, service-role (secret) key |
| **Env vars** | `NEXT_PUBLIC_SUPABASE_URL` (public), `NEXT_PUBLIC_SUPABASE_ANON_KEY` (public), `SUPABASE_SERVICE_ROLE_KEY` (server-only — bypasses RLS; never put it in client code, a `NEXT_PUBLIC_` variable, or a commit) |
| **Where to obtain** | [app.supabase.com](https://app.supabase.com) → New project → wait for provisioning → **Settings → API**: Project URL, `anon public` key, `service_role secret` |
| **Where to add** | Vercel → Project → Settings → Environment Variables (Production), then redeploy. Local dev: `.env.local` |
| **Callback / redirect URLs** | In Supabase **Authentication → URL Configuration**: **Site URL** = production origin; **Redirect URLs** add `https://<your-domain>/reset-password` and `https://<your-domain>/auth/callback`, plus local `http://localhost:3000/reset-password` and `http://localhost:3000/auth/callback` |
| **Permissions / scopes** | None (project keys, not OAuth). RLS policies from the migrations enforce workspace isolation |
| **How to test** | Dashboard → Integrations → **Supabase** → **Test Connection** — calls `GET <project>/auth/v1/health` with the anon key. Or open the app: without these vars it shows Demo Mode |
| **Platform approval** | None |
| **Status** | Works in code; **BLOCKED on you** creating the project and applying the migrations below. Placeholders from `.env.example` are detected and treated as not configured |

### 0.2 Migrations — apply in Supabase SQL Editor, in order, one at a time

Apply the base migrations `001`–`021` first (see `SETUP.md` §2 for that table),
then the ones below. **Do not skip or reorder** — later migrations depend on
earlier helpers (`is_workspace_member`, `is_workspace_admin`).
**`032`–`035` and `037` do not exist — do not look for them.**

| # | File | What it creates (one line) |
| --- | --- | --- |
| 022 | `022_flow_ai_features.sql` | `prompt_snippets`, `scheduled_replies`, workspace safety settings (Flow-AI features) |
| 023 | `023_muse_oauth.sql` | `muse_oauth_clients`, `muse_oauth_codes`, `muse_oauth_tokens` — the OAuth 2.1 server behind Muse/ChatGPT/Claude/Zapier/n8n/Make/Pabbly/Albato/Activepieces (RLS enabled, zero policies, service-role only) |
| 024 | `024_chatgpt_oauth_resource.sql` | RFC 8707 `resource` column on the 023 tables (binds a token to one MCP resource, e.g. `/api/mcp/chatgpt` vs `/api/mcp`) |
| 025 | `025_zapier_webhooks.sql` | `zapier_webhook_subscriptions` + `zapier_webhook_deliveries` (REST Hook outbox, per-subscription HMAC secret) |
| 026 | `026_oauth_pkce_optional.sql` | `muse_oauth_codes.code_challenge` becomes nullable — confidential clients (Zapier) may obtain a code without PKCE; public clients still require PKCE S256 |
| 027 | `027_leads_updated_at.sql` | `leads.updated_at` + BEFORE UPDATE trigger (powers `lead.updated` + polling order) |
| 028 | `028_nxtsend_api_keys.sql` | `nxtsend_api_keys` — scoped n8n API keys (`nxt_live_` + 32 base64url chars, SHA-256 hash stored only, expirable/revocable) |
| 029 | `029_n8n_webhook_platform.sql` | `platform` discriminator on the shared 025 webhook tables (so n8n reuses the Zapier outbox) |
| 030 | `030_integration_engine.sql` | `integration_connections` (encrypted per-workspace provider credentials), `integration_sync_jobs`, usage ledger — the shared store for all adapter providers |
| 031 | `031_automation_platforms.sql` | Widens the 029 `platform` CHECK to admit `make`, `pabbly`, `albato`, `activepieces` |
| 036 | `036_notification_preferences.sql` | `integration_notification_preferences` |
| 038 | `038_provider_disabled_flags.sql` | Provider disable flags — a super-admin can disable a provider without touching env vars or redeploying (enforced on the six REST automation platforms; see §12) |
| 039 | `039_security_hardening_p0.sql` | **New in this repair.** Database half of the P0/P1 security hardening (SEC-01/02/03/08/13/14/17). Idempotent (DROP IF EXISTS + CREATE; re-running is a no-op). Written and review-verified only — **not applied to any live Supabase project from here**; apply in the SQL Editor after 038 and re-test |
| 040 | `040_workspace_team_admin.sql` | **New in this repair.** `workspace_invites` (token-hash + expiry; accept writes `workspace_members`), `login_events`, error logging — real team invites + login history (replaces hardcoded-fiction team members). Run after 038 |
| 041 | `041_campaign_steps_tx.sql` | **New in this repair.** `replace_steps_tx()` (atomic campaign-step replacement with version archive), batched tag ops, `workspaces.timezone` / `workspace_safety_settings.timezone`, `campaigns.scheduled_start_at` |
| 042 | `042_linkedin_blocked_status.sql` | **New in this repair.** Admits `'blocked'` in `campaign_step_executions.status` — LinkedIn steps whose provider is unavailable are held as BLOCKED instead of consumed as `skipped` |

**How to test:** after each migration, confirm no SQL error in the Editor and
that the named tables exist. The app surfaces missing-migration failures as
honest 503/`not_configured` states, never as fake data.

### 0.3 "Continue with Google" sign-in (Supabase Auth) — separate from Gmail

This is **not** the Gmail mailbox integration (§2.1). It uses a **separate**
Google OAuth client whose ID/secret live in the Supabase dashboard, never in
Vercel env or client code. Do not reuse the `GOOGLE_CLIENT_ID` /
`GOOGLE_CLIENT_SECRET` env vars here — that client has Gmail scopes and a
different callback (`/api/oauth/google/callback`).

| Item | Detail |
| --- | --- |
| **Required credential** | A second Google OAuth client (Web application) |
| **Env vars** | None |
| **Where to obtain** | Google Cloud Console → APIs & Services → OAuth consent screen: user type External, app name "NxtSend", identity scopes only (`openid`, `email`, `profile`); then Credentials → Create credentials → OAuth client ID → Web application, name e.g. "NxtSend Supabase Auth" |
| **Where to add** | Supabase dashboard → **Authentication → Providers → Google**: enable, paste client ID + secret. Leave "Skip nonce check" off |
| **Callback / redirect URL** | Exactly one, the Supabase callback — copy the exact value from Supabase → Authentication → Providers → Google: `https://<project-ref>.supabase.co/auth/v1/callback`. Do **not** put the app's `/auth/callback` here (Google talks to Supabase; Supabase redirects to the app afterwards) |
| **Permissions / scopes** | `openid`, `email`, `profile` only |
| **How to test** | Sign in with a brand-new Google account → you land on the dashboard with role `user` and one default workspace. Cancel at Google's consent → login page shows "Google sign-in was cancelled" and password login still works. Google sign-up can never grant admin |
| **Platform approval** | If the consent screen stays in **Testing**, only listed test users can sign in — **Publish** it for public sign-up (or add test users while testing) |
| **Status** | Works in code; **BLOCKED on you** creating the second client and enabling the provider. Note: whether a Google sign-in with the same email as an existing password account links to that account is Supabase project behaviour, not app code — exercise it once in a staging project first |

### 0.4 First super admin (one-time bootstrap)

| Item | Detail |
| --- | --- |
| **Required credential** | One-time secret you generate yourself |
| **Env var** | `ADMIN_BOOTSTRAP_SECRET` — generate with `openssl rand -base64 64` (or `openssl rand -hex 32`) |
| **Where to obtain** | Generated by you, not by any vendor |
| **Where to add** | Vercel env vars, then redeploy. Steps: (1) create Supabase project + apply migrations 001–021+ (§0.2) and auth URLs (§0.3); (2) sign up in the app with **mithusquare@gmail.com** (the owner's account — bootstrap only promotes an existing account, it cannot create one); (3) set the secret in Vercel and redeploy; (4) `curl -X POST https://<your-domain>/api/admin/bootstrap -H "Content-Type: application/json" -d '{"secret": "<ADMIN_BOOTSTRAP_SECRET>", "email": "mithusquare@gmail.com"}'` — expect `{"success": true, ...}`; (5) **remove `ADMIN_BOOTSTRAP_SECRET` from Vercel and redeploy** (the endpoint stays armed while the variable exists — removal is part of the procedure, not optional) |
| **How to test** | Sign in as mithusquare@gmail.com → `/admin` loads the admin console; Admin → Audit Logs shows an `ADMIN_BOOTSTRAP` entry. Failures: `403` = secret not set/still placeholder; `401` = wrong secret; `404` = no account with that email yet; `503` = Supabase not configured. Adding more admins later: same procedure per admin (fresh secret each time). Do not rely on the role-change dialog on Admin → Users — it is local-state only and does not persist |
| **Platform approval** | None |
| **Status** | Works in code; **BLOCKED on you** running the five steps above |

### 0.5 The three generated secrets (set these before anything OAuth/cron)

| Env var | Generate with | What breaks without it |
| --- | --- | --- |
| `TOKEN_ENCRYPTION_KEY` | `openssl rand -base64 32` (must decode to exactly 32 bytes; AES-256-GCM) | Mailbox OAuth connect refuses **before** redirecting (tokens could not be stored); Gmail/Outlook entries show Configuration Required; the shared OAuth authorize endpoint returns 503 (it signs the authorize-state token with this key). Also derives the fallback unsubscribe signing key. **Rotating it invalidates every stored grant — all mailboxes must reconnect** |
| `INTEGRATION_HUB_ENCRYPTION_KEY` | `openssl rand -base64 32` (dedicated key — separate from `TOKEN_ENCRYPTION_KEY`, different trust boundary) | Hub credential create/reveal/copy refuse with 503 (fail closed); Hub records/checklists/documents still work. **Losing or rotating it makes every stored Hub credential undecryptable — they must all be re-entered; there is no recovery** |
| `CRON_SECRET` | `openssl rand -hex 32` | `POST/GET /api/jobs/run` refuses with 503; the daily cron worker never runs (see §1.4). Vercel Cron sends it automatically as `Authorization: Bearer <CRON_SECRET>` when the variable exists |

All three are **server-only** — never prefix with `NEXT_PUBLIC_`. Set in
Vercel → Project → Settings → Environment Variables, then redeploy.

---

## Part 1 — Core: email, billing, tracking, jobs

### 1.1 Resend (transactional + campaign email)

| Item | Detail |
| --- | --- |
| **Required credential** | Resend API key; a verified sending domain; (optional) a receiving domain for inbox replies |
| **Env vars** | `RESEND_API_KEY` (from [resend.com/api-keys](https://resend.com/api-keys)), `EMAIL_FROM` (verified sender, e.g. `NxtSend <hello@yourdomain.com>` — domain must be verified in Resend), `RESEND_WEBHOOK_SECRET` (`whsec_...`, Svix signing secret), `EMAIL_REPLY_TO` (address on your **receiving** domain — see below), `CONTACT_NOTIFICATION_EMAIL` (internal inbox for contact-form notifications; the owner's is `nxtsendai@gmail.com`), `UNSUBSCRIBE_SECRET` (random 32+ char HMAC secret for one-click unsubscribe links; while unset the key is derived from `SUPABASE_SERVICE_ROLE_KEY`, and rotating that key then invalidates older links) |
| **Where to obtain** | Resend dashboard: API key at API Keys; domain verification (SPF/DKIM records as Resend shows); webhook secret when you register the webhook |
| **Where to add** | Vercel env vars, then redeploy |
| **Callback / webhook URL** | `https://<your-domain>/api/webhooks/resend` — register in Resend dashboard → **Webhooks**, subscribed to `email.sent`, `email.delivered`, `email.bounced`, `email.complained`, `email.delivery_delayed`, `email.opened`, `email.clicked`, **plus `email.received`** if you configured a receiving domain. While `RESEND_WEBHOOK_SECRET` is unset the route **rejects events with 503** rather than accepting them unverified |
| **Permissions / scopes** | Sending permission on the API key. Domain authentication DNS (copy exact values from the Resend dashboard for your domain): DKIM TXT at `resend._domainkey` (`v=DKIM1; k=rsa; p=...`); SPF TXT `v=spf1 include:amazonses.com ~all` at host `send` + MX `feedback-smtp.<region>.amazonses.com` (priority 10); DMARC TXT at `_dmarc` starting `v=DMARC1; p=none; rua=mailto:dmarc-reports@yourdomain.com` (tighten to `quarantine` then `reject` after monitoring) |
| **How to test** | Dashboard → Integrations → **Email / Resend** → **Test Connection** (lists your Resend domains read-only). **Email authentication** panel → **Run check** does real public-DNS lookups for the `EMAIL_FROM` domain and shows SPF/DKIM/DMARC verdicts + whether the domain is verified at Resend. For inbox replies: set up receiving (Resend dashboard → **Receiving** — use the Resend-managed `<id>.resend.app` address or enable receiving on a verified domain + add the MX record Resend shows), set `EMAIL_REPLY_TO` to an address on that receiving domain, subscribe the webhook to `email.received`, then send a test email from a lead's address to your receiving address — it should appear in Dashboard → Inbox as an unread conversation within seconds. Note: `RESEND_API_KEY` is required server-side for inbound fetch (`GET /emails/receiving/{id}`); if that fetch fails the endpoint answers 502 without recording the event so Resend redelivers |
| **Platform approval** | None (domain verification via DNS only) |
| **Status** | Works in code (suppression list checked before every send, fail closed; bounces/complaints auto-suppress; RFC 8058 one-click unsubscribe on every outbound email). **BLOCKED on you** for the API key, verified domain, webhook registration, and (for replies) the receiving-domain + MX setup. Until keys exist, sends return a labelled simulated/not-configured result — nothing is ever silently "sent" |

### 1.2 Stripe (billing) — ⚠️ pricing-model question is OPEN

| Item | Detail |
| --- | --- |
| **Required credential** | Stripe secret key, publishable key, webhook signing secret, and six Price IDs |
| **Env vars** | `STRIPE_SECRET_KEY` (`sk_test_...` / `sk_live_...`), `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` (`pk_test_...` / `pk_live_...`, public by design, reserved for future client-side Stripe.js use), `STRIPE_WEBHOOK_SECRET` (`whsec_...`), `STRIPE_PRICE_ID_STARTER`, `STRIPE_PRICE_ID_STARTER_ANNUAL`, `STRIPE_PRICE_ID_GROWTH`, `STRIPE_PRICE_ID_GROWTH_ANNUAL`, `STRIPE_PRICE_ID_AGENCY`, `STRIPE_PRICE_ID_AGENCY_ANNUAL` |
| **Where to obtain** | [dashboard.stripe.com/apikeys](https://dashboard.stripe.com/apikeys) for keys; Products + Prices in the Stripe Dashboard for the Price IDs; webhook secret when you register the webhook |
| **Where to add** | Vercel env vars, then redeploy. **Never put live Stripe keys or the production Supabase in Preview/Development environments** (see `PRODUCTION.md` §9 for the Production-vs-Preview-vs-Development strategy and the ordered test→live swap) |
| **Callback / webhook URL** | `https://<your-domain>/api/webhooks/stripe` — register in Stripe dashboard → **Developers → Webhooks**, events the handler acts on (`STRIPE_HANDLED_EVENT_TYPES` in `src/lib/billing/webhook.ts`): `checkout.session.completed`, `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`, `invoice.payment_failed`, `charge.refunded`, `charge.dispute.created`, `charge.dispute.closed`. While `STRIPE_WEBHOOK_SECRET` is unset the route rejects events with 503. Also enable the Customer Portal in **Settings → Billing → Customer portal** (payment-method updates, invoices, cancellation) |
| **Permissions / scopes** | Standard Stripe API access. Plan changes happen **only** in the signature-verified, idempotent webhook — never in the checkout route — so a payment is never reported from configuration alone. Refunds/disputes are record-only (Admin → Billing → Transactions) and never mutate a subscription |
| **How to test** | Dashboard → Integrations → **Stripe** → **Test Connection** (retrieves the Stripe account, read-only). Then a test-mode Checkout for each plan: checkout refuses with `configuration_required` for any plan whose Price ID is missing. Until keys exist, checkout/portal refuse with 503 + `state: "not_configured"` (or `"demo"`) and no charge of any kind is possible |
| **Platform approval** | None (Stripe account activation is Stripe's own process — not covered by the repo) |
| **Status** | Works in code. **BLOCKED on you** for keys, Price IDs and webhook registration. **OPEN — owner must confirm:** the in-code plan catalog (`src/lib/billing/plans.ts`) is flat-rate **Starter $49/mo, Growth $149/mo, Agency $299/mo, Free $0**, with annual prices your decision. The marketing site sells a **per-seat model ($49/seat, Agency from $499)**. The two models are **not reconciled** — that is a product decision. **Do not invent Price IDs**: create the Products + Prices in the live Stripe Dashboard for the model you intend to sell (monthly + annual for each of Starter/Growth/Agency), confirm the amounts, and paste the real `price_...` IDs into the six env vars. Checkout refuses any plan whose ID is missing, so a wrong model here means customers cannot buy that plan |

### 1.3 Meta Pixel (marketing tracking, consent-gated)

| Item | Detail |
| --- | --- |
| **Required credential** | Numeric Pixel ID (a public identifier, not a secret) |
| **Env var** | `NEXT_PUBLIC_META_PIXEL_ID` |
| **Where to obtain** | Meta Events Manager → create a Pixel → copy its numeric ID |
| **Where to add** | Vercel env vars, then redeploy |
| **Callback / webhook URL** | None |
| **Permissions / scopes** | None. Events: `PageView` (once per route) + `CompleteRegistration` (after signup), marketing pages only — never on `/dashboard` or `/admin`. **Consent gate: the app has no cookie-consent banner yet.** The loader fires only after a visitor's consent is recorded as `localStorage["nxtsend_cookie_consent"] = "accepted"` (a banner can set this and dispatch the `nxtsend:consent-granted` window event). Until then — and whenever the ID is unset — the loader renders nothing and makes zero network calls. No PII is sent |
| **How to test** | **No server-side verification exists** (the Integration Center page says so instead of pretending). Verify in Meta Events Manager → your Pixel → **Test Events**: with consent granted in your browser, load the site and confirm PageView arrives; complete a signup and confirm CompleteRegistration. Use the Meta Pixel Helper extension to check for duplicate PageViews |
| **Platform approval** | None |
| **Status** | Works in code. **BLOCKED on you** for the Pixel ID (and, for real traffic, a consent banner — the repo has none yet) |

### 1.4 Background jobs (Vercel Cron) — daily 09:00 UTC

| Item | Detail |
| --- | --- |
| **Required credential** | `CRON_SECRET` (see §0.5) |
| **Env var** | `CRON_SECRET` |
| **Where to obtain** | Generated by you: `openssl rand -hex 32` |
| **Where to add** | Vercel env vars, then redeploy. `vercel.json` registers the cron — **do not edit the schedule without a Vercel plan that allows it** |
| **Callback / webhook URL** | None — Vercel Cron calls `POST/GET /api/jobs/run` on a schedule. **Current schedule in `vercel.json`: `0 9 * * *` (daily 09:00 UTC).** (See "Contradictions" in Appendix B: several older repo texts still say 06:00 — 09:00 UTC is the current truth.) Job types: `usage_rollup` (monthly per-workspace usage), `webhook_retry` (retries failed deliveries), `follow_up_due` (sequence executor over due enrollments; email steps send via Resend/mailbox, LinkedIn steps are recorded skipped) |
| **Permissions / scopes** | None. On the **Hobby** plan Cron Jobs are limited in count and frequency (daily is the safe setting, as shipped). More frequent schedules (e.g. hourly) require a **Pro** plan |
| **How to test** | Smoke-test manually: `POST /api/jobs/run` with header `Authorization: Bearer <CRON_SECRET>`. Failures: 503 = `CRON_SECRET` unset; 401 = Bearer value does not match. There is no remote check in Test Connection for this entry |
| **Platform approval** | None |
| **Status** | Works in code. **BLOCKED on you** for `CRON_SECRET`. Note the timing consequence: webhook retries are best-effort immediately, then at most 3 retries (backoff 5 min → 30 min) plus the daily cron — a failed delivery can wait up to ~24 h for its next retry |

---

## Part 2 — Mailbox OAuth: Gmail & Outlook (send from a real mailbox)

Both connect by OAuth 2.0 authorization-code flow only — the mailbox owner
consents on Google's / Microsoft's own screen. **NxtSend never asks for a
mailbox password or app password.** Tokens are encrypted at rest (AES-256-GCM,
keyed by `TOKEN_ENCRYPTION_KEY`) in the service-role-only `oauth_connections`
table (migration 014); no API route or UI ever returns token material, only
metadata (provider, address, status, token expiry). A campaign whose selected
email account is a connected mailbox sends through it (From = the mailbox
address); inbox replies route the same way. A selected mailbox that is
disconnected/expired/`needs_reconnect` makes the send **fail honestly** — the
executor never silently falls back to Resend. Suppression checks and the
unsubscribe headers/footer apply to mailbox sends exactly as to Resend sends.
Access tokens refresh automatically; a failed refresh marks the mailbox
`needs_reconnect` and sends stop until it is reconnected. In Demo Mode mailbox
connection is **disabled**.

### 2.1 Gmail (Google Workspace / Gmail)

| Item | Detail |
| --- | --- |
| **Required credential** | Google OAuth client ID + secret (Web application) — **a different client from the "Continue with Google" sign-in client in §0.3** |
| **Env vars** | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` (server-only), `TOKEN_ENCRYPTION_KEY` (§0.5 — while unset/malformed, connect refuses **before** any redirect, and the Gmail entry shows Configuration Required) |
| **Where to obtain** | [Google Cloud Console](https://console.cloud.google.com) → create (or pick) a project → **APIs & Services → Library** → enable the **Gmail API** → **OAuth consent screen**: user type **External**, app name "NxtSend", support + developer contact emails → **Credentials → Create credentials → OAuth client ID → Web application** |
| **Where to add** | Vercel env vars, then redeploy. Then connect in-app: Dashboard → Integrations → **Gmail** → **Connect** in the Connected mailbox panel (or Connected Accounts) |
| **Callback / redirect URL** | Register **exactly** in the OAuth client under Authorized redirect URIs: `<NEXT_PUBLIC_APP_URL>/api/oauth/google/callback` (e.g. `https://nxtsend-seven.vercel.app/api/oauth/google/callback`). Must match the deployed `NEXT_PUBLIC_APP_URL` character for character — a mismatch is Google's `redirect_uri_mismatch` error |
| **Permissions / scopes** | `openid`, `email`, `profile`, `https://www.googleapis.com/auth/gmail.send`, `https://www.googleapis.com/auth/gmail.readonly`, plus (since the productivity adapters) `https://www.googleapis.com/auth/spreadsheets`, `https://www.googleapis.com/auth/drive.file`, `https://www.googleapis.com/auth/calendar.events` (all requested by the one Google OAuth flow in `src/lib/oauth/config.ts` `GOOGLE_SCOPES`). **A stored Gmail-only grant must re-connect before Sheets/Drive/Calendar work.** While the app is in **Testing** publishing status, only listed test users can connect (grants for test users expire after 7 days) — publish the app, completing Google's verification for the restricted Gmail scopes, for durable production use |
| **How to test** | Complete the Connect flow (consent on Google's screen → code exchange → profile fetch). The connection exists only after all three succeed — the panel then shows the connected address. **Test Connection** re-fetches the Google userinfo + Gmail profile with the stored grant (refreshing the access token when needed) and confirms it still describes the connected mailbox. Disconnect deletes the stored tokens and revokes the grant at Google (best effort, reported in the response) |
| **Platform approval** | Google OAuth verification for the restricted Gmail scopes is required before production mailboxes can connect durably (Testing-mode grants expire after 7 days and only test users can connect) |
| **Status** | Works in code. **BLOCKED on you** for the OAuth client, the redirect URI, `TOKEN_ENCRYPTION_KEY`, and Google verification |

### 2.2 Outlook / Microsoft 365 (Microsoft Graph)

| Item | Detail |
| --- | --- |
| **Required credential** | Azure app registration: Application (client) ID + a client secret **value** (shown once) |
| **Env vars** | `MICROSOFT_CLIENT_ID`, `MICROSOFT_CLIENT_SECRET` (server-only), `TOKEN_ENCRYPTION_KEY` (§0.5 — same fail-closed behaviour as Gmail) |
| **Where to obtain** | [Azure Portal](https://portal.azure.com) → **Microsoft Entra ID → App registrations → New registration**, name "NxtSend", supported account types **"Accounts in any organizational directory and personal Microsoft accounts"** (the flow uses tenant `common`) → **Authentication → Add a platform → Web** (redirect URI below) → **API permissions → Add a permission → Microsoft Graph → Delegated permissions** → **Certificates & secrets → New client secret** (copy the **Value** immediately — shown once) |
| **Where to add** | Vercel env vars, then redeploy. Then connect in-app: Dashboard → Integrations → **Outlook (Microsoft 365)** → **Connect** in the Connected mailbox panel |
| **Callback / redirect URL** | Register **exactly** (platform Web): `<NEXT_PUBLIC_APP_URL>/api/oauth/microsoft/callback`. A mismatch is Microsoft error `AADSTS50011` |
| **Permissions / scopes** | Delegated Microsoft Graph permissions: `User.Read`, `Mail.Send`, `Mail.Read`, `offline_access` (offline_access is what makes Microsoft issue a refresh token; `openid` / `profile` / `email` are added by the flow itself). Organizational tenants may require admin consent (`AADSTS65001` = consent required). Implementation note: Graph's `POST /me/sendMail` returns 202 with **no** message ID, so NxtSend creates the message first (`POST /me/messages`, which returns the provider-assigned ID) and then sends it (`POST /me/messages/{id}/send`) — the recorded ID is always the real provider-assigned one |
| **How to test** | Complete the Connect flow (consent on Microsoft's screen → code exchange → Graph profile fetch). **Test Connection** re-fetches Graph `/me` with the stored grant (refreshing when needed). Disconnect deletes the stored tokens and marks the account disconnected. **Microsoft provides no revocation endpoint for this flow** — also remove the app's consent in the Microsoft account (microsoft.com → Privacy → Apps and services) if you want the grant gone there too |
| **Platform approval** | None beyond tenant admin consent where the tenant requires it |
| **Status** | Works in code. **BLOCKED on you** for the app registration, redirect URI, permissions/consent, `TOKEN_ENCRYPTION_KEY` |

---

## Part 3 — AI drafting (optional, human review always required)

These three providers power only the **"Draft with AI"** button in the campaign
sequence editor (`POST /api/ai/draft`, login required in live mode). Drafts land
in the editor for **mandatory human review — nothing is ever auto-sent**. With
no key, the button shows the honest "AI not configured" state; in Demo Mode it
inserts a clearly labelled local sample (not AI output). Provider selection
order when several keys exist: **OpenAI → Anthropic → Meta Model API**.
`OPENAI_API_KEY` also enables Whisper transcription of recorded voice notes
(`/api/voice/transcribe`) — without it, voice dictation falls back to the
browser's built-in speech recognition where available.

| Provider | Env vars | Where to obtain | Scopes / notes | How to test |
| --- | --- | --- | --- | --- |
| **OpenAI** | `OPENAI_API_KEY` (server-only), `OPENAI_MODEL` (optional override, default `gpt-4o-mini`) | [platform.openai.com/api-keys](https://platform.openai.com/api-keys) | Pay-as-you-go API key (not a ChatGPT consumer subscription). Chat Completions API. Preferred when several AI keys exist | Dashboard → Integrations → **OpenAI** → **Test Connection** — `GET https://api.openai.com/v1/models` (read-only). 401 = invalid key or no API access/billing on the project |
| **Anthropic (Claude)** | `ANTHROPIC_API_KEY` (server-only), `ANTHROPIC_MODEL` (optional override, default `claude-sonnet-4-5`) | [console.anthropic.com/settings/keys](https://console.anthropic.com/settings/keys) | Messages API, server-side credentials. Used when no OpenAI key is configured (or by the deterministic provider order) | Dashboard → Integrations → **Claude (Anthropic)** → **Test Connection** — `GET https://api.anthropic.com/v1/models` (read-only). 401 = invalid key; 403/404 can mean the key's workspace lacks model access |
| **Meta Model API (Muse Spark)** | `MODEL_API_KEY` (server-only), `META_MODEL` (optional override, default `muse-spark-1.3`) | Meta's developer console — **not documented in the repo beyond "Meta's developer console"**; the API is at `api.meta.ai/v1` (OpenAI-compatible chat completions, Bearer token). Confirm the current key-issuing path in Meta's developer documentation | ⚠️ Endpoint details are documented via **secondary sources quoting Meta's developer docs** — Meta's own developer portal could not be fetched directly during the 2026-10-19 research. Treat the Test Connection result as the first primary confirmation for your key. This is Meta's **Model API (inference)** — it is not an API for Meta's Muse agent product (see §4.1) | Dashboard → Integrations → **Meta Model API** → **Test Connection** — `GET https://api.meta.ai/v1/models` (Bearer, read-only). A failure may mean the key is wrong **or** that the secondary-sourced endpoint details have changed — check Meta's developer documentation before assuming the key is at fault |

**Platform approval:** none for any of the three (standard API keys).
**Status:** all three work in code; **BLOCKED on you** for whichever key(s) you
want. None is required for the ChatGPT/Claude/Muse **connections** in Part 4 —
those MCP connections need no OpenAI/Anthropic key at all; the AI providers
are reused only for message drafting via the `draftOutreachMessage` tool.

---

## Part 4 — AI platforms that call INTO NxtSend (Muse / ChatGPT / Claude + MCP clients)

**Read this first — the direction is inverted.** For these integrations NxtSend
is the **server**: it exposes its own OAuth 2.1 server (authorization code +
PKCE S256, Dynamic Client Registration, refresh-token rotation with reuse
detection, RFC 7009 revocation) and a hosted MCP server (Streamable HTTP,
JSON-RPC 2.0, **54 tools: 36 Read, 14 Write, 4 Sensitive write**, per-grant
scope enforcement), and the AI platform calls **into** NxtSend on behalf of a
signed-in NxtSend user. **You obtain no credential from Meta/OpenAI/Anthropic
for these** — there is deliberately no `MUSE_OAUTH_CLIENT_SECRET`,
`CHATGPT_OAUTH_CLIENT_SECRET` or `CLAUDE_OAUTH_CLIENT_SECRET` env var.
Clients register themselves via Dynamic Client Registration
(`POST /api/muse/oauth/register`) and are public by default; NxtSend issues
the credentials. `TOKEN_ENCRYPTION_KEY` is reused to sign the
authorize-request state — no extra key is needed. **Nothing has been submitted
to any of these vendors and none has approved anything** — the surfaces are
testable today only through each platform's custom-connector / Developer Mode
path. Do not tell users, customers or reviewers that NxtSend is "approved by"
or "listed in" any of them until a submission has actually been made and
approved.

Common prerequisites for all of §4: migrations **023 + 024** applied (§0.2);
`TOKEN_ENCRYPTION_KEY` set (§0.5 — without it the authorize endpoint returns
503); `NEXT_PUBLIC_APP_URL` set to the deployment's public origin
(`https://nxtsend.com` in production). The `*_ENABLED` flag defaults to
enabled when unset; setting it to `"false"` disables that MCP surface only —
the OAuth routes stay available, so a grant can never be half-issued against a
dead MCP server. In Demo Mode the MCP servers serve no demo data, ever (401 /
503 `not_configured`). A grant's refresh token expires after 60 days or on
revocation — reconnect from the platform to create a fresh grant. Grants are
listed/revoked per user in the Integration Center detail page (never exposes
token values). **LinkedIn-send tools are not supported on any of these
surfaces** — no authorized LinkedIn provider exists, and the official LinkedIn
API exposes no connection-request/DM endpoints to standard developers.
`get_date_range_report` returns 501 (`date_range_not_supported` — all-time
stats only); there is no persistent idempotency ledger (a retried
`create_campaign` may duplicate the campaign — check for existence first).

### 4.1 Muse.ai (Meta Muse) — MCP server at `/api/mcp`

| Item | Detail |
| --- | --- |
| **Required credential** | None from Meta. `TOKEN_ENCRYPTION_KEY` (§0.5) |
| **Env vars** | `MUSE_MCP_ENABLED` (optional; `"false"` disables the MCP surface, unset = enabled), `MUSE_MCP_PUBLIC_URL` (optional — public origin advertised in the RFC 9728 protected-resource metadata at `/.well-known/oauth-protected-resource/api/mcp`; only set when the Muse surface lives somewhere other than `NEXT_PUBLIC_APP_URL`) |
| **Where to obtain** | Nothing to obtain. Submission (separate, owner-driven — see below) is at `muse.ai/platform` |
| **Where to add** | Vercel env vars (only if you need to override the public URL or disable the surface), then redeploy |
| **Callback / redirect URL** | None to register on NxtSend's side — Muse clients register via DCR. The MCP endpoint URL to give Muse is `https://<your-domain>/api/mcp`. Per `docs/muse-integration/ARCHITECTURE.md`, the Muse-side redirect URI is `https://agent.meta.ai/api/hatch/oauth/callback` |
| **Permissions / scopes** | `muse.read` / write / send tiers (per-grant scope enforcement; **read-only `muse.read` is the recommended default** on the consent screen). 54 tools: 36 Read, 14 Write, 4 Sensitive write. Note the repo's tool-count discrepancy — see Appendix B |
| **How to test** | Test today as a **Custom Connector** in Muse with the MCP endpoint URL above (DCR — no pre-registered client secret). There is **no** Test Connection button for this entry (`verifySupported: false`) and no documented public API for driving a user's Muse agent — the connector platform is the only path. Sign in on NxtSend's consent screen and choose scopes; a grant then appears in the grants panel |
| **Platform approval** | **Required for directory listing only, NOT for Custom Connector use.** Submission at `muse.ai/platform` (sign in with a work email) + Meta's review: connector name, company/developer, product website, example prompts, 512×512 PNG/SVG icon, whether it accepts payments, contact + support email/URL, privacy policy + terms URLs; business verification; data-processing questionnaire (data must not be sold, used for secondary purposes, or trained on); integration credentials + tool documentation; a dedicated test account kept accessible throughout review; Meta's 3-stage review (risk assessment, tool review — approval covers **only the approved tools**, end-to-end QA). No fee/revenue share/timeline is published in the repo. ⚠️ The submission requirements were **not** verified from a directly fetchable Meta source (`platform.muse.ai/docs` was not fetchable from this environment — verified from Meta Help Center-derived guides and the readiness checklist in `src/lib/muse-connector/readiness.ts`) — **re-check each item live against Meta's current guidelines before submitting**. Full checklist: `docs/muse-integration/MUSE_SUBMISSION.md` |
| **Status** | OAuth + MCP surface **implemented** (`src/lib/muse-connector/oauth/`, `src/app/api/muse/`, `src/app/api/mcp/`, migration 023) and testable as a Custom Connector. **NOT submitted to Meta, NOT approved, does not appear in Muse's connector directory** |

### 4.2 ChatGPT (OpenAI) — MCP server at `/api/mcp/chatgpt`

| Item | Detail |
| --- | --- |
| **Required credential** | None from OpenAI. `TOKEN_ENCRYPTION_KEY` (§0.5). **No OpenAI API key is required for this connection** |
| **Env vars** | `CHATGPT_MCP_ENABLED` (optional; `"false"` disables the ChatGPT MCP surface; unset means the `MUSE_MCP_ENABLED` value applies; both unset = enabled), `CHATGPT_MCP_PUBLIC_URL` (optional — precedence: `CHATGPT_MCP_PUBLIC_URL`, then `MUSE_MCP_PUBLIC_URL`, then `NEXT_PUBLIC_APP_URL`) |
| **Where to obtain** | Nothing to obtain. Submission (separate, owner-driven — see below) is to OpenAI |
| **Where to add** | Vercel env vars (only for overrides), then redeploy |
| **Callback / redirect URL** | None to register on NxtSend's side — ChatGPT identifies itself with a CIMD client_id URL or registers via DCR. The MCP endpoint URL is `https://<your-domain>/api/mcp/chatgpt` (`https://nxtsend.com/api/mcp/chatgpt` in production). Per `docs/chatgpt-integration/ARCHITECTURE.md`, the ChatGPT-side redirect URI is `https://chatgpt.com/connector_platform_oauth_redirect`. OAuth endpoints used by the client: Authorization URL `https://<your-domain>/api/muse/oauth/authorize`, Token URL `https://<your-domain>/api/muse/oauth/token` |
| **Permissions / scopes** | `nxtsend.read` / `nxtsend.write` / `nxtsend.send` (read-only `nxtsend.read` is the recommended default). 54 tools. ChatGPT Apps SDK widget: the campaigns widget (`ui://widget/campaigns.html`) renders from `list_campaigns` via `render_campaigns_widget` — **the widget has not been rendered inside a live ChatGPT client yet** (pending live check) |
| **How to test** | Turn on **Developer Mode** in ChatGPT: **Settings → Connectors → Advanced → Developer mode** (on), then add NxtSend as a connector with the MCP endpoint URL above. Developer Mode is labelled high-risk by OpenAI and its availability changes often — re-check the live ChatGPT settings. Business/Enterprise/Edu plans are the documented path; reports exist of free personal accounts also working. There is **no** Test Connection button for this entry. Sign in on NxtSend's consent screen and choose scopes (pick `nxtsend.read` only unless ChatGPT genuinely needs to change or send things) |
| **Platform approval** | **Required for directory listing only, NOT for Developer Mode testing.** Submission to OpenAI for review (functional checks incl. OAuth end-to-end, security review, business/legal information OpenAI asks for at submission time). The connector definition for submission: MCP server URL, OAuth endpoints + metadata URLs, the `nxtsend.*` scopes with plain-words descriptions, the 54-tool manifest with classifications. **No review timeline, fee or approval criterion is claimed in the repo** — none was verified from a primary OpenAI source; re-check OpenAI's current submission requirements live and do not submit against the repo docs alone. Pre-submission checklist (all still pending): live OAuth grant flow end-to-end inside ChatGPT (connect → consent → tools/call → revoke); widget rendered inside a live ChatGPT client; live `tools/list` (54 tools) and `get_profile` verified from ChatGPT; re-check which ChatGPT plans can install a listed connector and whether workspace-admin approval is needed. Full detail: `docs/chatgpt-integration/APP_SUBMISSION.md` |
| **Status** | OAuth + MCP surface **implemented** (migrations 023 + 024) and testable in Developer Mode. **NOT submitted to OpenAI, NOT approved, does not appear in ChatGPT's connector directory** |

### 4.3 Claude (Anthropic) — MCP server at `/api/mcp/claude`

| Item | Detail |
| --- | --- |
| **Required credential** | None from Anthropic. `TOKEN_ENCRYPTION_KEY` (§0.5). **No Anthropic API key is required for this connection**. Claude's Advanced-settings client ID/secret fields are an **optional fallback for pre-registered clients only**, not required |
| **Env vars** | `CLAUDE_MCP_ENABLED` (optional; `"false"` disables the Claude MCP surface; unset means the `MUSE_MCP_ENABLED` value applies; both unset = enabled), `CLAUDE_MCP_PUBLIC_URL` (optional — precedence: `CLAUDE_MCP_PUBLIC_URL`, then `MUSE_MCP_PUBLIC_URL`, then `NEXT_PUBLIC_APP_URL`) |
| **Where to obtain** | Nothing to obtain. Submission (separate, owner-driven) is to Anthropic |
| **Where to add** | Vercel env vars (only for overrides), then redeploy |
| **Callback / redirect URL** | None to register on NxtSend's side — Claude registers via DCR or identifies itself with a CIMD client_id URL. The MCP endpoint URL is `https://<your-domain>/api/mcp/claude` (`https://nxtsend.com/api/mcp/claude` in production). The Claude-side redirect URIs allowlisted on the server are `https://claude.ai/api/mcp/auth_callback` and `https://claude.com/api/mcp/auth_callback` — **caveat: the `claude.com` variant was not confirmed in the official doc fetched 2026-11-16** (Claude's web app is served from both hosts); if Claude never sends the `claude.com` variant, remove it |
| **Permissions / scopes** | `claude.read` / `claude.write` / `claude.send` (read-only `claude.read` is the recommended default). 54 tools |
| **How to test** | In Claude: **Customize → Connectors → Add custom connector**, name it "NxtSend", paste the MCP endpoint URL above. Custom MCP connectors are available on **Pro and Max plans (and Team / Enterprise)** as verified during this work — re-check live, availability changes. There is **no** Test Connection button for this entry. Sign in on NxtSend's consent screen and choose scopes (pick `claude.read` only unless Claude genuinely needs to change or send things) |
| **Platform approval** | **Required for directory listing only, NOT for custom-connector testing.** Submission to Anthropic for review — submission requirements are **not documented in the repo** beyond "submit to Anthropic for review"; confirm the current requirements live before submitting |
| **Status** | OAuth + MCP surface **implemented** (migrations 023 + 024) and testable as a custom connector. **NOT submitted to Anthropic, NOT approved, does not appear in Claude's connector directory** |

### 4.4 MCP clients (Claude Code, Cursor, Gemini CLI) — guides only, no new server

These three are **clients** of the existing NxtSend MCP server — no new server,
no new tools, no new vendor credential. They all connect to the **ChatGPT
flavour** of the server (`/api/mcp/chatgpt`) with OAuth 2.1 + DCR, 54 tools,
per-grant scope enforcement, scopes `nxtsend.read` / `nxtsend.write`
(request `nxtsend.send` only when send-capable tools are needed — it is a
separate tier). LinkedIn-send actions are NOT SUPPORTED; the date-range
report tool returns 501.

| Client | Env vars | Where to obtain / add | Callback / redirect | How to test | Status |
| --- | --- | --- | --- | --- | --- |
| **Claude Code** (CLI) | `TOKEN_ENCRYPTION_KEY` only (§0.5) | No vendor credential. Configure the client to use `https://<your-domain>/api/mcp/chatgpt` with OAuth 2.1 + DCR (scopes `nxtsend.read nxtsend.write`). Operator guide: `docs/integrations/providers/mcp-client-claude-code.md`. Docs: https://code.claude.com/docs/en/mcp | Client-side OAuth flow (DCR) — no redirect URI to register on NxtSend's side | Connect from the CLI and list tools; confirm the grant appears in the Integration Center. **No live client connection was tested from this environment** | Guide only; **BLOCKED on you** running the client-side setup |
| **Cursor** | `TOKEN_ENCRYPTION_KEY` only (§0.5) | No vendor credential. Same MCP server + DCR as above. Operator guide: `docs/integrations/providers/mcp-client-cursor.md` | ⚠️ **Cursor desktop works** (loopback redirect `http://localhost:8787/callback` is allowlisted); **Cursor web does NOT** — its callback `https://www.cursor.com/agents/mcp/oauth/callback` is **not** on the server's allowlist | Connect from Cursor desktop and list tools. **No live client connection was tested from this environment** | Guide only; desktop only; **BLOCKED on you** |
| **Gemini CLI** | `TOKEN_ENCRYPTION_KEY` only (§0.5) | No vendor credential. Same MCP server + DCR as above. Operator guide: `docs/integrations/providers/mcp-client-gemini.md`. Docs: https://google-gemini.github.io/gemini-cli/docs/tools/mcp-server.html | Client-side OAuth flow (DCR) — no redirect URI to register on NxtSend's side | Connect from the Gemini CLI and list tools. **No live client connection was tested from this environment** | Guide only; **BLOCKED on you** |

---

## Part 5 — Automation platforms that call INTO NxtSend (Zapier / n8n / Make / Pabbly / Albato / Activepieces)

Same shape as Part 4: each platform calls **into** NxtSend's REST API
(`/api/integrations/<platform>/v1`) + REST Hook webhooks, authenticated with
the shared OAuth 2.0 server (authorization code; PKCE optional for
confidential clients only — public clients still require PKCE S256).
**Scopes are `<platform>.read` + `<platform>.write` only — there is no
`<platform>.send` tier on any platform, and LinkedIn-send actions are not
supported anywhere.** There is deliberately **no** `<PLATFORM>_OAUTH_CLIENT_SECRET`
env var: each platform client is created by a one-time Dynamic Client
Registration call (`POST /api/muse/oauth/register` with the platform's
redirect URI) and its credentials are entered in the platform, not in NxtSend.
No global webhook signing secret either: each webhook subscription gets its
own secret, generated server-side at subscribe time. API keys are **n8n-only**
(`nxt_live_` keys authorize `/api/integrations/n8n/v1` only) — Make, Pabbly,
Albato and Activepieces authenticate with OAuth grants, never API keys.
Delivery honesty: the immediate webhook attempt at event time is best-effort;
failed deliveries retry on the daily **09:00 UTC** cron (5 min → 30 min
backoff, max 3 attempts, then dead) — a failed delivery may wait up to ~24 h
for its next retry. (The `.env.example` comments still say "06:00 cron" —
stale; see Appendix B.)

Common prerequisites: migrations **025–027** applied (§0.2 — webhook outbox,
PKCE-optional, `leads.updated_at`); `TOKEN_ENCRYPTION_KEY` set (§0.5 — without
it the authorize endpoint returns 503). The shared OAuth endpoints every
platform uses: Authorization URL `https://<your-domain>/api/muse/oauth/authorize`,
Token URL `https://<your-domain>/api/muse/oauth/token`, plus the RFC 8707
resource `https://<your-domain>/api/integrations/<platform>`. In Demo Mode all
platform tokens are refused (503). A grant's refresh token expires after 60
days or on revocation — reconnect from the platform.

### 5.1 Zapier

| Item | Detail |
| --- | --- |
| **Required credential** | None from Zapier to NxtSend — the client is DCR-issued by NxtSend (below). You need a Zapier developer account to create the app |
| **Env vars** | `ZAPIER_ENABLED` (optional; `"false"` disables the Zapier REST API surface, unset = enabled; does **not** gate the OAuth routes), `ZAPIER_APP_BASE_URL` (optional — public origin advertised in the RFC 9728 protected-resource metadata at `/.well-known/oauth-protected-resource/api/integrations/zapier`; only set when it differs from `NEXT_PUBLIC_APP_URL`), `TOKEN_ENCRYPTION_KEY` (§0.5) |
| **Where to obtain** | Zapier developer platform: create the app, copy its exact OAuth Redirect URL — it looks like `https://zapier.com/dashboard/auth/oauth/return/App<digits>CLIAPI/` (the App ID is assigned at registration and **may change after publish/beta** — re-register with the new URL if it does) |
| **Where to add** | (1) One-time DCR call — see the exact curl in `docs/zapier-integration/ZAPIER_SERVER.md`: `POST https://<your-domain>/api/muse/oauth/register` with `{"client_name": "Zapier", "redirect_uris": ["<the Zapier redirect URL above>"], "token_endpoint_auth_method": "client_secret_post"}`. The response contains `client_id` + `client_secret` (**shown once — store it in the Zapier dashboard immediately**). (2) In the Zapier app settings, set `CLIENT_ID` / `CLIENT_SECRET` (from the DCR response) and `ZAPIER_APP_BASE_URL` (`https://nxtsend.com` in production), with Authorization URL, Token URL, scopes `zapier.read zapier.write`, and resource `https://<your-domain>/api/integrations/zapier`. (3) The Platform CLI app lives in `integrations/zapier/` (Platform CLI, zapier-platform-core 18.6.0 — validated, `zapier-platform validate` exit 0, unit-tested 60/60). CLI commands need your Zapier developer account: `npx zapier-platform register "NxtSend"` (writes `.zapierapprc` — never commit it), `validate`, `test`, `build --skip-dep-install`, `push` |
| **Callback / webhook URL** | REST API at `/api/integrations/zapier/v1`; REST Hook webhooks for 8 events: `lead.created`, `lead.updated`, `lead.added_to_campaign`, `lead.removed_from_campaign`, `campaign.created`, `campaign.status_changed`, `conversation.reply_created`, `subscription.changed` (per-subscription HMAC secrets). API surface: leads (list/get/create with email dedup, update, bulk import max 100), campaigns (draft-only create, pause/resume/stop→archived/archive, performance with `accepted` always null), conversations (thread + email-only replies with idempotency replay), accounts, usage, 4 searches, 4 dropdowns. 5 polling triggers, 8 instant triggers, 12 actions, 5 searches in the Zapier app. Notes: `POST /v1/{platform}/messages/draft` drafts one outreach message; `POST /v1/{platform}/campaigns/{id}/launch` launches a draft campaign (wizard validation + LinkedIn-provider guard); there is no templates dropdown (no message-template store exists); `conversation.created` is **not** a webhook event (conversations are polling-only) |
| **Permissions / scopes** | `zapier.read` / `zapier.write` only. 401 = token unknown/expired/revoked/bound to another platform's resource (RFC 8707)/Demo Mode; 403 = token's scopes do not cover the call; 422 on LinkedIn replies = by design (no authorized LinkedIn provider — email replies work, LinkedIn steps are never sent). Refresh-token rotation has a 10-minute reuse grace for Zapier grants only |
| **How to test** | Connect from inside Zapier (Add account → sign in on NxtSend's consent screen → choose scopes; pick `zapier.read` only unless the Zap genuinely needs to change things). A grant appears in the grants panel only after that approval. Then run one live run per trigger/action/search. **Still PENDING live verification:** the OAuth grant flow inside Zapier, one live run per trigger/action/search, REST-hook delivery to a real `hooks.zapier.com` URL, and the cron retry tick |
| **Platform approval** | **Required for listing, NOT for developer-platform testing.** Publish through Zapier's review: free review (~1 week), then 90-day Beta, then Public. Before Public, Zapier requires a **non-expiring test account for integration-testing@zapier.com** (a real NxtSend account the reviewers can use indefinitely) and **live Zaps with successful runs per trigger/action/search**. After publish/beta the App ID may change — re-register the OAuth client with the new URL. Keep the test account live — Zapier re-tests against it. Do not run `zapier-platform register` / `push` / `promote` without the owner steps in `docs/zapier-integration/ZAPIER_SETUP.md`. Do not upgrade `zapier-platform-core` to 19.x to silence the D027 warning without reviewing the major-version change separately |
| **Status** | OAuth + REST + webhook surface **implemented** (migrations 025–027) and testable in Zapier's developer platform. **NOT published on Zapier, NOT submitted, NOT approved, does not appear in Zapier's app directory** |

### 5.2 n8n

| Item | Detail |
| --- | --- |
| **Required credential** | Either a scoped API key created in-app (`nxt_live_...`, shown exactly once, stored as a hash only — see §5.5) **or** an OAuth grant via DCR. Your own n8n instance login is unrelated and is never entered here |
| **Env vars** | `N8N_INTEGRATION_ENABLED` (optional; `"false"` disables the n8n REST API surface, unset = enabled; does **not** gate the OAuth routes), `N8N_API_BASE_URL` (optional — same pattern as Zapier; metadata at `/.well-known/oauth-protected-resource/api/integrations/n8n`), `TOKEN_ENCRYPTION_KEY` (§0.5). There is **no** `N8N_API_KEY` env var and **no** `N8N_OAUTH_CLIENT_SECRET` env var |
| **Where to obtain** | Your n8n instance (local or self-hosted) + the community node package `n8n-nodes-nxtsend` v0.1.0 in `integrations/n8n-nodes-nxtsend/` (build passes, tests 120/120 per the registry — see the 126/126 discrepancy in Appendix B; 12 workflow templates in `integrations/n8n-nodes-nxtsend/workflows/`) |
| **Where to add** | (1) Install the community node in n8n (**Settings → Community Nodes → n8n-nodes-nxtsend**). The package is **NOT on npm yet**, so until it is published install it from the repo path (`integrations/n8n-nodes-nxtsend/`) — see `docs/n8n-integration/N8N_SETUP.md`. Restart n8n after installing a community node. (2) Create an API key on the Integration Center n8n page (API keys section) **or** connect via OAuth: one-time DCR call — exact curl in `docs/n8n-integration/API_AUTHENTICATION.md`: `POST https://<your-domain>/api/muse/oauth/register` with `{"redirect_uris": ["https://<your-n8n-host>/rest/oauth2-credential/callback"], "client_name": "n8n", "scope": "n8n.read n8n.write", "grant_types": ["authorization_code", "refresh_token"], "response_types": ["code"], "token_endpoint_auth_method": "client_secret_post"}` — response contains `client_id` + `client_secret` (shown once, store in n8n immediately). (3) In n8n, create the NxtSend credential: **API key** — Base URL `https://<your-domain>` (e.g. `https://nxtsend.com`) + the API key; or **OAuth2** — Authorization URL, Token URL, scopes `n8n.read n8n.write`, resource `https://<your-domain>/api/integrations/n8n`. Then test the credential — a green test means the key/grant works; it does not mean a workflow is connected |
| **Callback / webhook URL** | REST API at `/api/integrations/n8n/v1` (leads, campaigns, sequences, conversations, accounts, usage, searches, dropdowns — same shape as Zapier plus sequences); webhook triggers for the same 8 events as Zapier (§5.1) via the NxtSend Trigger node (subscribes via `POST /api/integrations/n8n/webhooks/subscribe`; per-subscription HMAC secret generated server-side, never returned). Migrations 028 (API keys) + 029 (platform discriminator on the shared webhook tables) |
| **Permissions / scopes** | `n8n.read` / `n8n.write` only (API keys carry the same two scopes, expirable + revocable; `last_used_at` stamped best-effort). 401/403/422 meanings as in §5.1. A lost API key cannot be recovered — revoke it and create a new one. A 410 from n8n deactivates the subscription (the workflow/webhook is gone) |
| **How to test** | Test the credential in n8n (green = key/grant works). Add the NxtSend node (actions/searches) or the NxtSend Trigger (webhooks + polling) to a workflow and run it. **Still PENDING live verification:** the OAuth grant flow inside n8n, one live run per node operation, webhook delivery to a real n8n Webhook URL, the cron retry tick, and loading the node in a real n8n instance |
| **Platform approval** | Two separate steps, **both not done**: (1) **npm publication** — owner steps: `npm login` as the publishing account (2FA; granular access token, not a password in CI, if automating); from `integrations/n8n-nodes-nxtsend/`, `npm run build` (must pass) and `npm test`; `npm publish --access public`; verify `npm view n8n-nodes-nxtsend version` returns `0.1.0`; tag the release in the repo (e.g. `n8n-nodes-nxtsend-v0.1.0`). The name was available on npm when last checked 2026-11-18 (`npm view` → 404) — **re-check immediately before publishing**; availability is not a reservation. (2) **n8n community-node verification** — submit the package through n8n's community-node verification flow with the npm URL, a description, and a test n8n instance/credentials demonstrating the nodes against a live NxtSend deployment. Until approval the node is installable by name (after npm publish) but is **not** marked verified in n8n's directory. Verification is per package version in practice. Full detail: `docs/n8n-integration/PUBLISHING.md` |
| **Status** | OAuth + API-key + REST + webhook surface **implemented** (migrations 028–029; the v1 routes under `src/app/api/integrations/n8n/v1/` are present in the tree). **NOT published on npm, NOT verified by n8n, does not appear in n8n's community-node directory**. Verified means n8n reviewed and lists the node — it does **not** mean n8n endorses NxtSend and does **not** change the LinkedIn boundary |

### 5.3 Make / Pabbly Connect / Albato / Activepieces

One shared pattern, four platforms. Each calls into NxtSend's REST API at
`/api/integrations/<platform>/v1` + REST Hook webhooks (same 8 events as
§5.1) through the shared OAuth server. Migrations 025–027 + 029 + 031
applied (§0.2). Nothing has been submitted to any of the four.

| Platform | Env vars | Platform-side app (in repo) | Scopes | How to connect & test | Submission status |
| --- | --- | --- | --- | --- | --- |
| **Make** | `MAKE_ENABLED`, `MAKE_API_BASE_URL`, `TOKEN_ENCRYPTION_KEY` | Make custom app (Base + OAuth 2.0 connection + modules) — manifest skeleton in `integrations/make/`; importable scenario blueprints (Webhooks trigger + HTTP actions) in `integrations/make/scenarios/`. Docs: https://developers.make.com | `make.read` / `make.write` | Connect from inside Make with the shared OAuth server (Authorization URL, Token URL, scopes `make.read make.write`). The platform registers via DCR — no client secret to set here. Operator guide: `docs/integrations/providers/automation-make.md`. Scenarios are **not** imported into a live Make account yet | **NOT submitted to Make**; app manifest is a skeleton |
| **Pabbly Connect** | `PABBLY_ENABLED`, `PABBLY_API_BASE_URL`, `TOKEN_ENCRYPTION_KEY` | No custom-app SDK: the documented path is the generic **'API by Pabbly' HTTP action + 'Webhook by Pabbly' trigger** (workflow setup guide in `docs/integrations/providers/automation-pabbly.md`) — **no Pabbly app to publish**. Docs: https://www.pabbly.com/pabbly-connect-documentation-complete-integration-guide/ | `pabbly.read` / `pabbly.write` | Connect from inside Pabbly with the shared OAuth server (scopes `pabbly.read pabbly.write`). DCR — no client secret to set here | Nothing to submit (generic HTTP/webhook path) |
| **Albato** | `ALBATO_ENABLED`, `ALBATO_API_BASE_URL`, `TOKEN_ENCRYPTION_KEY` | Albato App Integrator builder spec (OAuth 2.0 authorization + triggers/actions mapped to the v1 API) in `docs/integrations/providers/automation-albato.md` — the builder is web-only, there is no downloadable manifest. Docs: https://albato.com/en/wiki/articles/app-integrator-introduction | `albato.read` / `albato.write` | Connect from inside Albato with the shared OAuth server (scopes `albato.read albato.write`). DCR — no client secret to set here | **NOT submitted to Albato** |
| **Activepieces** | `ACTIVEPIECES_ENABLED`, `ACTIVEPIECES_API_BASE_URL`, `TOKEN_ENCRYPTION_KEY` | TypeScript piece (`@activepieces/pieces-framework` 0.32.0, OAuth 2.0 auth) in `integrations/activepieces/` — build-verified (tsc clean + runtime construct, 17 actions, 9 triggers). Docs: https://www.activepieces.com/docs | `activepieces.read` / `activepieces.write` | Connect from inside Activepieces with the shared OAuth server (scopes `activepieces.read activepieces.write`). DCR — no client secret to set here. Operator guide: `docs/integrations/providers/automation-activepieces.md` | **NOT installed in any Activepieces instance and NOT submitted to Activepieces** |

For all four: `*_ENABLED` unset = enabled, `"false"` = that platform's REST
surface off (OAuth routes stay available). `*_API_BASE_URL` only when the
surface lives somewhere other than `NEXT_PUBLIC_APP_URL` (metadata at
`/.well-known/oauth-protected-resource/api/integrations/<platform>`).

### 5.4 Outbound webhooks (n8n / Zapier Catch Hooks / any HTTPS receiver)

This is the **generic** webhook integration — not the native Zapier/n8n apps
above. NxtSend emits HMAC-signed events to **one endpoint per workspace**.

| Item | Detail |
| --- | --- |
| **Required credential** | None from a vendor — you supply your receiver URL; NxtSend generates the signing secret |
| **Env vars** | None |
| **Where to add** | Dashboard → **Integrations → Outbound Webhooks** section: paste your endpoint (e.g. an n8n Webhook node URL or a Zapier "Catch Hook" URL), choose events (`lead.created`, `campaign.created`, `campaign.status_changed`), save. A signing secret is generated server-side and **shown once** — store it in your receiver (it is shown only once at save time; a regenerated secret must be updated in the receiver) |
| **Callback / webhook URL** | Your receiver URL. Payload: `{ id, type, created_at, workspace_id, data }` as JSON. Headers: `X-NxtSend-Event`, `X-NxtSend-Timestamp`, `X-NxtSend-Signature: t=<unix>,v1=<hex>` where `v1` = `HMAC-SHA256(secret, "<unix>.<raw body>")` in hex. In n8n, verify the signature in a Code node. Zapier Catch Hooks **cannot** verify signatures — treat the URL itself as a secret there. `http://` URLs are accepted only for localhost (local n8n development). The receiver must answer 2xx within 10 seconds |
| **How to test** | **Test Connection** dispatches a signed `nxtsend.test` event through the same delivery pipeline (Demo Mode: simulated, logged, never actually sent) — confirm receipt at your receiver. Deliveries are logged (delivery log in the Webhooks section); failures retry with backoff (5 min, 30 min, max 3 attempts) via the jobs worker |
| **Platform approval** | None |
| **Status** | Works in code. **BLOCKED on you** for the receiver URL |

### 5.5 Developer platform (API keys, webhooks, API reference)

| Item | Detail |
| --- | --- |
| **Required credential** | API keys are created in-app, never in env. There is **no** `N8N_API_KEY` env var |
| **Env vars** | None for keys. `CRON_SECRET` (§1.4) protects the jobs worker that retries webhook deliveries |
| **Where to add** | **Dashboard → Developers → API Keys** (also linked from the Integration Center n8n page): create a scoped key — value is `nxt_live_` + 32 base64url chars, **shown exactly once** at creation, stored as a SHA-256 hash only (migration 028). Keys are scoped (`n8n.read` / `n8n.write` only — there is no `n8n.send` tier), expirable (`expires_at`) and revocable (`revoked_at`); `last_used_at` is stamped best-effort. A lost key cannot be recovered — revoke it and create a new one. **API keys are n8n-only by backend design** (`resolveRestContext` resolves `nxt_live_` keys only for n8n; extending them to another platform needs a backend change) |
| **Webhooks** | **Dashboard → Developers → Webhooks** — manage webhook subscriptions/deliveries (same outbox as §5.1/§5.4). API reference: **Dashboard → Developers** (reference page; `developers/reference.ts`) |
| **Permissions / scopes** | `n8n.read` (GETs) / `n8n.write` (mutations). Rate limiting: **120/min per token / per grant, in-memory** — it is **not shared across Vercel instances** (a token landing on another instance gets a fresh budget). It is a brake against runaway loops, not a guaranteed quota |
| **How to test** | Create a key, then call a read endpoint with it (e.g. `GET /api/integrations/n8n/v1/leads`) and confirm a 200 + the key's `last_used_at` updates. Revoke the key and confirm the same call then returns 401 |
| **Platform approval** | None |
| **Status** | Works in code (n8n v1 routes present in the tree). **BLOCKED on you** for creating a key and pointing a client at it |

---

## Part 6 — CRM adapters (9)

**How these work (read first):** each adapter is **implemented, NOT
live-verified** — no live call has been made against a real account from here.
Credentials are stored **encrypted per workspace** in `integration_connections`
(migration 030). The stored connection is tried **first**; the env var (where
one exists) is only a server-side fallback. Add the credential in-app at
**Dashboard → Integrations → <provider>** (the Integration Center detail
page); the operator guide for each provider is
`docs/integrations/providers/crm-<provider>.md`.

**Testing honesty for this whole part:** there is **no Test Connection button**
for these adapters (`verify.ts` has no case for any of them — see
`docs/integrations/KNOWN_LIMITATIONS.md` §13), and the status service has no
per-provider rule for them (it returns "Unknown integration.", which the
display layer rewrites). So the test step for every provider below is: store
the credential, run a real operation (e.g. list/search or a single
create/update), and confirm the result in the provider's own dashboard. A
stored credential the provider rejects (401/403) means the key/token is
missing, revoked, or lacks access — replace it in the stored connection.
Sync-run skipped counts are stored (`integration_sync_jobs.skipped_count`,
migration 030) but **no UI page or API route lists sync jobs**, so you cannot
see them without querying the database directly.

**Stale-registry note:** the generic `crm` entry in the Integration Center
registry still says "no CRM adapter exists in the codebase". That is stale —
the nine adapters below are implemented in
`src/lib/integrations/providers/crm/` (see Appendix B).

| Provider | Credential (auth) | Env fallback | Where to obtain (repo wording) | Scopes / permissions | What the adapter does (implemented, NOT live-verified) |
| --- | --- | --- | --- | --- | --- |
| **HubSpot** | OAuth 2.0 access token **or** private-app access token (Bearer) | None — stored connection only | HubSpot → Private Apps / OAuth flow. Docs: https://developers.hubspot.com/docs/api/crm/contacts | Not documented in the repo — confirm in the vendor console | Contacts: list, search by email, create, update, batch create (CRM API v3) |
| **Salesforce** | OAuth 2.0 access token (Bearer) + per-org `instance_url` | None — stored connection only | Salesforce Connected App (OAuth web-server flow). Docs: https://developer.salesforce.com/docs/atlas.en-us.api_rest.meta/api_rest/intro_what_is_rest_api.htm | Not documented in the repo — confirm in the vendor console | Contacts: SOQL query, create, update via sObjects REST API v64.0 |
| **Pipedrive** | OAuth 2.0 access token (Bearer) | None — stored connection only | Pipedrive Developer Hub / OAuth app. Docs: https://developers.pipedrive.com/docs/api/v1/Persons | Not documented in the repo — confirm in the vendor console | Persons: list, search by term, create, update (API v1) |
| **Close** | API key (HTTP Basic Auth — key as username, empty password) | None — stored connection only | Close → Settings → API Keys. Docs: https://developer.close.com/api/overview | Not documented in the repo — confirm in the vendor console | Leads + nested contacts: list, create, update (API v1); notes via `POST /v1/activity/note/`; status sync via lead-status lookup (`GET /lead_status/` then `PUT` lead) |
| **GoHighLevel** | Private Integration Token **or** OAuth access token (Bearer) **+ required `locationId`** (a token without its location cannot address the right account) | None — stored connection only | GoHighLevel sub-account API settings. Docs: https://marketplace.gohighlevel.com/docs/ | Not documented in the repo — confirm in the vendor console | Contacts: list, search, create, update (API v2, `Version: 2021-07-28` header); status sync via a NxtSend status tag on the contact. Notes and tag endpoints are **config-ready only** — the exact v2 paths were not verified against the official reference, so no request is sent |
| **Zoho CRM** | OAuth 2.0 access token (`Zoho-oauthtoken` header; refresh via accounts.zoho.com) | None — stored connection only | Zoho API Console. Docs: https://www.zoho.com/crm/developer/docs/api/v2/insert-records.html | Not documented in the repo — confirm in the vendor console | Leads: list, search by email criteria, create, update (CRM API v2) |
| **Attio** | Workspace access token (Bearer) | None — stored connection only | Attio → Settings → Developers. Docs: https://developers.attio.com/docs | Scopes are set at token creation — not named in the repo; confirm in the vendor console | People records: query, create, assert/upsert by email, update (API v2); notes via `POST /v2/notes`. Status sync **NOT implemented** (Attio people records have no standard status field; list-stage mapping is a follow-up) |
| **Breakcold** | API key (Bearer) | None — stored connection only | Breakcold API settings. Docs: https://docs.breakcold.com/api/overview | `records:read/write`, `notes:read/write` | Records: list/search, create, update (REST API v1, `objectTypeSlug` `'person'`); notes via `POST /records/{recordId}/notes`. Status sync **config-ready only** — the workspace's stage field slug must be configured first |
| **Monday.com** (CRM) | Personal API v2 token (raw `Authorization` header value — **no** `Bearer` prefix) | `MONDAY_API_TOKEN` | Monday.com → Administration → API (or Developers → My Access Tokens). Docs: https://developer.monday.com/api-reference/ | Not documented in the repo — confirm in the vendor console | Board items as leads: list via `items_page`, create via `create_item`, update via `change_multiple_column_values` (GraphQL API v2). Same token as the productivity Monday entry (§10) |

**Platform approval:** none of the nine requires a platform submission in the
repo's account — each is a standard API credential. (OAuth apps for HubSpot /
Salesforce / Pipedrive / Zoho may need their own vendor-side app setup; the
repo does not document those consoles' approval steps — confirm in the vendor
console.)

---

## Part 7 — Email-outreach adapters (10 + HotHawk)

Same storage, fallback and testing rules as Part 6 (stored connection first,
env fallback second; no Test Connection button for these adapters; run a real
operation to verify). Env fallback names and dashboard paths below are copied
from `.env.example` comments. "Endpoint verified" in the table means the
endpoint was verified against the provider's docs during implementation — **not**
that a live call was made.

| Provider | Credential (auth) | Env fallback | Where to obtain (repo wording) | What the adapter does (implemented, NOT live-verified) |
| --- | --- | --- | --- | --- |
| **Instantly** | API v2 key (Bearer) | `INSTANTLY_API_KEY` | Instantly → Settings → Integrations → API Keys, Version 2; **Growth plan or above**. Docs: https://developer.instantly.ai/ | List campaigns (`GET /campaigns`) — endpoint verified |
| **Smartlead** | API key — sent as the `api_key` **query parameter** on every request (Smartlead's only auth method; never sent as a header) | `SMARTLEAD_API_KEY` | Smartlead → Settings → API Keys. Docs: https://api.smartlead.ai/ | List campaigns (`GET /campaigns/`) — endpoint verified |
| **EmailBison** | API token (Bearer), scoped to the workspace where it was created | `EMAILBISON_API_KEY` | EmailBison → Settings > Developer API > New API Token. Docs: https://docs.emailbison.com/ | Connection test only (`GET /api/users`) — endpoint verified |
| **Masterinbox** | API key (per-account, named, revocable) | `MASTERINBOX_API_KEY` | Masterinbox → Settings > APIs > Create new key. Docs: https://masterinbox.com/api | Unified-inbox aggregator for replies from Instantly, Smartlead, EmailBison, Reply.io, Lemlist and others — **NxtSend does NOT send campaigns through Master Inbox**. ⚠️ Header scheme **not verified** — no live call is made until a read endpoint is verified; some endpoints are unverified against the live API |
| **SmartReach** | API key (`X-API-KEY` header) | `SMARTREACH_API_KEY` | SmartReach → Settings > Integrations > SmartReach API > Get API Key > Generate New API Key. Docs: https://help.smartreach.io/ | List campaigns + get one campaign (`GET /campaigns`, `GET /campaigns/{id}`) — endpoints verified |
| **Reply.io** | API key (`X-Api-Key` header; `Authorization: Bearer` also accepted) | `REPLY_API_KEY` | Reply.io → Settings > API Key (scoped per key). Docs: https://docs.reply.io | Upsert contacts (`POST /v1/people` — email is the unique identifier; `linkedInUrl` is a supported field) — endpoint verified |
| **Lemlist** | API key (HTTP Basic auth — empty username, key as password) | `LEMLIST_API_KEY` | Lemlist → Settings > Integrations > API Key. Docs: https://developer.lemlist.com/ | List campaigns (`GET /campaigns`) — endpoint verified |
| **Snov.io** | API User ID + API Secret (exchanged for a 1-hour Bearer token: `POST /v1/oauth/access_token`, `client_credentials` grant; token cached in memory, refreshed on expiry; the secret is stored as `extra.client_secret`, never as its own env var in code) | `SNOV_API_USER_ID`, `SNOV_API_SECRET` | Snov.io → Account > API. Docs: https://snov.io/api | OAuth token exchange — endpoint verified. (The enrichment Snov entry uses a **distinct** `SNOV_CLIENT_ID` / `SNOV_CLIENT_SECRET` pair — §8) |
| **Mailshake** | API key (HTTP Basic auth — key as username) | `MAILSHAKE_API_KEY` | Mailshake → Extensions > API > Create API Key. Docs: https://api-docs.mailshake.com/ | Connection test (`GET /me`) — endpoint verified |
| **Woodpecker** | API key (`x-api-key` header), user-specific | `WOODPECKER_API_KEY` | Woodpecker → Marketplace > Integrations > API keys > Create a key. Docs: https://developers.woodpecker.co/ | Connection test (`GET /v1/me`) — endpoint verified |
| **HotHawk** | API key (`Authorization: Bearer`) | `HOTHAWK_API_KEY` | https://hothawk.ai/developers. Docs: https://hothawk.ai/developers | Cold-email campaigns with CRM lead import: list campaigns + campaign leads (`GET /v1/campaigns`, `GET /v1/campaigns/{id}/leads`), list CRM leads/lists, create/update one lead. ⚠️ Campaign enrolment + campaign creation request bodies are **unverified** (config-ready, no call made). HotHawk's `/linkedin/*` endpoints are **deliberately not wired** — no LinkedIn send |

**Platform approval:** none of these requires a platform submission in the
repo's account — standard API keys (Instantly V2 keys need a Growth plan or
above).

---

## Part 8 — Enrichment + email verification

Same storage, fallback and testing rules as Part 6 (stored connection first,
env fallback second; no Test Connection button; run a real operation to
verify). The shared resolver is
`src/lib/integrations/providers/enrichment/common.ts`
(`resolveProviderApiKey`); configs live in
`src/lib/integrations/providers/enrichment/*/config.ts`,
`category-j/*/config.ts` and `verification/*/config.ts`.

### 8.1 Lead enrichment (13 usable + 3 blocked)

| Provider | Credential (auth) | Env fallback | Where to obtain (repo wording) | What the adapter does (implemented, NOT live-verified) |
| --- | --- | --- | --- | --- |
| **Apollo.io** | API key (`x-api-key` header) | `APOLLO_API_KEY` | https://docs.apollo.io/ | Enrich one person by email, name + employer, or LinkedIn URL; contact search (`POST /api/v1/contacts/search`, up to 5,000 rows/page); person enrichment from LinkedIn URL / work email / name + company; company search + lookup by domain/name |
| **Hunter.io** | API key (shared with the Hunter Email Verifier, §8.2) | `HUNTER_API_KEY` | https://hunter.io/api-documentation | Domain search (all emails at a company) |
| **ZoomInfo** | OAuth client credentials (access token for the legacy Enterprise API paths) | `ZOOMINFO_CLIENT_ID`, `ZOOMINFO_CLIENT_SECRET`, `ZOOMINFO_ACCESS_TOKEN` | ZoomInfo admin → API access. Docs: https://docs.gtm.ai/docs/overview | Contact enrichment (legacy Enterprise API paths; **GTM API paths unverified**) |
| **ContactOut** | API key | `CONTACTOUT_API_KEY` | https://contactout.com/api_docs/ | Enrich a person from a LinkedIn profile URL |
| **SalesQL** | API key (Bearer) | `SALESQL_API_KEY` | https://salesql.com/api | Enrich a person by LinkedIn URL, email, or name + company |
| **Snov.io** (enrichment) | OAuth client credentials (**distinct** from the outreach `SNOV_API_USER_ID` / `SNOV_API_SECRET` pair in §7) | `SNOV_CLIENT_ID`, `SNOV_CLIENT_SECRET` | https://snov.io/api | Enrichment via the Snov OAuth client |
| **Dropcontact** | API key | `DROPCONTACT_API_KEY` | https://developer.dropcontact.com/ | Batch person enrichment (up to 250 contacts per batch, async) |
| **Clay** | API key | `CLAY_API_KEY` | https://developers.clay.com | Run an operator-configured enrichment routine (1–100 items inline) |
| **Apify** | API token | `APIFY_TOKEN` | https://docs.apify.com/api/v2 | Run an operator-chosen Store Actor (async run + dataset read) |
| **RB2B** | Webhook secret | `RB2B_WEBHOOK_SECRET` | RB2B webhook settings. Docs: https://support.rb2b.com/ | ⚠️ **Webhook-only visitor identification (no pull API), US traffic only — and no inbound receiver route exists yet, so no visitor data can arrive today.** A signed inbound webhook route still has to be built; storing the secret alone connects nothing |
| **GetLeads** | API key (`Authorization: Bearer <keyId>_<secret>` or `X-API-Key`) | `GETLEADS_API_KEY` | https://www.getleads.io/docs/ | Search and enrich contacts and companies. ⚠️ Fair-use response shape unread — credit-balance calls return null. No operator guide exists yet under `docs/integrations/providers/` (setup steps reference official docs only) |
| **Cornersight** | API key (`cs_` prefix, `X-API-Key` header) | `CORNERSIGHT_API_KEY` | https://app.cornersight.io/docs | Find leads from LinkedIn engagement (intent signals): list enriched leads (`GET /api/v1/leads`), per-person engagers, on-demand profile/company enrichment via async job. ⚠️ **Leads carry no email** — Cornersight does not sell emails; use your own email finder. No operator guide exists yet (official docs only) |
| **Persana AI** | API key | `PERSANA_API_KEY` | https://persana.ai/full-contact-api | ⚠️ **Config-ready only — no public API reference found; endpoints unverified. Do not rely on it; the registry says do not enter credentials for it** (see the checklist contradiction in Appendix B) |
| **Factors.ai** | API key | `FACTORS_API_KEY` | https://help.factors.ai/en/ | ⚠️ **Config-ready only — the Factors API reference was not verified; endpoints unverified. Do not rely on it; the registry says do not enter credentials for it** (see Appendix B) |

**Blocked — do not obtain credentials for these (adapters refuse every
operation):**

| Provider | Reason |
| --- | --- |
| **Clearbit** | Standalone API deprecated after the HubSpot acquisition; enrichment now only inside paid HubSpot (Breeze Intelligence). There is no working connection to offer |
| **Trigify** | **Shut down 22 October 2026** — API and signal collection stopped |
| **Weezly** | No public developer API found — not implemented |

### 8.2 Email verification (5 — one key shared)

| Provider | Credential (auth) | Env fallback | Where to obtain (repo wording) | What the adapter does |
| --- | --- | --- | --- | --- |
| **MillionVerifier** | API key | `MILLIONVERIFIER_API_KEY` | https://developer.millionverifier.com | Single email verification |
| **ZeroBounce** | API key | `ZEROBOUNCE_API_KEY` | https://www.zerobounce.net/docs/email-validation-api-quickstart/v2-validate-emails | Single email verification |
| **NeverBounce** | API key | `NEVERBOUNCE_API_KEY` | https://developers.neverbounce.com/v4.0/ | Single email verification |
| **Bouncer** | API key | `BOUNCER_API_KEY` | https://www.usebouncer.com/api-documentation/ | Single email verification |
| **Hunter Email Verifier** | API key — **the same `HUNTER_API_KEY` as Hunter.io enrichment (§8.1); one key, both providers** | `HUNTER_API_KEY` (defined in §8.1, not repeated) | https://hunter.io/api-documentation | Single email verification |

**Stale-registry note:** the generic `email-verification` entry in the
Integration Center registry still says "no email-verification provider
adapter exists in the codebase". That is stale — the five adapters above are
implemented in `src/lib/integrations/providers/verification/` (see
Appendix B). Note the CSV importer itself validates address **format** and
duplicates only — it does not claim deliverability; leads are never labelled
"verified" by the current system.

**Platform approval:** none of the enrichment/verification providers requires
a platform submission in the repo's account — standard API keys / OAuth
clients.

---

## Part 9 — Communication (5)

Same storage, fallback and testing rules as Part 6 (stored connection first,
env fallback second; no Test Connection button; run a real operation — e.g.
send a test alert — to verify). Webhook URLs are secrets (the URL itself is
the credential) — never paste a real webhook URL into a shared file. Target
settings (channel ID, phone-number ID, template name, chat ID, …) are
stored-connection settings, not environment variables.

| Provider | Credential (auth) | Env fallback | Where to obtain (repo wording) | Scopes / notes | What the adapter does |
| --- | --- | --- | --- | --- | --- |
| **Slack** | Bot token (`xoxb-…`) **or** incoming-webhook URL | `SLACK_BOT_TOKEN`, `SLACK_WEBHOOK_URL` | Slack API → create an app (bot token) or an incoming webhook for the target channel | Bot token needs `chat:write` for `chat.postMessage` delivery when no webhook is stored. The registry describes Slack auth as OAuth 2.0 with tokens stored encrypted — the env fallback is the webhook URL or bot token | Send NxtSend alerts (new lead, new reply, interested lead, campaign status, daily report, sync error) to a Slack channel. Docs: https://docs.slack.dev/ |
| **Microsoft Teams** | Workflows webhook URL for the target channel | `TEAMS_WEBHOOK_URL` | Teams channel → Connectors / **Workflows** | ⚠️ The Office 365 Connector / incoming-webhook path is **deprecated** — new webhooks must be created as Workflows | Send NxtSend alerts to a Teams channel. Docs: https://learn.microsoft.com/en-us/microsoftteams/platform/webhooks-and-connectors/what-are-webhooks-and-connectors |
| **Discord** | Channel webhook URL (`https://discord.com/api/webhooks/<id>/<token>`) | `DISCORD_WEBHOOK_URL` | Discord channel → Integrations → Webhooks | One-way; no bot account needed | Send NxtSend alerts to a Discord channel (`POST /api/v10/webhooks/{id}/{token}`). Docs: https://discord.com/developers/docs/resources/webhook |
| **Telegram** | Bot token from @BotFather (no OAuth) | `TELEGRAM_BOT_TOKEN` | Telegram → @BotFather. Docs: https://core.telegram.org/bots/api | Bearer token; target chat/group/channel is a stored-connection setting | Send NxtSend alerts to a Telegram chat / group / channel (`POST /bot<token>/sendMessage`) |
| **WhatsApp Business Platform** | Permanent system-user access token | `WHATSAPP_ACCESS_TOKEN` | Meta for Developers → WhatsApp app. Docs: https://developers.facebook.com/docs/whatsapp/cloud-api | `whatsapp_business_messaging`. ⚠️ The temporary dashboard token lasts ~24 h and is **testing-only** — use a permanent system-user token for production. Phone-number ID + template name are stored-connection settings | Send NxtSend alerts via the **official Meta WhatsApp Business Cloud API only** (`POST /v21.0/{phone-number-id}/messages`) — no unofficial workarounds |

**Platform approval:** WhatsApp Business Platform requires Meta's WhatsApp
Business setup (app + phone number + message templates) — the repo does not
document Meta's approval steps for templates/numbers; confirm in the Meta for
Developers console. The other four need no platform submission.

---

## Part 10 — Productivity (12)

Same storage, fallback and testing rules as Part 6. Only the credential names
are env vars; target settings (base ID, table ID, board ID, list ID, project
key, team ID, database ID, spreadsheet ID, …) are stored-connection settings,
not environment variables.

### 10.1 Google Sheets / Drive / Calendar — one OAuth client, three scopes

These three reuse the **same** `GOOGLE_CLIENT_ID` + `GOOGLE_CLIENT_SECRET`
pair from the Gmail section (§2.1) — **no new variables**. The scopes
`https://www.googleapis.com/auth/spreadsheets`,
`https://www.googleapis.com/auth/drive.file` and
`https://www.googleapis.com/auth/calendar.events` are requested by the same
Google OAuth flow (`src/lib/oauth/config.ts` `GOOGLE_SCOPES`).

| Provider | Env vars | Where to add | What the adapter does | How to test |
| --- | --- | --- | --- | --- |
| **Google Sheets** | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` (shared with Gmail) | Dashboard → Integrations → **Google Sheets**; store the spreadsheet ID + range (e.g. `Leads!A1:H`) in the connection — the target spreadsheet ID (`GOOGLE_SHEETS_SPREADSHEET_ID` in the adapter config) is a stored-connection setting, **not** an env var | Export leads to a sheet (`values.append`) and import leads from a sheet (`values.get`), with field mapping and email dedupe. Create a sheet with the header row: First Name, Last Name, Email, Company, Job Title, LinkedIn URL, Tags, Status. Share the sheet with the connected Google account (or create it in that account). Operator guide: `docs/integrations/providers/productivity-google-sheets.md`. Docs: https://developers.google.com/workspace/sheets/api | ⚠️ **Re-connect Google first** so the new spreadsheets scope is granted — a stored Gmail-only grant cannot call Sheets. Then export/import one lead and confirm it in the sheet |
| **Google Drive** | Same pair | Dashboard → Integrations → **Google Drive** | Create a NxtSend Leads spreadsheet file in Drive, list Drive files, import leads by exporting a sheet as CSV. Docs: https://developers.google.com/workspace/drive/api | Re-connect Google first (drive.file scope), then create/list one file |
| **Google Calendar** | Same pair | Dashboard → Integrations → **Google Calendar** | Schedule follow-up events for interested leads (`events.insert`) and list upcoming events, with the lead's details in the event description. Docs: https://developers.google.com/workspace/calendar/api | Re-connect Google first (calendar.events scope), then create one follow-up event |

### 10.2 The other nine

| Provider | Credential (auth) | Env fallback | Where to obtain (repo wording) | Scopes / notes | What the adapter does |
| --- | --- | --- | --- | --- | --- |
| **Airtable** | Personal access token | `AIRTABLE_PAT` | Airtable Developer Hub. Docs: https://airtable.com/developers/web/api/introduction | `data.records:read` + `data.records:write` on the target base. ⚠️ Legacy API keys were shut off 1 Feb 2024 — use a PAT | Export leads to a table (up to 10 records per request, chunked) and import records, with field mapping and email dedupe |
| **Notion** | Internal integration secret (`ntn_…` / `secret_…`) | `NOTION_TOKEN` | Notion → Settings → Connections (create the integration), then **share the target database with it**. Docs: https://developers.notion.com/reference/intro | Bearer + `Notion-Version` header; the database must be shared with the integration or every call fails | Export leads to a Notion database (create page, upsert by email) and import database rows, with field mapping and email dedupe |
| **Monday.com** (productivity) | API token (raw `Authorization` header value) | `MONDAY_API_TOKEN` (same token as the CRM Monday entry, §6) | Monday.com → avatar → Administration → API, or Developers → My Access Tokens. Docs: https://developer.monday.com/api-reference/ | Not documented in the repo — confirm in the vendor console | Board items as leads (same GraphQL API v2 surface as §6) |
| **Asana** | Personal access token (Developer Console → Personal access tokens) **or** OAuth access token | `ASANA_ACCESS_TOKEN` | Asana Developer Console. Docs: https://developers.asana.com/reference/rest-api-reference | Task creation requires the `tasks:write` scope | Create follow-up tasks from interested leads in an Asana project, and import tasks back to leads (best-effort: name + description lines the adapter wrote) |
| **Trello** | API key **+** API token (the key identifies the app; the token grants access to the account) | `TRELLO_API_KEY`, `TRELLO_TOKEN` | https://trello.com/app-key. Docs: https://developer.atlassian.com/cloud/trello/rest/ | Passed as query parameters | Create follow-up cards from interested leads on a Trello list, and import cards back to leads (best-effort) |
| **ClickUp** | Personal API token (`pk_…`) | `CLICKUP_API_TOKEN` | ClickUp → Settings → Apps → API Token. Docs: https://developer.clickup.com/reference | Bearer; one request per task (no bulk create endpoint) | Create follow-up tasks from interested leads in a ClickUp list, and import tasks back to leads (best-effort) |
| **Jira** | API token (Basic auth with the account email) | `JIRA_API_TOKEN` | Atlassian → Account → Security → API tokens. Docs: https://developer.atlassian.com/cloud/jira/platform/rest/v3/ | ⚠️ Passwords have not worked for Jira Cloud since 2019 — use the API token. **Jira Cloud only — Data Center is not covered** (it uses the v2 API) | Create follow-up issues from interested leads in a Jira Cloud project (ADF description) and import issues via JQL search, with field mapping |
| **Linear** | Personal API key (or an OAuth access token) | `LINEAR_API_KEY` | Linear → Settings → API. Docs: https://linear.app/developers | Not documented in the repo — confirm in the vendor console | Create follow-up issues from interested leads in a Linear team (`issueCreate`) and import issues, with field mapping |
| **Calendly** | OAuth access token **or** personal access token | `CALENDLY_ACCESS_TOKEN` | Calendly → Integrations → API & Webhooks. Docs: https://developer.calendly.com/api-docs | Not documented in the repo — confirm in the vendor console | List scheduled events and invitees, and generate a pre-filled scheduling link for a lead. ⚠️ Calendly API v2 **cannot create events directly** (booking happens on the scheduling link), so lead export is **NOT supported** |

**Platform approval:** none of these requires a platform submission in the
repo's account — standard tokens / OAuth clients (Asana/Calendly OAuth app
setup, where used, follows each vendor's own console flow — not documented in
the repo).

---

## Part 11 — LinkedIn: NOT SUPPORTED (do not try to connect it)

| Item | Detail |
| --- | --- |
| **Required credential** | None — there is nothing to connect to |
| **Env vars** | `LINKEDIN_CLIENT_ID`, `LINKEDIN_CLIENT_SECRET`, `LINKEDIN_REDIRECT_URI` (`https://nxtsend-seven.vercel.app/api/integrations/linkedin/callback`), `LINKEDIN_PROVIDER`, `LINKEDIN_PROVIDER_API_KEY` — **all RESERVED and inert**. Setting them connects **nothing**: the callback route does not exist yet, and no vendor adapter is implemented behind `src/lib/linkedin` (`LinkedInProviderAdapter`'s only implementation refuses honestly). Credentials alone never flip the status to Connected |
| **Where to obtain** | An **authorized LinkedIn outreach provider** (a LinkedIn partner API with its own compliance model) would have to be procured first — LinkedIn's own API does not support outreach automation, and NxtSend never scrapes, automates browsers, or collects passwords/cookies. Procurement is an owner decision; the repo names no vendor |
| **Where to add** | Nowhere — record the procured provider's name/key in `LINKEDIN_PROVIDER` / `LINKEDIN_PROVIDER_API_KEY` only so the future adapter knows which vendor to load |
| **Callback / redirect URL** | The planned callback path is `/api/integrations/linkedin/callback` on the app origin — **the route does not exist yet** |
| **Permissions / scopes** | None — the official LinkedIn API has **no invite/DM (connection-request / messaging) endpoint for standard developers**. There is no `.send` tier on any Zapier/n8n/Make/Pabbly/Albato/Activepieces scope, and no LinkedIn-send action, connection-request endpoint or DM endpoint on any platform, MCP server or REST route. `accepted` stays null |
| **How to test** | Nothing to test. LinkedIn campaigns and inbox threads run in **Demo Mode** (data labelled simulated); LinkedIn steps are held **BLOCKED** by the executor (migration 042) instead of being consumed as skipped; sending a LinkedIn reply is refused with an explicit "authorized integration required" state (HTTP 422). Inbox LinkedIn threads are readable demo data; the composer is disabled by design. Any LinkedIn status other than Demo Mode / Configuration Required would be fabricated — report it as a bug |
| **Platform approval** | N/A — no compliant LinkedIn automation API is integrated |
| **Status** | **BLOCKED — by design, until an authorized provider is procured AND its adapter is implemented.** Do not create LinkedIn OAuth credentials expecting them to work; do not paste a LinkedIn session cookie or password anywhere |

---

## Part 12 — Integration Hub vault + admin provider controls

### 12.1 Integration Hub (admin credential vault)

| Item | Detail |
| --- | --- |
| **Required credential** | `INTEGRATION_HUB_ENCRYPTION_KEY` (§0.5) — the vault does not work without it |
| **Env vars** | `INTEGRATION_HUB_ENCRYPTION_KEY` |
| **Where to add** | Vercel env vars, then redeploy; then use **Admin → Integrations → Integration Hub** (`/admin/integration-hub`). The Hub tracks external integrations (first: BizReviewRadar) and stores their credentials in an encrypted vault (`hub_credentials`, migration 016 — values exist **only** as AES-256-GCM ciphertext `value_enc`; no plaintext column exists). Hub records/checklists/documents still work without the key, but credential create/reveal/copy refuse with 503 (fail closed). Losing/rotating the key makes every stored Hub credential undecryptable — they must all be re-entered |
| **What you must enter manually** | The Hub seeds six BizReviewRadar records (the Muse connector `in_review`, the other five `configuring`), their checklists/documents and 8 Hub-global templates — all idempotent, with **no credentials and no test accounts**. Credentials and test accounts are entered manually by the owner in the Hub UI. See `SETUP.md` §16 |
| **How to test** | Open `/admin/integration-hub` as super admin, create a test Hub credential, reveal it once (strict-audited), and confirm it decrypts. While the key is unset/malformed the create/reveal/copy actions refuse with 503 |
| **Platform approval** | None |
| **Status** | Works in code. **BLOCKED on you** for the vault key + manual credential entry |

### 12.2 Admin provider disable flags (migration 038)

A platform super-admin can disable a provider (Admin monitoring pages, e.g.
`/admin/integrations/*`) without touching env vars or redeploying — new
connections/calls then refuse with an honest error. **Enforcement is partial:**
the flag is enforced on the **six REST automation platforms only**
(`resolveRestContext` → 503 `provider_disabled`). The connect flow for the
config-ready adapters is **not yet gated** — disabling one does not currently
block storing a credential for it. Admin monitoring shows API counts for the
60+ config-ready adapters as **null, not zero** — null means "no data", not
"no usage" (they write no audit rows). Also note: ChatGPT/Claude tool calls
are all recorded as `muse.tool.*` (shared MCP adapter) — **no per-client
audit split**; the audit log cannot attribute calls to ChatGPT vs Claude vs
Muse.

---

## Appendix A — Every environment variable (all 108, from `.env.example`)

Placeholders from `.env.example` are detected and treated as *not configured*.
Server-only vars must never be prefixed `NEXT_PUBLIC_`. Local dev: copy
`.env.example` to `.env.local` and never commit it.

| Variable | Required? | One-line purpose (from `.env.example` / code) |
| --- | --- | --- |
| `NEXT_PUBLIC_APP_URL` | Yes | Public base URL of the application (`https://nxtsend.com` in production) |
| `NODE_ENV` | — | `production` in production |
| `NEXT_PUBLIC_DEMO_MODE` | Optional | Force the Demo Mode banner ON even when Supabase is configured (banner override only — does not switch the data mode) |
| `NEXT_PUBLIC_SUPABASE_URL` | Yes (live) | Supabase project URL (public) |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Yes (live) | Supabase anon key (public, RLS-protected) |
| `SUPABASE_SERVICE_ROLE_KEY` | Yes (live) | Server-only service-role key — admin APIs, webhooks, jobs; bypasses RLS |
| `ADMIN_BOOTSTRAP_SECRET` | One-time | Promote the owner's account via `/api/admin/bootstrap`; **remove after use** |
| `RESEND_API_KEY` | For email | Resend sending key (server-only) |
| `EMAIL_FROM` | For email | Verified sender, e.g. `NxtSend <hello@yourdomain.com>` |
| `CONTACT_NOTIFICATION_EMAIL` | For contact notifications | Internal inbox receiving contact-form notification email |
| `RESEND_WEBHOOK_SECRET` | For email events | Svix signing secret for `/api/webhooks/resend`; while unset the route rejects events (503) |
| `EMAIL_REPLY_TO` | Optional | Reply-To for all outbound email — an address on your receiving domain |
| `UNSUBSCRIBE_SECRET` | Optional | HMAC secret signing one-click unsubscribe links; while unset derived from `SUPABASE_SERVICE_ROLE_KEY` |
| `GOOGLE_CLIENT_ID` | For Gmail/Sheets/Drive/Calendar | Google Cloud OAuth 2.0 Web client ID (server-only) |
| `GOOGLE_CLIENT_SECRET` | For Gmail/Sheets/Drive/Calendar | Google OAuth client secret (server-only) |
| `MICROSOFT_CLIENT_ID` | For Outlook | Azure Application (client) ID |
| `MICROSOFT_CLIENT_SECRET` | For Outlook | Azure client secret VALUE (server-only) |
| `TOKEN_ENCRYPTION_KEY` | For mailbox OAuth + OAuth server | AES-256-GCM key (base64 of 32 bytes) for the OAuth token vault + authorize-state signing |
| `INTEGRATION_HUB_ENCRYPTION_KEY` | For the Hub vault | Dedicated AES-256-GCM key (base64 of 32 bytes) for the Integration Hub credential vault |
| `STRIPE_SECRET_KEY` | For billing | Stripe secret key (server-only) |
| `STRIPE_WEBHOOK_SECRET` | For billing | Signing secret for `/api/webhooks/stripe`; while unset the route rejects events (503) |
| `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` | Optional | Stripe publishable key (public; reserved for future client-side Stripe.js use) |
| `STRIPE_PRICE_ID_STARTER` | For checkout | Stripe Price ID, Starter monthly |
| `STRIPE_PRICE_ID_STARTER_ANNUAL` | For checkout | Stripe Price ID, Starter annual |
| `STRIPE_PRICE_ID_GROWTH` | For checkout | Stripe Price ID, Growth monthly |
| `STRIPE_PRICE_ID_GROWTH_ANNUAL` | For checkout | Stripe Price ID, Growth annual |
| `STRIPE_PRICE_ID_AGENCY` | For checkout | Stripe Price ID, Agency monthly |
| `STRIPE_PRICE_ID_AGENCY_ANNUAL` | For checkout | Stripe Price ID, Agency annual |
| `NEXT_PUBLIC_META_PIXEL_ID` | Optional | Meta Pixel ID (numeric, public identifier) |
| `OPENAI_API_KEY` | Optional | AI drafting via OpenAI (server-only); also enables Whisper voice-note transcription |
| `OPENAI_MODEL` | Optional | Model override (default `gpt-4o-mini`) |
| `ANTHROPIC_API_KEY` | Optional | AI drafting via Claude (server-only) |
| `ANTHROPIC_MODEL` | Optional | Model override (default `claude-sonnet-4-5`) |
| `MODEL_API_KEY` | Optional | AI drafting via Meta Model API / Muse Spark (server-only) |
| `META_MODEL` | Optional | Model override (default `muse-spark-1.3`) |
| `CRON_SECRET` | For jobs | Bearer secret protecting `/api/jobs/run`; while unset the worker refuses (503) |
| `LINKEDIN_CLIENT_ID` | — (reserved) | Reserved — setting it connects nothing |
| `LINKEDIN_CLIENT_SECRET` | — (reserved) | Reserved — setting it connects nothing |
| `LINKEDIN_REDIRECT_URI` | — (reserved) | Reserved — the callback route does not exist yet |
| `LINKEDIN_PROVIDER` | — (reserved) | Reserved — name of a procured authorized LinkedIn provider (future adapter) |
| `LINKEDIN_PROVIDER_API_KEY` | — (reserved) | Reserved — that provider's API key (future adapter) |
| `MUSE_MCP_ENABLED` | Optional | `"false"` disables the Muse MCP surface (unset = enabled); does not gate OAuth routes |
| `MUSE_MCP_PUBLIC_URL` | Optional | Public origin advertised for the Muse surface when it differs from `NEXT_PUBLIC_APP_URL` |
| `CHATGPT_MCP_ENABLED` | Optional | `"false"` disables the ChatGPT MCP surface; unset falls back to `MUSE_MCP_ENABLED` |
| `CHATGPT_MCP_PUBLIC_URL` | Optional | Public origin for the ChatGPT surface (precedence: this, then `MUSE_MCP_PUBLIC_URL`, then `NEXT_PUBLIC_APP_URL`) |
| `CLAUDE_MCP_ENABLED` | Optional | `"false"` disables the Claude MCP surface; unset falls back to `MUSE_MCP_ENABLED` |
| `CLAUDE_MCP_PUBLIC_URL` | Optional | Public origin for the Claude surface (same precedence as ChatGPT) |
| `ZAPIER_ENABLED` | Optional | `"false"` disables the Zapier REST API surface (unset = enabled); does not gate OAuth routes |
| `ZAPIER_APP_BASE_URL` | Optional | Public origin advertised for the Zapier surface when it differs from `NEXT_PUBLIC_APP_URL` |
| `N8N_INTEGRATION_ENABLED` | Optional | `"false"` disables the n8n REST API surface (unset = enabled); does not gate OAuth routes |
| `N8N_API_BASE_URL` | Optional | Public origin advertised for the n8n surface when it differs from `NEXT_PUBLIC_APP_URL` |
| `MAKE_ENABLED` | Optional | `"false"` disables the Make REST API surface (unset = enabled) |
| `MAKE_API_BASE_URL` | Optional | Public origin advertised for the Make surface |
| `PABBLY_ENABLED` | Optional | `"false"` disables the Pabbly REST API surface (unset = enabled) |
| `PABBLY_API_BASE_URL` | Optional | Public origin advertised for the Pabbly surface |
| `ALBATO_ENABLED` | Optional | `"false"` disables the Albato REST API surface (unset = enabled) |
| `ALBATO_API_BASE_URL` | Optional | Public origin advertised for the Albato surface |
| `ACTIVEPIECES_ENABLED` | Optional | `"false"` disables the Activepieces REST API surface (unset = enabled) |
| `ACTIVEPIECES_API_BASE_URL` | Optional | Public origin advertised for the Activepieces surface |
| `EMAILBISON_API_KEY` | Optional | EmailBison API token (env fallback; stored connection tried first) |
| `INSTANTLY_API_KEY` | Optional | Instantly API v2 key (env fallback) |
| `LEMLIST_API_KEY` | Optional | Lemlist API key (env fallback) |
| `MAILSHAKE_API_KEY` | Optional | Mailshake API key (env fallback) |
| `MASTERINBOX_API_KEY` | Optional | Master Inbox API key (env fallback) |
| `REPLY_API_KEY` | Optional | Reply.io API key (env fallback) |
| `SMARTLEAD_API_KEY` | Optional | Smartlead API key (env fallback) |
| `SMARTREACH_API_KEY` | Optional | SmartReach REST API key (env fallback) |
| `SNOV_API_USER_ID` | Optional | Snov.io API User ID — outreach pair (env fallback) |
| `SNOV_API_SECRET` | Optional | Snov.io API Secret — outreach pair (env fallback) |
| `WOODPECKER_API_KEY` | Optional | Woodpecker API key (env fallback) |
| `HOTHAWK_API_KEY` | Optional | HotHawk API key (env fallback) |
| `APIFY_TOKEN` | Optional | Apify API token (env fallback) |
| `APOLLO_API_KEY` | Optional | Apollo.io API key (env fallback) |
| `CLAY_API_KEY` | Optional | Clay API key (env fallback) |
| `CONTACTOUT_API_KEY` | Optional | ContactOut API key (env fallback) |
| `DROPCONTACT_API_KEY` | Optional | Dropcontact API key (env fallback) |
| `FACTORS_API_KEY` | Optional | Factors.ai API key — config-ready only; endpoints unverified; registry says do not enter credentials |
| `HUNTER_API_KEY` | Optional | Hunter.io API key (env fallback; shared with Hunter Email Verifier) |
| `PERSANA_API_KEY` | Optional | Persana AI API key — config-ready only; no public API reference found; registry says do not enter credentials |
| `RB2B_WEBHOOK_SECRET` | Optional | RB2B webhook secret (env fallback; RB2B is webhook-only, US traffic only; no inbound receiver route exists yet) |
| `SALESQL_API_KEY` | Optional | SalesQL API key (env fallback) |
| `SNOV_CLIENT_ID` | Optional | Snov.io OAuth client ID — enrichment pair, distinct from the outreach pair (env fallback) |
| `SNOV_CLIENT_SECRET` | Optional | Snov.io OAuth client secret — enrichment pair (env fallback) |
| `ZOOMINFO_CLIENT_ID` | Optional | ZoomInfo OAuth client ID (env fallback) |
| `ZOOMINFO_CLIENT_SECRET` | Optional | ZoomInfo OAuth client secret (env fallback) |
| `ZOOMINFO_ACCESS_TOKEN` | Optional | ZoomInfo access token for legacy Enterprise API paths (env fallback) |
| `GETLEADS_API_KEY` | Optional | GetLeads API key (env fallback) |
| `CORNERSIGHT_API_KEY` | Optional | Cornersight API key, `cs_` prefix (env fallback) |
| `BOUNCER_API_KEY` | Optional | Bouncer API key (env fallback) |
| `MILLIONVERIFIER_API_KEY` | Optional | MillionVerifier API key (env fallback) |
| `NEVERBOUNCE_API_KEY` | Optional | NeverBounce API key (env fallback) |
| `ZEROBOUNCE_API_KEY` | Optional | ZeroBounce API key (env fallback) |
| `DISCORD_WEBHOOK_URL` | Optional | Discord channel webhook URL (env fallback; the URL itself is the credential) |
| `SLACK_WEBHOOK_URL` | Optional | Slack incoming-webhook URL (env fallback) |
| `SLACK_BOT_TOKEN` | Optional | Slack bot token `xoxb-…` (env fallback) |
| `TEAMS_WEBHOOK_URL` | Optional | Microsoft Teams Workflows webhook URL (env fallback) |
| `TELEGRAM_BOT_TOKEN` | Optional | Telegram bot token from @BotFather (env fallback) |
| `WHATSAPP_ACCESS_TOKEN` | Optional | WhatsApp Business Cloud API permanent system-user access token (env fallback) |
| `AIRTABLE_PAT` | Optional | Airtable personal access token (env fallback) |
| `ASANA_ACCESS_TOKEN` | Optional | Asana personal access token or OAuth access token (env fallback) |
| `CALENDLY_ACCESS_TOKEN` | Optional | Calendly OAuth access token or personal access token (env fallback) |
| `CLICKUP_API_TOKEN` | Optional | ClickUp personal API token `pk_…` (env fallback) |
| `JIRA_API_TOKEN` | Optional | Jira Cloud API token (env fallback; Basic auth with the account email) |
| `LINEAR_API_KEY` | Optional | Linear personal API key (env fallback) |
| `MONDAY_API_TOKEN` | Optional | Monday.com API token (env fallback; shared by the CRM and productivity Monday entries) |
| `NOTION_TOKEN` | Optional | Notion internal integration secret (env fallback) |
| `TRELLO_API_KEY` | Optional | Trello API key (env fallback) |
| `TRELLO_TOKEN` | Optional | Trello API token (env fallback) |

Deliberately **absent** from `.env.example` (do not invent them): `Clearbit`,
`Trigify` and `Weezly` credentials (blocked — §8.1); any
`*_OAUTH_CLIENT_SECRET` for Muse, ChatGPT, Claude, Zapier, n8n, Make, Pabbly,
Albato or Activepieces (clients register via DCR — §4/§5); `N8N_API_KEY`
(API keys are generated in-app — §5.5); `CHATGPT_OAUTH_CLIENT_SECRET` /
`CLAUDE_OAUTH_CLIENT_SECRET` (do not exist); `GOOGLE_SHEETS_SPREADSHEET_ID`
(a stored-connection setting, not an env var).

---

## Appendix B — Master go-live checklist, contradictions, and what could not be grounded

### B.1 Master checklist (owner order)

- [ ] Supabase project created; `NEXT_PUBLIC_SUPABASE_URL` / `NEXT_PUBLIC_SUPABASE_ANON_KEY` / `SUPABASE_SERVICE_ROLE_KEY` in Vercel; Site URL + Redirect URLs configured (§0.1)
- [ ] Migrations 001–021, then 022–031, 036, 038, 039, 040, 041, 042 applied in order in the SQL Editor (032–035 and 037 do not exist) (§0.2)
- [ ] `TOKEN_ENCRYPTION_KEY`, `INTEGRATION_HUB_ENCRYPTION_KEY`, `CRON_SECRET` generated and set (§0.5)
- [ ] "Continue with Google" second OAuth client created; Google provider enabled in Supabase (§0.3)
- [ ] Super admin bootstrapped with `ADMIN_BOOTSTRAP_SECRET`; secret **removed** afterwards (§0.4)
- [ ] Resend: API key + verified sending domain + `EMAIL_FROM`; webhook registered with all delivery events (+ `email.received` if receiving is configured); DNS (DKIM/SPF/DMARC) published; `EMAIL_REPLY_TO` on the receiving domain if you want inbox replies (§1.1)
- [ ] Stripe: keys + **confirmed pricing model** + six real Price IDs + webhook registered with the 8 handled events + Customer Portal enabled (§1.2 — the pricing-model decision is yours and is still open)
- [ ] Meta Pixel ID set (and a consent banner added if you want real traffic tracked) (§1.3)
- [ ] Cron smoke-tested with `CRON_SECRET` (§1.4)
- [ ] Gmail / Outlook OAuth clients created with exact redirect URIs; mailboxes connected in-app; Test Connection green (§2)
- [ ] AI drafting key(s) set if you want Draft with AI (§3)
- [ ] Muse/ChatGPT/Claude: Custom Connector / Developer Mode / custom-connector test done from the live deployment; submission decisions made (§4)
- [ ] Zapier: DCR done, app created in the developer dashboard, one live run per trigger/action/search (§5.1); n8n: node installed, credential tested, one live workflow run (§5.2); Make/Pabbly/Albato/Activepieces connected as needed (§5.3)
- [ ] n8n API key created in-app if using key auth (§5.5); outbound webhook receiver configured if used (§5.4)
- [ ] Per-workspace adapter credentials stored only for providers you actually use (§6–§10); each verified by a real operation in the provider's own dashboard
- [ ] LinkedIn left alone (§11)

### B.2 Contradictions found between repo docs — and what this guide did

1. **Cron time 06:00 vs 09:00 UTC.** `vercel.json` says `0 9 * * *`
   (09:00 UTC), and the registry + `docs/integrations/` (DEPLOYMENT,
   KNOWN_LIMITATIONS, WEBHOOK_DOCUMENTATION, INTEGRATION_INVENTORY) agree.
   But `.env.example` (Zapier, n8n and Make sections — 3 comments),
   `SETUP.md` §10, and the older `docs/audit/` reports still say the daily
   06:00 cron, and `docs/REPAIR_ISSUE_INVENTORY.md` records a decision to
   surface "next send at 06:00 UTC" in the UI. **This guide uses 09:00 UTC**
   (`vercel.json` is authoritative for what Vercel actually runs). The
   stale 06:00 mentions should be corrected in `.env.example`, `SETUP.md`
   and the repair inventory — not in this guide.
2. **Registry generic `crm` / `email-verification` entries say "no adapter
   exists".** The registry's `crm` and `email-verification` info entries
   claim no CRM adapter and no email-verification adapter exists, but the
   9 CRM adapters (`src/lib/integrations/providers/crm/`) and 5 verification
   adapters (`src/lib/integrations/providers/verification/`) are
   implemented. `KNOWN_LIMITATIONS.md` §13 confirms the generic entries
   remain as placeholders. **This guide follows the adapter code**, and
   flags the two registry entries as stale.
3. **Registry n8n entry says migration 028 + the v1 routes "had not
   landed".** The n8n registry `setupSteps`/`troubleshooting`/`notImplementedNote`
   state migration 028 and the v1 REST API / API-key routes had not landed
   "at the time of writing". In the current tree, `supabase/migrations/028_nxtsend_api_keys.sql`
   exists and `src/app/api/integrations/n8n/v1/*` routes are present.
   **This guide treats 028 as a migration to apply and the v1 API as
   implemented** (still not live-verified).
4. **Muse tool count: 18 vs 54.** `KNOWN_LIMITATIONS.md` §15 notes the
   provider registry says the Muse MCP server exposes 18 tools while the
   code serves the full 54-tool manifest on `/api/mcp` (36 Read, 14 Write,
   4 Sensitive write; the registry entry itself now derives the count from
   the manifest). **This guide uses 54** everywhere; any submission or
   scope work for Muse must account for the extra 36 tools already being
   served.
5. **Persana / Factors.ai — "verify first" vs "do not enter credentials".**
   `docs/integrations/CREDENTIAL_CHECKLIST.md` lists both as "Needed
   (stub — verify first)", but the registry and `.env.example` say both are
   config-ready stubs with no verified public API reference and that
   credentials should not be entered for them. **This guide follows the
   registry/`.env.example`** (do not rely on them; do not enter
   credentials until their APIs are verified).
6. **n8n node test count: 120/120 vs 126/126.** The registry's n8n entry
   says the community-node tests pass 120/120; `docs/n8n-integration/PUBLISHING.md`
   (coordinator pass 2026-11-18 ~19:07) says 126/126. **This guide reports
   both figures as stated and does not pick one** — re-run `npm test` in
   `integrations/n8n-nodes-nxtsend/` before publishing and use the fresh
   number.
7. **`SETUP.md` §4 env table is incomplete.** It omits the Muse/ChatGPT/
   Claude/Zapier/n8n/Make/Pabbly/Albato/Activepieces `*_ENABLED` /
   `*_PUBLIC_URL` / `*_API_BASE_URL` vars and all of the adapter env
   fallbacks (§6–§10). **This guide's Appendix A covers all 108 vars from
   `.env.example`** instead. `SETUP.md` §2's migration table also stops at
   020; migrations 021–042 exist (§0.2).
8. **Deployment-lag note (dated 2026-11-18).** `KNOWN_LIMITATIONS.md` §2
   records the live site then serving a pre-n8n build (n8n endpoints 404)
   and tells the owner to check Vercel → Deployments. That is a dated
   observation, not a current claim — **re-check the live deployment before
   acting on it**.

### B.3 What this guide could NOT ground (needs owner confirmation)

- **Vendor console URLs for most stored-credential providers.** The repo
  gives documentation URLs (`docsUrl` per registry entry) and dashboard
  paths in words (e.g. "HubSpot → Private Apps"), not console deep links.
  This guide uses those words verbatim and never guesses a URL. Where a
  URL is shown, it is copied from the repo.
- **Scopes for many stored-credential providers.** The repo names scopes
  only for Google, Microsoft Graph, Breakcold, Airtable, Asana, Slack
  (bot token), WhatsApp and Snov. For HubSpot, Salesforce, Pipedrive,
  Zoho, Attio, Monday, Linear, Calendly, ClickUp, Notion, Trello, Jira
  (beyond Basic auth) and the enrichment/verification providers, the
  guide says "Not documented in the repo — confirm in the vendor console".
- **Stripe annual amounts.** The in-code catalog fixes monthly prices
  ($49/$149/$299); annual prices are the owner's decision and no Price
  IDs exist yet (§1.2).
- **Claude `claude.com` redirect URI.** Allowlisted in code but **not
  confirmed in the official doc fetched 2026-11-16** (§4.3) — remove it if
  Claude never sends it.
- **Meta Model API key-issuing path.** Secondary-sourced only (§3) —
  confirm in Meta's developer documentation; the Test Connection result is
  the first primary confirmation.
- **Muse submission requirements.** `platform.muse.ai/docs` was not
  fetchable from this environment (§4.1) — re-check live before
  submitting.
- **WhatsApp template/number approval, Stripe account activation, Google
  Gmail-scope verification, and the OAuth-app setup flows inside
  HubSpot/Salesforce/Pipedrive/Zoho/Asana/Calendly consoles.** None is
  documented in the repo; each follows the vendor's own current process.
- **Whether the live deployment currently serves the post-repair build.**
  The 2026-11-18 deployment-lag note (§B.2.8) is stale-dated; the owner
  should confirm in Vercel → Deployments that the deployed build includes
  the repair changes before running any live verification.

### B.4 Sources used

`.env.example` (108 vars, verified by count — no duplicates);
`src/lib/integrations-center/registry.ts` (**83 entries**);
`SETUP.md` (§1–§17 + appendix); `docs/integrations/` (README,
INTEGRATION_INVENTORY, PROVIDER_SETUP, OAUTH_SETUP, API_DOCUMENTATION,
WEBHOOK_DOCUMENTATION, DEVELOPER_GUIDE, TESTING_REPORT, SECURITY,
DEPLOYMENT, CREDENTIAL_CHECKLIST, KNOWN_LIMITATIONS, plus the 63 operator
guides under `docs/integrations/providers/`); `docs/muse-integration/`,
`docs/chatgpt-integration/`, `docs/claude-integration/`,
`docs/zapier-integration/`, `docs/n8n-integration/` (OAUTH_SETUP / SETUP /
submission / publishing docs in each); `supabase/migrations/`
(022–031, 036, 038–042 headers read directly); `vercel.json`
(cron `0 9 * * *` → `/api/jobs/run`); `src/lib/billing/plans.ts`
(flat $49/$149/$299 catalog + unreconciled per-seat marketing model);
`src/lib/oauth/config.ts` (`GOOGLE_SCOPES`).

*Guide scope: 83 Integration Center entries, plus Supabase Auth Google
sign-in, the Integration Hub vault, the developer platform, and the admin
bootstrap — 108 env vars, 21 migrations (022–031, 036, 038–042) and 3
provider-blocked entries (Clearbit, Trigify, Weezly) covered. No credential,
URL, scope or Price ID in this guide was invented; anything not found in the
repo is marked as needing owner confirmation.*
