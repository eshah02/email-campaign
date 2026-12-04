# Phase 7A — Custom Domain Configuration Audit

- **Date:** 2026-12-04
- **Code audited:** `main` at `1107441`, the code in production (Railway deployment `78b65684`).
- **Method:** read the code; ran the existing tests against throwaway local PostgreSQL databases; looked up public DNS for the one sending domain already named in the repository.
- **Not done:** no production records, settings, DNS or provider configuration were changed; no email was sent.

Companion documents:
- [campaign-sending-verification.md](campaign-sending-verification.md)
- [sending-security-review.md](sending-security-review.md)
- [known-issues-and-recommendations.md](known-issues-and-recommendations.md)

Status labels used throughout: **PASS**, **FAIL**, **PARTIALLY WORKING**, **NOT TESTED**, **BLOCKED**. "Tested" means exercised by a test that ran during this audit, unless the row says otherwise.

---

## 1. Existing implementation overview

There is **one** domain system, and Phase 7A builds nothing new. It has two entry points that share the `SendingDomain` table.

| Part | Files | What it does |
|---|---|---|
| Domain API | `backend/src/sending/sending.controller.ts:18-27` | Plain registration `POST /workspaces/:w/sending/domains`; guided onboarding `POST …/sending/onboarding`, then `…/onboarding/:id/check`; `POST …/domains/:id/verify`; `PATCH …/domains/:id` to enable or disable, rotate the challenge, or change the DKIM selector |
| Validation | `backend/src/sending/security.ts:12` (`domainName()`) | Lowercases, removes a trailing dot, converts international names to punycode, and rejects IP addresses, names without a dot and bad labels |
| Ownership proof | `sending-setup.service.ts:28-29` | TXT record `_campaignos.<domain>` = `campaignos-domain-verification=<random>`. Only a hash of the token is stored. |
| Provider records (Resend) | `domain-onboarding.service.ts:140-155`, `domain-onboarding-guidance.ts:21-24`, `managed-provider.ts` | Creates the domain in EmailGenZ's Resend account, reads back Resend's DKIM, SPF and return-path records, then provisions a key scoped to that domain, a relay and a signed webhook |
| DNS checks | `domain-dns.ts`, `domain-authentication.ts` | EmailGenZ's own resolver (Node, falling back to Google DNS-over-HTTPS) checks ownership, SPF, DKIM and DMARC. Resend checks its own records through `/verify`. |
| Eligibility | `sending.service.ts:83-95`, `domain-authentication.ts:37-56` | Decides whether a domain may send, at dispatch time **and before every message** |
| Sender addresses | `sending-setup.service.ts:52`, `sender-confirmation.ts`, `schema.prisma:439` | The sender address must be on a verified, enabled domain of the same workspace, and the mailbox must be confirmed |
| Frontend | `frontend/components/sending/domain-onboarding.tsx`, `sending-dashboard.tsx`, `domain-authentication-evidence.tsx` | Guided wizard, DNS record table with copy buttons, per-record status, a warning not to add a second SPF record, DMARC evidence |
| Docs | `DOMAIN-ONBOARDING-RELEASE.md`, `PROVIDER-DOMAIN-READINESS.md`, `MANAGED-DOMAIN-REUSE.md`, `FAILED-DOMAIN-RECONCILIATION.md` | Design and known limitations |

**EmailGenZ never writes to a customer's DNS.** There is no DNS-writing code, and records are shown for the customer to add themselves (`DOMAIN-ONBOARDING-RELEASE.md:15`).

**Production state** (read-only, from the 2026-12-01 backup manifest and the environment snapshot; no production queries were run for this audit):
- 4 `SendingDomain` rows, 3 `ManagedSendingDomain` rows, 2 sender addresses and 2 relays.
- `ENABLE_MANAGED_SENDING_ONBOARDING=true`.
- The Resend management key is set.
- Both sending holds are on: `CAMPAIGN_SENDING_SUSPENDED=true` and the database `PlatformSendingControl` global row with `suspended=true`.

## 2. Domain workflow verification

| # | Step | Result | Evidence |
|---|---|---|---|
| 1 | Add a new domain | **PASS** | `domain-onboarding-postgres` 26/26: start creates the reservation and the ownership challenge |
| 2 | Domain validation (syntax) | **PARTIALLY WORKING** | Syntax, IP and label checks exist in `security.ts:12`. **No test covers invalid syntax or international names.** Public suffixes (`co.uk`) and free-mail domains (`gmail.com`) are **not rejected** at entry; only the later ownership TXT check stops them. See K-D1. |
| 3 | Generate or retrieve DNS records | **PASS** (simulated provider) | `domain-onboarding-postgres` and `domain-onboarding.test` (record projection, receiving records removed). Uses a fake Resend server, not live Resend. |
| 4 | Show DNS instructions | **PASS** in the CI browser tests; **NOT TESTED** locally | `frontend/test/campaign-dispatch.spec.ts:74` ("guided domain onboarding" at 1440, 820 and 390 px) is in CI's dispatch Playwright config; I did not run it locally |
| 5 | Verify domain ownership | **PASS** | Ownership-required, rotated-challenge and missing-ownership cases in `domain-onboarding-postgres` (lines 33-36) |
| 6 | SPF check | **PARTIALLY WORKING** | Detects missing, multiple (conflicting) and malformed SPF, and more than 10 direct lookups (`domain-dns.ts:16-17`; `domain-authentication.test` line 14). **It does not expand nested includes** and does not confirm that Resend is authorised. For Resend domains, SPF on the return-path subdomain is verified by Resend, not by EmailGenZ. |
| 7 | DKIM check | **PARTIALLY WORKING** | Confirms a single valid key is published at `<selector>._domainkey` (RSA of at least 1024 bits, or ed25519). It does not prove messages are signed; Resend's verified status is relied on for that. |
| 8 | DMARC check | **PARTIALLY WORKING** | Requires exactly one valid record, with fallback to the parent domain (tested). `p=none` is accepted, and **alignment is never evaluated** (`messageAlignment: 'NOT_EVALUATED'`). |
| 9 | Propagation delays | **PASS** | Pending records trigger one `/verify` call and are treated as "not yet", not as failure (`domain-onboarding-postgres:36`). A DNS outage records INCONCLUSIVE (`domain-authentication.test`). |
| 10 | Retry verification | **PASS** | The user clicks Check again: limited to one per 15 s per domain, with a 120 s lease. Concurrency and leases are tested. **There is no automatic polling during setup.** Once a domain has queued or active work, it is re-checked automatically when the last check is over 45 minutes old. |
| 11 | Correct status shown | **PARTIALLY WORKING** | The onboarding states are mapped correctly. But `FAILED` exists in `SendingDomainStatus` and is **never written**, so a domain with wrong records stays `PENDING`. Re-enabling a disabled domain leaves it `SUSPENDED` until it is checked again (K-D3). |
| 12 | Eligible to send only when the checks pass | **PASS** | `problems()` requires: domain VERIFIED and not disabled; current ownership token; DNS checked within the last hour; DMARC published; relay allows the domain; relay tested within 24 h; mailbox confirmed. It runs at arming, preparation, each claim, and immediately before each message (`sending.service.ts:75-95, 118, 144, 166, 176`). Covered by `dispatch-activation-postgres` 11/11 and `sender-confirmation.test`. |

### Edge cases

| Case | Result | Evidence |
|---|---|---|
| Duplicate domain, same or another workspace | **PASS** (one owner across the platform) | `SendingDomain.domain` is unique; tested at `domain-onboarding-postgres:33`. The guided flow returns 409 "unavailable". The plain endpoint returns a generic 409 through Prisma P2002. |
| Squatting: an unverified reservation blocks the real owner | **FAIL** (known design limitation) | No expiry and no dispute path (`DOMAIN-ONBOARDING-RELEASE.md:31`). See K-D2. |
| Invalid domain | **PARTIALLY WORKING** | Rejected by code, but no test exists |
| Missing DNS records | **PASS** | MISSING states; ownership missing blocks provisioning |
| Conflicting SPF (two `v=spf1` records) | **PASS** | Reported as INVALID; tested; the UI warns not to add a second record |
| Existing DNS records overwritten | **PASS** (never happens) | No code writes to DNS |
| Adopting a domain that already exists in Resend | **PASS** | `managed-domain-discovery.test`: exact match only, refuses a domain claimed by another tenant. A race between inventory and creation is acknowledged in `MANAGED-DOMAIN-REUSE.md:29`. |

## 3. Live DNS observation (read-only public lookups, 2026-12-04)

The only sending domain named in the repository is `marketing.rootsmultimedia.com` (in docs and in `managed-domain-reconciliation.ts:11`). I looked it up through public resolvers 8.8.8.8 and 1.1.1.1.

| Record | Value found | Assessment |
|---|---|---|
| `_campaignos.marketing.rootsmultimedia.com` TXT | `campaignos-domain-verification=<present>` | Ownership proof published |
| `resend._domainkey.marketing.rootsmultimedia.com` TXT | `p=<216-character key>` (about RSA-1024) | DKIM key published. 1024-bit is the minimum EmailGenZ accepts; 2048-bit is recommended. |
| `send.marketing.rootsmultimedia.com` TXT | `v=spf1 ip4:… ip4:… ip4:…/24 ~all` | Return-path SPF published |
| `send.marketing.rootsmultimedia.com` MX | `feedback.forge.rmta.net` (priority 10) | Return-path / feedback MX published. **Not confirmed** to match what Resend lists for this domain, because I have no Resend access. |
| `_dmarc.marketing.rootsmultimedia.com` | none | Inherited from the parent domain |
| `_dmarc.rootsmultimedia.com` TXT | `v=DMARC1; p=none;` | DMARC exists in monitoring mode only. Gmail and Yahoo bulk-sender rules accept `p=none`. |
| `marketing.rootsmultimedia.com` TXT/MX | none | Expected with a separate return-path subdomain |

**Interpretation:** the published records *allow* DMARC to pass. DKIM `d=marketing.rootsmultimedia.com` and the return path `send.marketing.rootsmultimedia.com` both align with a From address at `marketing.rootsmultimedia.com` under relaxed alignment. **That is not proof.** No message from this domain was received and inspected during this audit (see the sending verification document, §4). Result: **PARTIALLY WORKING (records published; message authentication NOT TESTED)**.

## 4. Tests run during this audit

| Suite | In CI | Result |
|---|---|---|
| Backend unit tests (`npm test`, 304 tests, including domain-authentication, domain-onboarding, managed-domain-discovery, sender-confirmation, resend-campaign, dispatch-readiness, sending-security, sending-smtp) | Yes | **304/304 PASS** |
| `domain-onboarding-postgres` | Yes (runner) | **26/26 PASS** |
| `managed-webhook-recovery-postgres` | Yes | **27/27 PASS** |
| `domain-authentication-postgres`, `failed-domain-reconciliation-postgres` | No | **NOT TESTED.** These suites require a database on port 5432 with a specific name, and port 5432 is reserved for a cluster that must not be touched. Running them would mean editing the tests or touching that cluster. |

Full results, including the sending suites, are in [campaign-sending-verification.md §3](campaign-sending-verification.md).

## 5. Verdict for the domain system

**PARTIALLY WORKING. The core is sound; the gaps are mostly policy and hardening.**
- Working: ownership proof, provider record retrieval, conflicting-SPF detection, propagation handling, tenant isolation, and strict send-time eligibility. All are tested.
- Gaps:
  - no rejection of public-suffix or free-mail domains;
  - reservations never expire (squatting);
  - `FAILED` is unused;
  - re-enabled domains stay `SUSPENDED`;
  - SPF includes are not expanded;
  - DMARC alignment is not evaluated;
  - no automatic polling during setup.
- Live provider behaviour (real Resend domain creation and verification) is **NOT TESTED** in this audit. That needs Resend access in an isolated environment.
