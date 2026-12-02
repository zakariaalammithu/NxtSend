# NxtSend — LinkedIn Automation Gap Analysis

**Audited commit:** `3a39839` — 2026-12-02.
**Status taxonomy for LinkedIn methods:** OFFICIALLY SUPPORTED / RESTRICTED / UNAVAILABLE / RISKY (per the task), plus the audit taxonomy (PASS / PARTIAL / FAIL / MISSING / NOT TESTABLE / BLOCKED) for the NxtSend implementation itself.

## 1. The core fact

**LinkedIn automation in NxtSend is entirely non-functional by design.** Four independent worker audits and a coordinator re-verification agree:

- `createLinkedInAdapter()` always returns `NotConfiguredLinkedInAdapter` — `src/lib/linkedin/index.ts:40-42` (header comment: "The active LinkedIn adapter. Always the NotConfigured implementation in this build").
- The executor records every LinkedIn step `skipped` and then advances the enrollment, permanently consuming the step — `src/lib/executor/core.ts:384-396, 596-610` (line 605: `details: "Step ${step.step_order} (${step.step_type}) ... skipped: no authorized LinkedIn provider."`).
- No LinkedIn OAuth flow, callback, or vendor adapter exists anywhere in the tree. OAuth connections enumerate only google/microsoft (migration `014_oauth_connections.sql`).
- LinkedIn inbox replies are refused with HTTP 422 `linkedin_unavailable`.
- There is no browser-automation code or dependency anywhere in the tree (verified by the security worker — compliant by absence).
- Skipped LinkedIn steps wrongly consume warm-up/safety budgets, and the live warm-up/safety counters count only `status='sent'`, which can never occur for LinkedIn — so the gates are vacuous in production.

**Consequence:** a customer who buys NxtSend for LinkedIn outreach gets zero LinkedIn actions. Campaigns containing LinkedIn steps silently burn through their steps as "skipped" while the UI reports progress.

## 2. What the official LinkedIn API actually allows

Researched from LinkedIn/Microsoft Learn public documentation, fetched 2026-12-02 (worker 3). This is the official basis for every classification below.

| Capability | Official availability (standard developers) | Classification |
|---|---|---|
| Read own profile (`profile`, `email` scopes) | Open permissions | OFFICIALLY SUPPORTED |
| Post / comment / like via `w_member_social` | Open permission; post, comment, like on behalf of the member | OFFICIALLY SUPPORTED |
| Send a connection invitation (`POST /v2/invitations`) | Closed Compliance programme — "Closed… may not be requested" | UNAVAILABLE |
| Send a direct message (`POST /v2/messages`) | Closed Compliance programme — "Closed… may not be requested" | UNAVAILABLE |
| Read inbox / messages | No endpoint for standard developers | UNAVAILABLE |
| Profile visits / follows | No endpoint for standard developers | UNAVAILABLE |
| Endorsements | No endpoint for standard developers | UNAVAILABLE |
| Sales Navigator search / lead lists | No public API for standard developers (partner programme only) | RESTRICTED |
| InMails | No API for standard developers | UNAVAILABLE |
| Event participant lists / group members | No API for standard developers | UNAVAILABLE |
| Automated / bulk actions of any kind | Prohibited by LinkedIn ToS and User Agreement; enforced by anti-abuse systems | RISKY (policy + account safety) |

**Key correction to the codebase's own stated forward path:** the code comments say the path forward is to "procure a LinkedIn-approved outreach provider". Worker 3 found **no basis in LinkedIn's published programmes** for such a provider for invites/DMs. Any vendor claiming to offer automated LinkedIn invites/DMs is doing so outside the official API — i.e. via browser automation or credential-based access — which carries ToS-violation and account-ban risk. This is a business/legal decision, not an engineering task, and no user choice is recorded (the direction decision — compliant-only scope vs email-live-first vs knowingly accepting ToS/ban risk — is still open).

## 3. Feature-by-feature gap table

| # | Required LinkedIn feature | NxtSend status | Official LinkedIn status | Evidence (code) | Technical requirements to deliver |
|---|---|---|---|---|---|
| 1 | Connect LinkedIn account (OAuth) | MISSING | OFFICIALLY SUPPORTED (profile/email scopes only — sign-in, not outreach) | No LinkedIn OAuth route/callback; migration 014 lists google/microsoft only | Sign-in-with-LinkedIn only; cannot authorise outreach |
| 2 | Session / expiry / re-auth | MISSING | OFFICIALLY SUPPORTED (standard OAuth refresh) | No session storage for LinkedIn | Token store + refresh (only meaningful for sign-in scope) |
| 3 | Account health / verification | MISSING | PARTIAL (profile read only) | No health check; migration 013 covers other providers | Profile-read probe only |
| 4 | Connection invitation (send) | MISSING | UNAVAILABLE | Executor skips; `src/lib/executor/core.ts:596-610` | No official path. Options: (a) do not offer; (b) vendor/browser automation = RISKY, ToS violation, ban risk |
| 5 | Invitation tracking / acceptance | MISSING | UNAVAILABLE | No data source | As #4 |
| 6 | Invitation failure handling / dedupe / cancellation | MISSING | UNAVAILABLE | No data source | As #4 |
| 7 | First message (DM) | MISSING | UNAVAILABLE | Executor skips | As #4 |
| 8 | Follow-up messages | MISSING | UNAVAILABLE | Executor skips | As #4 |
| 9 | Reply detection (LinkedIn) | MISSING | UNAVAILABLE | No inbox read endpoint | As #4 |
| 10 | Message history (LinkedIn) | MISSING | UNAVAILABLE | Inbox refuses 422 `linkedin_unavailable` | As #4 |
| 11 | Profile visits | MISSING | UNAVAILABLE | Not implemented | No official path; browser automation = RISKY |
| 12 | Follows | MISSING | UNAVAILABLE | Not implemented | As #11 |
| 13 | Endorsements | MISSING | UNAVAILABLE | Not implemented; sold on pricing page | As #11 |
| 14 | Post like | MISSING | OFFICIALLY SUPPORTED (`w_member_social`) | **Unimplemented despite being officially supported** | Implement `POST /v2/shares` likes via `w_member_social`; member OAuth; rate-limit aware |
| 15 | Post comment | MISSING | OFFICIALLY SUPPORTED (`w_member_social`) | **Unimplemented despite being officially supported** | Implement comments via `w_member_social` |
| 16 | Post (share) | MISSING | OFFICIALLY SUPPORTED (`w_member_social`) | Unimplemented | Implement shares via `w_member_social` |
| 17 | Reactions (love/insightful/funny/celebrate/support) | MISSING | OFFICIALLY SUPPORTED (`w_member_social`) | Sold on pricing page; unimplemented | Reaction types via `w_member_social` |
| 18 | Sales Navigator search | MISSING | RESTRICTED (partner programme only) | No integration; sold on pricing page | LinkedIn partner application (no guarantee) or remove claim |
| 19 | Standard LinkedIn search / search-URL import | MISSING | RESTRICTED / UNAVAILABLE | No integration; sold on pricing page | No official bulk-search API; remove claim or use manual CSV |
| 20 | Lead discovery / enrichment from LinkedIn | MISSING | RESTRICTED | No integration | Partner programme or third-party enrichment vendors (not LinkedIn-native) |
| 21 | InMails | MISSING | UNAVAILABLE | Sold on pricing page; unimplemented | No official path |
| 22 | Event participant lists | MISSING | UNAVAILABLE | Sold on pricing page; unimplemented | No official path |
| 23 | Group member lists | MISSING | UNAVAILABLE | Sold on pricing page; unimplemented | No official path |
| 24 | 1st-degree connection filtering | MISSING | UNAVAILABLE | Sold on pricing page; unimplemented | Requires connection data LinkedIn does not expose |
| 25 | Rented profiles / avatars | MISSING | RISKY | Sold ($387/profile/mo); no inventory/provisioning in code | Renting LinkedIn profiles violates LinkedIn ToS (account sharing / misrepresentation); legal review required before any implementation |
| 26 | Proxies / region-matched IPs | MISSING | RISKY | Sold on pricing page; no proxy config in code | Proxy use to mask automation is an anti-abuse evasion signal; account safety risk |
| 27 | Voice / video messages (LinkedIn) | MISSING | UNAVAILABLE | Voice notes exist only as email attachments | No official path |
| 28 | Warm-up / safety caps (LinkedIn) | FAIL | N/A (product-side) | Gates vacuous — counters count only `status='sent'`, never occurring | Real counters tied to real sends; daily/weekly caps per account |
| 29 | Working hours / timezone-aware LinkedIn sending | PARTIAL | N/A (product-side) | UTC-only working hours; no workspace timezone | Timezone-aware scheduler (see `FEATURE_INVENTORY.md` §2) |
| 30 | Account limits (200 invites/week etc.) | MISSING | N/A (product-side) | Limits sold on pricing page; nothing enforces them | Per-account counters — only meaningful once a send path exists |

## 4. What NxtSend *can* honestly do on LinkedIn today

Exactly one thing, and it is not built yet:

- **Like / comment / react / post via `w_member_social`** — officially supported, member-authorised, no closed programme. This is the only LinkedIn automation NxtSend can offer without a policy violation. It is currently MISSING too, but it is implementable: member OAuth with `w_member_social`, `ugcPosts`/shares endpoints, per-account rate limits, and honest UI labelling.

Everything else on the pricing page (invites, DMs, Sales Navigator, InMails, visits, follows, endorsements, events, groups, rented profiles, proxies) has **no officially supported implementation path for a standard developer**.

## 5. Safer, compliant alternatives (per the task — never recommend bypassing LinkedIn security)

1. **Email-first positioning (already partially real).** NxtSend's email sequences work. Sell the product as an email outreach + CRM-sync + developer-platform tool until/unless a LinkedIn path is authorised. Remove or clearly label LinkedIn features as "coming / not available".
2. **Manual LinkedIn workflow support.** Let users import LinkedIn search results / CSVs manually, track connection status they update themselves, and use NxtSend for email follow-up and inbox organisation. No automation, no ToS risk.
3. **`w_member_social` engagement.** Implement likes/comments/reactions/posts only (see §4). Market it as "LinkedIn engagement", never as "LinkedIn automation / outreach".
4. **Official partner programmes.** Apply for LinkedIn's partner programmes (Sales Navigator / Marketing) if the business wants search or advertising data. Note: partnership does not grant invite/DM automation, and approval is not guaranteed.
5. **Do NOT:** use browser automation (headless Chrome / Playwright against linkedin.com), credential-based login automation, unofficial APIs, or residential proxies to mask automation. All violate LinkedIn's ToS, risk permanent account bans for the *customer's* LinkedIn accounts (not just NxtSend's), and would expose NxtSend to legal and reputational risk. The repo currently contains no such code — keep it that way.
6. **Fix the silent-skip harm now (P0, no provider needed).** Until a send path exists, LinkedIn steps must NOT be silently consumed: either block campaign launch when a sequence contains LinkedIn steps with no provider, or record them as `blocked` (not `skipped`) without advancing the enrollment and without consuming warm-up/safety budgets.

## 6. Marketing vs reality (live pages fetched 2026-12-02)

| Marketing claim (live) | Reality in code |
|---|---|
| Homepage: "Run inbound and outbound campaigns", "Send from multiple profiles", "Reply from one inbox" | Outbound LinkedIn campaigns cannot send; inbox refuses LinkedIn replies (422) |
| Homepage: "Connect and manage accounts", "rented avatars … Delivered straight into your workspace" | No LinkedIn account connection exists; no avatar inventory/provisioning |
| Homepage: "AI personalisation", "Automatic translation", "Timezone-aware sending", "A/B testing" | AI personalisation at send time not implemented; translation not implemented; UTC-only; no A/B testing |
| Pricing: connection invitations 200/week, messaging requests 200/week, Sales Navigator, InMails, endorsements, voice/video, reactions, events, groups, 1st-degree filtering, proxies, warm-up, A/B testing, white-label | None delivered in code (see §3 rows 4–27, 30) |
| Pricing + homepage: "Free for 14 days" / "Free 14-day trial" | No trial implementation exists (see `FEATURE_INVENTORY.md` §9) |
| Pricing: "$49/seat", "Agency from $499/20 seats", "Avatar $387/mo" | In-app billing is flat $49/$149/$299; per-seat model unrepresentable |

**Recommendation:** correct the marketing pages before any further sales activity. The gap between the pricing page and the code is the single largest commercial risk in this audit.

## 7. Decision required (open, no user choice recorded)

The LinkedIn direction decision is still open:

- **(a) Compliant-only scope** — LinkedIn limited to `w_member_social` engagement + manual CSV workflows; product positioned as email-first. Lowest risk; honest; smallest LinkedIn feature set.
- **(b) Email-live-first** — ship email fully, defer LinkedIn until an authorised path exists; marketing corrected in the meantime.
- **(c) Knowingly accept ToS/ban risk** — pursue browser automation or a non-official vendor. The audit does not recommend this; if the user chooses it, it must be an explicit, recorded business decision with legal review, customer disclosure, and account-ban risk accepted in writing.

Until the user chooses, no LinkedIn implementation work should start — and the P0 fix in §5.6 (stop silently consuming skipped steps) should ship regardless.
