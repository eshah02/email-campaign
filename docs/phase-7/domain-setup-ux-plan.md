# Phase 7B — Domain Setup Experience: Inspection and Implementation Plan

- **Date:** 2026-12-04
- **Code inspected:** `main` at `1107441`.
- **Revision 2 (2026-12-04):** includes the owner's clarifications (§0) and the final scope review (§10).
- **Status:** approved and **implemented in development on 2026-12-04** (not committed, not deployed). See [domain-setup-user-experience.md](domain-setup-user-experience.md) for what was built and tested.
- **After implementation:** the results will go in `docs/phase-7/domain-setup-user-experience.md`.

## 0. Owner clarifications (binding for implementation)

| # | Clarification | How the plan applies it |
|---|---|---|
| C1 | Mailbox confirmation is **not** proof of SPF, DKIM or DMARC. It only shows the sender can open the mailbox. Testing real authentication waits for the isolated Phase 7A environment. | Step 7 is renamed "Confirm your sender mailbox". All its wording says it proves mailbox access only. No authentication results are shown or implied from it. Authentication testing is listed as deferred (§2, §8). |
| C2 | Public Suffix List validation must reject public suffixes and free-mail domains without rejecting legitimate custom domains or subdomains. | §4.1: `tldts` (already a pinned dependency, 7.5.5), plus a small reviewed list of free-mail domains, with tests for both outcomes. |
| C3 | Detect existing SPF records and give clear merging instructions. Never overwrite automatically or create duplicates. | §4.2: read-only TXT lookup at the SPF host, then show the existing record, the required record and the merge steps. EmailGenZ never writes DNS. |
| C4 | Poll every 60 s, only while the tab is visible, stopping after 15 minutes. No overlapping requests. Distinguish propagation delays from configuration errors. | §4.3: a single in-flight guard on the client plus the existing server lease, and a three-way classification of each record. |
| C5 | "Ready to Send" only when all required backend checks pass. Mailbox confirmation alone never qualifies a domain as authenticated. | §3: separate server-computed flags `domainAuthenticated` and `readyToSend`. Mailbox status feeds neither the domain flag nor any "authenticated" label. |
| C6 | Preserve existing domain configurations, SMTP support, tenant isolation, Google onboarding, sending rules and both holds. No change to the sending engine or production sending behaviour. | §10: scope review with an explicit list of what is not touched. |

## 1. What exists today (reuse, don't rebuild)

| Piece | File | What it already does |
|---|---|---|
| Guided wizard (modal) | `frontend/components/sending/domain-onboarding.tsx` | Domain entry; detected DNS provider and link; record cards (type, name, value, copy, per-record provider status); Check status with a 15 s cooldown; sender form; "Email me a confirmation link"; blocker list; plain text for provider errors |
| Domain evidence | `domain-authentication-evidence.tsx` | Ownership, DMARC policy, provider evidence |
| Dashboard | `sending-dashboard.tsx` | Domain cards with raw probe values; a separate plain "Add domain" form |
| Onboarding API | `sending.controller.ts:18-21`, `domain-onboarding.service.ts` | Available?; start, which resumes when the workspace already has the domain; status; rate-limited check (one per 15 s per domain, 120 s lease) |
| Status payload | `domain-onboarding.service.ts:40-55` | `state`, `phase`, `ownershipVerified`, `records[]`, `dmarcPolicy`, `authentication`, `senders[]`, `blocked[]` (strings), `confirmationAvailable`, `setupComplete`, `provider`, `lastError` |
| Sender API | `POST /sending/identities`, `POST …/identities/:id/verify` | Exact domain match and verified domain enforced on the server; the confirmation email goes to the sender's own mailbox |
| Provider check | `resend-campaign.ts:28-33` (relay test) | The connection test passes only if Resend reports the domain **verified** (its DKIM and SPF records) |

**Problems for a non-technical user:**
- everything is on one screen;
- no way back in after closing the wizard;
- jargon on the dashboard;
- no explanation per record, no last-checked time, no automatic check;
- full host names that break on providers that add the domain themselves;
- blockers as free text;
- no completion screen;
- two separate ways to add a domain.

## 2. User journey (8 steps, inside the existing wizard)

| Step | Screen | Data and API (existing unless marked **new**) | Success rule (server only) |
|---|---|---|---|
| 1 Add your domain | "Connect your sending domain", one input, Continue. Light format hints on the client; **the server decides**. | `POST /sending/onboarding` | Domain returned |
| 2 Verify ownership | One TXT record: type, host in the provider's format plus the full name, value, copy, status. Plain explanation and provider steps. | `records[0]` | `ownershipVerified` |
| 3 Email authentication | SPF, DKIM and DMARC cards, each with one sentence of explanation, type, host, value, copy and status. Existing-SPF merge panel when relevant (§4.2). DMARC: "add only if you don't have one", or the existing policy is shown. | `records[1..]`, `dmarcPolicy`, **new** `checks` | Per-record status from the provider or our check |
| 4 Check your records | "Check my records"; automatic checking (§4.3); "Last checked …"; groups for Found, Not visible yet, and Needs fixing; propagation note. | `POST …/check`; **new** `lastCheckedAt`, `checks` | As reported |
| 5 Domain summary | Panel A **Domain ownership**. Panel B **Email authentication** (SPF, DKIM, DMARC). Panel C **Sending readiness** (§3), with each unmet requirement in plain words. | **new** `domainAuthenticated`, `readyToSend`, `blockers[]` | Server flags only |
| 6 Sender email | Name, address (`@domain` shown after the input), postal address, inbox preview. Inline suffix hint; the server enforces it. | `POST /sending/identities` | Saved sender returned |
| 7 Confirm your sender mailbox | Uses the existing confirmation email. The wording says it **only proves you can open this mailbox; it does not test domain authentication.** Shows Submitted, then Confirmed, from the server. A note says domain authentication testing will come later. | `POST …/identities/:id/verify` | `MAILBOX_CONFIRMED` from the server |
| 8 Complete | When `readyToSend`: "Your sending domain is ready!" with an enabled "Create a campaign". When `domainAuthenticated` but sending is held: "Your domain is set up. Sending is currently paused by your administrator or platform.", with the button disabled and the reason shown. | `domainAuthenticated`, `readyToSend`, `blockers` | Server flags only |

**Deferred (C1):** a real test message with authentication results received in a mailbox. It needs the isolated Phase 7A environment (a separate Resend key, a test domain, a test mailbox) and owner approval. Nothing in Phase 7B claims authentication results from a received message.

**Navigation:**
- the step indicator is derived from server state;
- finished steps can be revisited;
- reopening the wizard jumps to the first unfinished step;
- progress is stored on the server (already true).

## 3. Readiness model (C5)

Today `setupComplete = blocked.length === 0`. That mixes domain authentication with mailbox confirmation, workspace authorisation and platform holds. With both holds on, it can never be true, so there's no way to show "domain authenticated" while sending is paused. The plan splits it **on the server**. Both new flags are computed only from existing data; there is no new state and no migration.

**`domainAuthenticated`** is true only when **all** of these hold:
- the domain is not disabled; status is VERIFIED; the ownership challenge is current; `lastCheckedAt` is within the last hour (the same freshness the sending gate uses);
- the managed phase is `ACTIVE`, and every provider record (DKIM, SPF / return path) is `verified` by Resend;
- `dmarcStatus === 'POLICY_PUBLISHED'`;
- the connection passed its provider check within 24 h, which itself requires Resend to report the domain verified (`resend-campaign.ts:33`).

Mailbox status, workspace authorisation and holds are **not** inputs.

**`readyToSend`** is true only when:
- `domainAuthenticated` is true;
- a sender is `MAILBOX_CONFIRMED` on the current connection version and has a postal address;
- the workspace has authorised external sending;
- neither the workspace nor the platform is suspended (both holds);
- the managed method is enabled.

This is the existing `blocked` list with the domain conditions made explicit.

- **`setupComplete`** stays as is, for compatibility, and equals `readyToSend`.
- **`blockers[]`** carries a code and a message for each unmet condition, grouped as `domain`, `sender` or `platform`.
- **The UI rules:**
  - "Authenticated" labels only from `domainAuthenticated`;
  - "Ready to send" only from `readyToSend`;
  - the mailbox panel never says "authenticated".
- **These flags are for display only.** The sending engine's own checks in `sending.service.ts` `problems()` stay the single authority for sending and are unchanged.

## 4. Backend changes

All changes are additive and compatible, with no migration and no new tables.

### 4.1 Domain validation (C2)

New `validateSendingDomain(name)` in `security.ts`, used by `start()` and by `createDomain()`. It runs after the existing `domainName()` syntax and punycode normalisation.
- **Reject if the name *is* a public suffix.** Uses `tldts.parse(name, {allowPrivateDomains: true})`: reject when `publicSuffix === hostname` (for example `co.uk`, `com`, `github.io`, `vercel.app`), or when `domain` is null.
- **Reject if the registrable domain is a free-mail provider.** Uses `getDomain(name)` against a reviewed constant list: gmail.com, googlemail.com, outlook.com, hotmail.\*, live.com, msn.com, yahoo.\*, ymail.com, aol.com, icloud.com, me.com, mac.com, proton.me, protonmail.com, gmx.\*, mail.com, zoho.com, yandex.\*, qq.com, 163.com and similar. This also rejects subdomains of them, such as `news.gmail.com`.
- **Accept** any other registrable domain and its subdomains: `company.com`, `news.company.com`, `company.co.uk`, `mail.company.co.uk`, punycode international names, and names under private suffixes such as `shop.myshopify.com`. The ownership TXT record is still required, so a name the user can't publish DNS for never verifies.
- **No change for existing domains.** Rows already stored are not re-validated or touched (C6).
- **Messages:** "That's a shared public domain ending (like co.uk), not your own domain. Enter your domain, for example company.co.uk." and "Free email domains like gmail.com can't be used. Use a domain your business owns."
- **Tests:** a table of at least 30 accept/reject cases, including multi-label public suffixes, private suffixes, international names, uppercase, trailing dots and free-mail subdomains.

### 4.2 Existing-SPF detection (C3)

During `check()`, make one read-only TXT lookup at the host where the provider's SPF record goes. Resend publishes it on its return-path subdomain (for example `send.company.com`). Also look up the From domain, which is already probed today.

The result is stored in the existing `dnsEvidence` JSON as `spfHosts: [{host, existing: string[], requiredPresent, conflict}]`.

| Situation | Classification | What the user sees |
|---|---|---|
| No SPF at that host | `SPF_NOT_FOUND` (waiting) | "Add the SPF record below." |
| Exactly the required record | `SPF_OK` | "Your SPF record has been detected." |
| One different SPF record exists | `SPF_MERGE_REQUIRED` | "This host already has an SPF record. **Edit that record; don't add a second one.**" Shows the existing value, then what must be added (the required `include:` or `ip4:` mechanisms), then a *suggested* combined value labelled "Check this with whoever manages your domain before saving", then numbered steps: open the existing TXT record, add the mechanisms before `~all`/`-all`, save, return and check. |
| Two or more SPF records | `SPF_MULTIPLE` (configuration error) | "Your domain has more than one SPF record, which makes all of them fail. Combine them into one record." The same merge steps. |

- **The suggested value is a pure function,** unit tested. It keeps the existing qualifier (`~all`, `-all`, `?all`), removes duplicate mechanisms, and refuses to suggest anything if the result would exceed 10 DNS lookups or 255 characters per string. In that case it tells the user to contact their domain administrator.
- **EmailGenZ never writes DNS.** Nothing is overwritten and nothing is created.

### 4.3 DNS checking (C4)

**Client** (the wizard, step 4):
- one check in flight at a time (`inFlight` ref); the manual button is disabled while a check runs;
- automatic checks every 60 s, only while `document.visibilityState === 'visible'`, paused when hidden, and stopped 15 minutes after the step opened;
- then: "We've stopped checking automatically. Check again when you've made changes.";
- a timer, not an interval, so a slow response never causes back-to-back requests;
- clean-up on unmount.

**Server** (unchanged): the per-domain 15 s limit and the 120 s lease already reject overlapping checks.
- A 429 or lease conflict shows "A check is already running", not an error.
- Server limits are never bypassed.

**Each record falls into one of three groups:**

| Group | Comes from | Message style |
|---|---|---|
| **Waiting for DNS (propagation)** | Provider status `pending`, `not_started` or `temporary_failure`; our probe `MISSING` with no conflicting record present | "Not visible yet. DNS changes can take from a few minutes to a few hours." No error colour. |
| **Needs fixing (configuration error)** | Provider `failed`; our probe `INVALID`; `SPF_MULTIPLE` or `SPF_MERGE_REQUIRED`; DKIM key mismatch; DMARC invalid | "Something's wrong with this record:" plus the specific reason and fix |
| **Couldn't check** | `INCONCLUSIVE` (DNS lookup failed or timed out) | "We couldn't reach DNS just now. This isn't a problem with your records. We'll try again." |

The server supplies these as `checks[recordKey] = {group, code}`. The client only maps codes to text.

### 4.4 Other additive changes

- **Status payload:** add `lastCheckedAt`, the domain `status` (so suspended is shown correctly), `domainAuthenticated`, `readyToSend`, `blockers[]` and `checks`. Existing fields keep their meaning.
- **Clearer entry errors:** URL or email pasted (suggest the cleaned domain), invalid format, already in this workspace (resume), unavailable.
- **Provider detection:** add Hostinger, Squarespace and Google Domains/Squarespace nameserver suffixes to `domain-onboarding-guidance.ts`.

## 5. Dashboard (Domains tab only)

- **Plain status per card, from the server:**
  - "Needs your action";
  - "Waiting for DNS";
  - "Authenticated, needs a sender";
  - "Authenticated, sending paused";
  - "Ready to send";
  - "Suspended";
  - "Needs support".

  Each card also has a one-line hint, "Last checked …" and a "Continue setup" or "Manage" button that opens the wizard on that domain.
- **Raw probe values** move into the expandable section, renamed "Technical details".
- **Summary counts** at the top: Added, Ready, Needs attention, Suspended.
- **The plain "Add domain" form** moves under "Advanced: add a domain without guided setup". It stays for SMTP and existing domains (C6).
- **Non-managed (SMTP) domains** keep their existing behaviour. Only their labels change to plain language.

## 6. DNS provider guidance (static frontend content)

- "Where do I add this?" panels for Cloudflare, GoDaddy, Namecheap, Hostinger, Route 53, Vercel, Squarespace, Google-managed domains and Other.
- Each covers the menu path, the host format (short or full), quirks (Cloudflare CNAME set to "DNS only"; quotes), and TTL.
- The detected provider opens by default and the user can switch. The text notes that menus change.
- No automatic connection to any provider.

## 7. Error handling

As in revision 1, plus the new codes:

| Code | Message (draft) |
|---|---|
| `DOMAIN_PUBLIC_SUFFIX` | "That's a shared domain ending, not your own domain…" |
| `DOMAIN_FREEMAIL` | "Free email domains like gmail.com can't be used…" |
| `SPF_MERGE_REQUIRED` / `SPF_MULTIPLE` | See §4.2 |
| `DNS_LOOKUP_INCONCLUSIVE` | "We couldn't reach DNS just now…" |
| `CHECK_ALREADY_RUNNING` | "A check is already running. Results will appear shortly." |
| `SENDING_PAUSED` | "Your domain is set up, but sending is paused by your administrator or the platform." |
| `MAILBOX_NOT_CONFIRMED` | "Confirm that you can open hello@company.com. This only checks the mailbox, not domain authentication." |

Raw server text is never shown; unknown codes get a safe generic message.

## 8. Testing plan

- **Backend unit tests:**
  - the validation table (§4.1);
  - SPF classification and the merge suggestion (§4.2), using a fake resolver;
  - the check grouping (§4.3);
  - `domainAuthenticated` and `readyToSend` truth tables (§3), proving that mailbox confirmation alone never makes `domainAuthenticated` true, and that holds keep `readyToSend` false.
- **Backend isolated PostgreSQL:** extend `domain-onboarding-postgres` for the new fields, suspended state, existing rows unchanged, and tenant isolation.
- **Regression:** 304 unit tests, 131 isolated tests and the 45 Google tests must stay green. The sending suites stay unchanged and green.
- **Frontend Playwright** (mocked API, CI dispatch config), covering every step:
  - successful and failing states;
  - copy buttons;
  - resume from the dashboard;
  - automatic checking: fake clock, hidden tab pauses it, stops at 15 minutes, never two checks at once;
  - the three record groups;
  - SPF merge panel;
  - "Ready" only when `readyToSend`;
  - held state;
  - mailbox wording;
  - 1440, 820 and 390 px, light and dark;
  - keyboard only and labelled inputs.

  The Google onboarding and sending specs must still pass.
- **Deferred:** real authentication testing with a received message (Phase 7A environment). No real email is sent in Phase 7B.

## 9. Files expected to change

- **Frontend:**
  - `domain-onboarding.tsx` (restructured);
  - new `frontend/components/sending/domain-setup/` with the step indicator, record card, SPF merge panel, provider guide and summary;
  - `sending-dashboard.tsx` (Domains tab only);
  - existing CSS;
  - `frontend/test/campaign-dispatch.spec.ts`.
- **Backend:**
  - `domain-onboarding.service.ts` (status fields, readiness flags, SPF lookup in `check()`);
  - `domain-onboarding-guidance.ts`;
  - `security.ts` (validation);
  - `domain-dns.ts` (an SPF classification helper);
  - tests.

## 10. Final scope review

**In scope:**
- the guided wizard UX;
- dashboard presentation;
- the additive status fields and readiness flags;
- domain validation for new domains;
- read-only SPF detection with merge guidance;
- automatic checking;
- provider guidance;
- tests;
- the final documentation.

**Explicitly out of scope / not touched (C6):**
- **The sending engine:** `sending.service.ts` (`problems()`, dispatch, queue), the provider adapters, `provider-router.ts` and the webhooks are unchanged. Sending rules and eligibility stay where they are.
- **Both holds** (`CAMPAIGN_SENDING_SUSPENDED`, the database global row): read for display only, never written.
- **SMTP support,** existing SMTP or legacy domains and their cards. Existing domain rows are never re-validated or modified.
- **Google and Gmail onboarding** (`google-onboarding.tsx`, `backend/src/google/*`).
- **Tenant isolation:** all new reads use the existing workspace-scoped queries. No new routes; new fields only on the existing workspace-scoped status endpoint.
- **Schema and migrations:** none. New evidence goes in the existing `dnsEvidence` JSON.
- **Production:** no deploy, no environment changes, no database writes, no DNS changes, no real email.
- **A "send a test to any address" feature,** and real authentication testing. Both are deferred.

**Risks and how they're handled:**

| Risk | Mitigation |
|---|---|
| The free-mail list wrongly blocks a real business domain | A list of exact registrable domains only, no substring matching; tests for close lookalikes (`gmailbusiness.com` accepted) |
| PSL data ages | `tldts` is pinned. An outdated list could at worst allow an unusual suffix, and the ownership TXT still gates it. Updating the list is a dependency bump. |
| Automatic checks use the shared provider budget | The 60 s interval, only while visible, a 15-minute cap, one in flight, and the existing server limits |
| The wrong readiness label appears | Labels come only from server flags, backed by the truth-table tests in §8 |
| The SPF suggestion is wrong | Labelled as a suggestion, refused when unsafe, unit tested; nothing is written |
| Regression in the existing onboarding | Existing fields kept; full regression suites; Playwright at three sizes |

**Estimate:** about 4.5–5.5 days, including tests. That's about half a day more than revision 1, for validation, SPF merging and the readiness split.

**Implementation starts only after your explicit approval.**
