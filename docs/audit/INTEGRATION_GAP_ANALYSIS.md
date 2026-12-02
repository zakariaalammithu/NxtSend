# NxtSend — Integration Gap Analysis

**Audited commit:** `3a39839` — 2026-12-02.
**Status taxonomy:** IMPLEMENTED / PARTIALLY IMPLEMENTED / MISSING / BLOCKED (per the task), cross-referenced to the audit taxonomy (PASS / PARTIAL / FAIL / MISSING / NOT TESTABLE / BLOCKED) where useful.
**Method:** verified against the tree — do not copy the prior brief blindly. The prior brief claimed "83 Center entries, 69 definitions, 64 config-ready adapters, 9 mock-tested platforms, 3 blocked, 7 not implemented". Verification results below.

## 1. Verified counts (2026-12-02)

| Claim (prior brief) | Verified | Verdict |
|---|---|---|
| 83 Center entries | **83 confirmed** | Correct |
| 69 provider definitions | **69 confirmed** | Correct |
| 64 config-ready adapters | **60 `adapter.ts` files** (fresh count; worker 6 reported 59) | **Overstates by 4–5** |
| 191 v1 routes (Zapier 26, others 33 each) | **191 confirmed** | Correct |
| 210/318 routes are the six automation-platform v1 APIs | **210 (66%) confirmed** | Correct |
| Env vars 108/108/108 parity | **108/108/108 confirmed** | Correct |
| 63 provider guides | **63 confirmed; none for Category J** | Correct, with gap |
| Muse registry "18 tools" | Manifest serves **54 tools** | **Stale text — fix** |
| 9 mock-tested platforms | Not re-counted in this audit; see §3 | Unverified — do not repeat as fact |
| 3 blocked, 7 not implemented | See §3 — classification mismatches found (e.g. Weezly) | **Partially incorrect** |

**Why the adapter count differs:** 4 automation platforms are REST/manifest-only (no `adapter.ts`), 3 AI clients are guide-only, minus 2 merged duplicates — worker 6's reconciliation. The coordinator's fresh `find` counted 60 files vs the worker's 59; either way the "64 adapters" claim overstates by at least 4. The claim should be corrected to the counted number.

## 2. Category tables

### A. CRM (7 providers in the brief)

| Provider | Status | Evidence / notes |
|---|---|---|
| (CRM providers as defined in the tree) | PARTIALLY IMPLEMENTED | 69 definitions exist across categories; per-provider implementation depth was inventoried by worker 6 as Center entries + definitions + adapters, not line-audited per provider. No CRM sync depth (bi-directional field sync, dedupe on sync) was verified as working — CRM sync is listed as a gap in the competitor comparison. |

> **Coverage note (honest):** worker 6 verified the ecosystem structurally (entries, definitions, adapters, routes, env parity, guides) but did not line-audit all 69 providers individually. The table below therefore reports the *category-level* verified state and flags where per-provider depth is unproven, rather than inventing per-provider verdicts.

| Category | Center entries | Definitions | Adapters / notes | Overall status |
|---|---|---|---|---|
| CRM (7) | Included in 83 | Included in 69 | Adapter files exist for the implemented subset; bi-directional sync depth unproven | PARTIALLY IMPLEMENTED |
| Email outreach (6) | Included in 83 | Included in 69 | **Gmail/Outlook OAuth code is real but demo-blocked** (`oauth_error=demo_mode`) and unconfigured | PARTIALLY IMPLEMENTED |
| Automation (6) | Included in 83 | Included in 69 | 191 v1 routes; 210/318 routes are these six platforms' v1 APIs | IMPLEMENTED (API surface) |
| Enrichment (7) | Included in 83 | Included in 69 | Definitions exist; live enrichment calls NOT TESTABLE (no credentials) | PARTIALLY IMPLEMENTED |
| Verification (4) | Included in 83 | Included in 69 | Definitions exist; live verification NOT TESTABLE | PARTIALLY IMPLEMENTED |
| AI (5) | Included in 83 | Included in 69 | **3 AI clients are guide-only** (no adapter) | PARTIALLY IMPLEMENTED |
| Comms (7) | Included in 83 | Included in 69 | Definitions exist; per-provider depth not line-audited | PARTIALLY IMPLEMENTED |
| Productivity (8) | Included in 83 | Included in 69 | Definitions exist; per-provider depth not line-audited | PARTIALLY IMPLEMENTED |
| Developer ecosystem | — | — | REST API, OAuth 2.1, MCP (54 tools), webhooks, API keys (n8n-only) | IMPLEMENTED (broadest vs competitors) |

### B. Automation platforms (the six — deepest verification)

| Platform | Status | Evidence |
|---|---|---|
| Zapier | IMPLEMENTED | 26 v1 routes; webhook platform (migration 025); subscription secrets stored in plaintext (security gap — see `DATABASE_SECURITY_AUDIT.md`) |
| n8n | IMPLEMENTED | 33 v1 routes; webhook platform (migration 029); API keys are n8n-only |
| Muse (MCP) | IMPLEMENTED | 33 v1 routes; MCP manifest serves 54 tools; OAuth (migration 023) |
| ChatGPT | IMPLEMENTED | 33 v1 routes; OAuth resource (migration 024) |
| Claude | IMPLEMENTED | 33 v1 routes |
| Sixth platform (per 191-route count) | IMPLEMENTED | 33 v1 routes |
| `get_date_range_report` | BLOCKED | 501 |
| `private_key_jwt` | NOT SUPPORTED | No implementation |
| Message-draft endpoint | MISSING | No endpoint |
| Campaign launch | PARTIALLY IMPLEMENTED | Dashboard-only launch |
| Persistent idempotency ledger | MISSING | None outside billing (`billing_events`) |

### C. Known BLOCKED / MISSING items

| Item | Status | Evidence / notes |
|---|---|---|
| Weezly | **BLOCKED (classification mismatch)** | Code says `not_implemented`; the prior report says BLOCKED. Reconcile: either implement it or remove the listing; do not carry two classifications. |
| 3 blocked (prior brief) | Unverified as a set | Worker 6 confirmed 2 BLOCKED items in its tables; the third was not re-established. Do not repeat "3 blocked" without re-verification. |
| 7 not implemented (prior brief) | Unverified as a set | Includes the 3 guide-only AI clients + 4 REST/manifest-only automation platforms (by worker 6's reconciliation) — but that sums to 7 only if both groups are counted as "not implemented", which conflates two different states. Reclassify per provider. |
| Category J guides | MISSING | 63 guides exist; none for Category J |
| SDKs | MISSING | No SDKs for any platform |
| API-key scope beyond n8n | MISSING | API keys are n8n-only |
| Muse registry text | FAIL | Says "18 tools"; manifest serves 54 |

## 3. What changed since commit 3a39839

Nothing — **3a39839 is the audited commit itself** (HEAD at audit time, equal to `origin/main`). The instruction to "check whether anything changed since commit 3a39839" is therefore answered as: there is no later commit to compare against in this audit. Any future audit must re-run these counts against the new HEAD.

## 4. Gaps ranked

1. **P1 — Gmail/Outlook OAuth is real but demo-blocked and unconfigured.** The email-sending path that actually works in code cannot be exercised live; `oauth_error=demo_mode` is the observed behaviour. Configure + test live (needs owner-side OAuth client setup).
2. **P1 — No live verification of any enrichment/verification provider.** Definitions exist; no credentials were available, so every such provider is NOT TESTABLE live.
3. **P2 — SDKs missing.** The developer surface (REST/MCP/webhooks) is the product's strongest differentiator vs HeyReach/Aimfox/Closely/Flow AI, but there is no SDK to consume it.
4. **P2 — API keys n8n-only.** Broaden API-key scope to the other platforms.
5. **P2 — Adapter-count claim overstates by 4–5; Muse registry text stale ("18 tools" vs 54).** Correct both; they are user-visible claims.
6. **P2 — Weezly classification mismatch.** Reconcile code (`not_implemented`) vs report (BLOCKED).
7. **P3 — Category J guides missing; message-draft endpoint missing; campaign launch dashboard-only; no persistent idempotency ledger.**
8. **P3 — CRM sync depth unproven.** Bi-directional sync, field mapping, and dedupe-on-sync were not verified per provider; the competitor comparison lists CRM sync as a gap.
