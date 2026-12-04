# Phase 7B — Domain Setup User Experience

- **Date:** 2026-12-04
- **Base code:** `main` at `1107441`. Changes are in the development worktree only. They are **not committed, pushed or deployed**.
- **Plan:** [domain-setup-ux-plan.md](domain-setup-ux-plan.md), revision 2, with clarifications C1–C6 and the owner's five final safeguards.
- **Production:** untouched. No deploy, no environment change, no database write, no DNS change, no email sent. Both sending holds are unchanged.

## 1. New user journey

The guided setup opens in the existing dialog. It now has eight steps. Every success state comes from the server; the browser only chooses which step to show.

| # | Step | What the user does | Complete when (server) |
|---|---|---|---|
| 1 | Add your domain | Enters one domain. Gentle hints appear for a pasted email or URL; the server decides. | A domain reservation is returned |
| 2 | Verify ownership | Adds one TXT record. Short host and full name are shown, each with a copy button, plus "Where do I add this?" provider guidance. | `ownershipVerified` |
| 3 | Email authentication | Reads one-sentence explanations of SPF, DKIM and DMARC, then adds the provider's records. If an SPF record already exists, a merge panel appears (§5). | Every authentication record's check is `ok` |
| 4 | Check your records | Clicks "Check my records", or waits for automatic checks. Results are grouped as Found / Waiting for DNS / Needs fixing / Couldn't check, with "Last checked …". | `domainAuthenticated` |
| 5 | Domain summary | Sees three panels: Domain ownership, Email authentication, Sending readiness. Each unmet requirement is listed in plain words. | Informational |
| 6 | Sender email | Enters name, address (must end with `@domain`) and postal address. | A sender is saved |
| 7 | Confirm your mailbox | Requests the existing confirmation email. The text says it **only proves mailbox access and does not test SPF, DKIM or DMARC** (C1). | `MAILBOX_CONFIRMED` |
| 8 | Complete | If `readyToSend`: "Your sending domain is ready!" with "Create a campaign". If only `domainAuthenticated`: "Your domain is set up. Sending is currently paused by your administrator or platform.", with the button disabled and the reasons listed. | `readyToSend` / `domainAuthenticated` |

**Navigation:**
- The step bar is a list of buttons. A step is enabled only when the server state allows it; for example, the sender step needs a verified domain and an active connection.
- Reopening a domain jumps to its first unfinished step.
- Progress is stored on the server, as before.

**Dashboard resume:** each guided domain card has "Continue setup", or "Manage" once finished. This reopens the wizard on that domain through the existing `GET …/onboarding/:id`.

**Automatic checks (C4):**
- Every 60 s, only while step 4 is open and the tab is visible.
- One request at a time, shared with the manual button.
- A timer is re-armed after each reply, so a slow reply never causes back-to-back requests.
- Stops after 15 minutes, with the message "We've stopped checking automatically. Check again when you've made changes."
- Cleaned up when the dialog closes.
- The server's existing 15 s per-domain limit and 120 s lease still apply.

## 2. UI changes

- **Wizard** (`domain-onboarding.tsx`): restructured into the eight steps above. It uses the existing design system: `Dialog`, `Badge`, `Icon`, existing tokens and the existing `onboarding-*` and `dns-record*` styles. There are no new popups.
- **Record cards:** for each record:
  - purpose and a one-line explanation;
  - type, priority, TTL;
  - the short host (most providers add the domain themselves) plus "Full name";
  - value behind "Show value";
  - copy buttons;
  - a status from the server's check group and a plain explanation.
- **Domains tab** (`sending-dashboard.tsx`, Domains tab only):
  - **Summary counts:** Added, Ready to send, Needs attention, Suspended.
  - **Plain status badges per card:** Ready to send; Authenticated, sending paused; Authenticated, needs a sender; Needs a fresh check; Waiting for DNS; Needs your action; Suspended; Needs support.
  - **On each card:** a one-line hint from the server's blockers and "Last checked …".
  - **Technical details:** raw probe values and the existing evidence moved under this section, formerly "DNS instructions & evidence".
  - **Unchanged:** the existing Check DNS, Enable/Disable, DKIM selector and Rotate challenge controls.
- **"Add domain"** stays as the secondary button, with a visible note: "Advanced: 'Add domain' registers a domain without guided setup, for SMTP connections or existing domains." See §8, deviation D1.
- **Responsive:** tested at 1440, 820 and 390 px, in light and dark, with no horizontal overflow. The 8-step bar uses 4 columns on desktop and 2 on narrow screens. The summary panels stack below 1000 px.
- **Accessibility:**
  - inputs are labelled, and hints are linked with `aria-describedby`;
  - the step bar sits in `nav` with `aria-current="step"`;
  - focus moves to the step panel when the step changes;
  - status messages use `role="status"` and errors use `role="alert"`;
  - every region is labelled;
  - focus outlines are visible on step buttons.

## 3. API changes (additive; no new routes, no migration)

Existing routes are still workspace-scoped and still use the existing `access()` checks.

**`GET` and `POST /workspaces/:w/sending/onboarding[/:id][/check]`** gain these fields:

| Field | Meaning |
|---|---|
| `status` | Domain status (PENDING / VERIFIED / SUSPENDED) |
| `lastCheckedAt`, `checkFresh` | Time of the last check; whether it is less than 1 hour old |
| `domainAuthenticated` | Server-computed (§4) |
| `readyToSend` | Server-computed (§4). `setupComplete` now equals this value. |
| `blockers[]` | `{code, group: domain\|sender\|platform, message}` |
| `stage` | Plain dashboard stage (see the list in §2) |
| `checks` | `{[recordKey]: {group: ok\|waiting\|needs_fixing\|couldnt_check, code}}` |
| `spf[]` | Existing-SPF evidence per provider SPF host: `{host, classification, existing[], required, suggestion}` |
| `managed` | Whether a managed (Resend) binding exists |
| `records[].key`, `.host`, `.relativeHost` | Stable key, absolute host, and the host in the provider's short form |

**Other API changes:**
- **`GET /workspaces/:w/sending/domains`:** each item gains `setup: {managed, stage, domainAuthenticated, readyToSend, blockers, lastCheckedAt, checkFresh}`, computed with the same function. If computing it fails, the list is still returned with `setup: null`.
- **`POST …/onboarding` and `POST …/domains` (new domains only):** return `400` with a `code`: `DOMAIN_PUBLIC_SUFFIX`, `DOMAIN_FREEMAIL`, `DOMAIN_LOOKS_LIKE_EMAIL`, `DOMAIN_LOOKS_LIKE_URL` or `DOMAIN_INVALID`.
- **`POST …/onboarding/:id/check`:** additionally performs a **read-only** TXT lookup at each provider SPF host. The result is stored in the existing `dnsEvidence` JSON as `spfHosts` and `spfCheckedAt`, under a row lock, and only if the ownership challenge has not changed. A lookup failure never blocks the check.

## 4. Readiness model (safeguards 1, 2 and 4)

The model lives in the new `backend/src/sending/domain-setup-readiness.ts`. It is **display only**. The sending engine (`sending.service.ts` `problems()`) is unchanged and remains the only authority for sending.

**`domainAuthenticated`** is true only when **all** of these hold:
- the domain is not disabled or suspended;
- it is `VERIFIED`, with `dnsVerifiedAt` set and `dnsEvidence.owned === true`;
- the ownership challenge is current: `hash(ownershipToken) === challengeHash`;
- **freshness:** `lastCheckedAt` is less than 1 hour old and not in the future. This is the same window as the sending gate's `DNS_RECHECK_REQUIRED`.
- **managed domains:**
  - the phase is `ACTIVE`, and every provider SPF/DKIM record is `verified`;
  - the connection is the binding's own connection, in the same workspace, with `providerReference` equal to the binding's provider domain.
- **SMTP domains:** a connection in the same workspace authorises this exact domain and passes the existing SMTP rules (DKIM attested, SPF and DKIM published);
- DMARC is `POLICY_PUBLISHED`, and no lookup was inconclusive;
- `domainReadiness()` reports `AUTHENTICATION_CONFIGURED` and the connection's successful test is less than 24 hours old.

**Mailbox status, workspace authorisation and holds are not inputs.**

**`readyToSend`** = `domainAuthenticated`, plus all of:
- a sender in the same workspace, for this domain and this connection, with `MAILBOX_CONFIRMED` on the current connection version, a postal address and an address ending `@domain`;
- the workspace's own settings show sending configured and authorised (`smtpEnabled`);
- no platform hold (`CAMPAIGN_SENDING_SUSPENDED` or the database global row);
- no workspace suspension;
- the managed method is enabled (managed domains only).

**Tenant checks (fail closed):**
- The function throws if the domain does not belong to the requesting workspace.
- It ignores any binding, connection, sender or settings row that belongs to another workspace or another domain.
- Every database read feeding it is already scoped by `workspaceId`.

**Stale results:** they show "Needs a fresh check", never "Authenticated" or "Ready".

## 5. Validation rules

**New-domain policy** (`validateSendingDomain`, `security.ts`, using the pinned `tldts` 7.5.5 with private suffixes):
- **Reject a public suffix** (no registrable domain), for example `com`, `co.uk`, `github.io`, `vercel.app`, `herokuapp.com`.
- **Reject free-mail domains** by exact registrable domain: gmail.com, googlemail.com, outlook.com, live.com, msn.com, ymail.com, aol.com, icloud.com, me.com, mac.com, proton.me, protonmail.com, pm.me, mail.com, zoho.com, zohomail.com, qq.com, 163.com, 126.com, gmx.com, gmx.net, yandex.com, fastmail.com, tutanota.com, hey.com and mail.ru.
- **Reject free-mail brand families** under any ICANN ending: hotmail.\*, yahoo.\*, gmx.\*, yandex.\*, outlook.\*, live.\*, and web.de.
- **Subdomains of free-mail domains are rejected** too (for example `news.gmail.com`).
- **Lookalikes are accepted:** `gmailbusiness.com` and `hotmail.company.com`.
- **Accepted:** any other registrable domain and its subdomains, including `company.co.uk`, `mail.company.co.uk`, `shop.myshopify.com` and punycode names.

**Existing rows are never re-validated.** Resuming an existing reservation (for example a legacy `old.vercel.app`) still works. The policy runs only when a new row is created, through both the guided and the plain path.

**Entry errors:**
- An email address returns "That looks like an email address. Enter only the part after the @…".
- A URL or path returns "That looks like a web address…".
- Invalid syntax returns "Enter a valid domain…".
- The existing "unavailable" (another workspace) and "disabled" messages are unchanged.

**SPF (C3):**
- `classifySpf` returns `SPF_NOT_FOUND`, `SPF_OK` (all required mechanisms present), `SPF_MERGE_REQUIRED` or `SPF_MULTIPLE`; a failed lookup returns `SPF_INCONCLUSIVE`.
- `suggestSpfMerge`:
  - keeps the existing qualifier and order;
  - adds only the missing mechanisms, before `all`;
  - removes duplicates;
  - refuses when a redirect is present, when the result would need more than 10 lookups or exceed 255 characters, or when there is nothing to add.
- The suggestion is labelled "Check this with whoever manages your domain before saving".
- **EmailGenZ never writes DNS.**

## 6. Error-handling behaviour

- Raw server text is never used to claim a status.
- Known provider codes keep their existing plain messages. Unknown codes get a safe generic message.
- **"A check is already running":** a 409 lease conflict or 429 rate limit shows as a status message, not an error, and does not stop automatic checking.
- **Proxy or network failures** show: "We could not reach EmailGenZ just now. Your progress is saved."
- **Each record is grouped by the server (C4):**
  - *Waiting for DNS*: provider pending, not started or temporary failure, or our probe missing with no conflict;
  - *Needs fixing*: provider failed, an SPF merge is needed or multiple SPF records exist, DMARC is invalid, or SPF/DKIM is invalid;
  - *Couldn't check*: the lookup was inconclusive, with the message "This is not a problem with your records".

## 7. Components created or modified

**Created:**
- `backend/src/sending/domain-setup-readiness.ts`: the readiness model, check grouping, setup records and SPF guidance.
- `frontend/components/sending/domain-setup/copy.ts`: codes to plain text, stage labels, the SPF/DKIM/DMARC explanations, and time formatting.
- `frontend/components/sending/domain-setup/use-auto-check.ts`: the polling hook.
- `frontend/components/sending/domain-setup/record-card.tsx`
- `frontend/components/sending/domain-setup/spf-merge.tsx`
- `frontend/components/sending/domain-setup/provider-guide.tsx`: Cloudflare, GoDaddy, Namecheap, Hostinger, Route 53, Vercel, Squarespace and Other. The detected provider is preselected and can be switched. It never connects automatically.
- `frontend/components/sending/domain-setup/readiness-summary.tsx`
- `backend/test/domain-setup.test.cjs`: 16 unit tests.
- `backend/test/domain-setup-postgres.cjs`: an isolated PostgreSQL suite with 10 subtests (11 test entries).

**Modified:**

| File | Change |
|---|---|
| `backend/src/sending/security.ts` | `sendingDomainIssue`, `validateSendingDomain`, `onboardingDomainName` |
| `backend/src/sending/domain-dns.ts` | `classifySpf`, `suggestSpfMerge`, `spfLookupCount`, `absoluteRecordName` |
| `backend/src/sending/domain-onboarding.service.ts` | New status fields; policy check for new domains; read-only SPF lookup in `check()` |
| `backend/src/sending/domain-onboarding-guidance.ts` | Hostinger and Squarespace/Google Domains nameserver detection |
| `backend/src/sending/sending-setup.service.ts` | Policy check in `createDomain`; additive `setup` summary in `domains()` |
| `backend/scripts/run-webhook-recovery-isolated.cjs`, `backend/test/disposable-postgres-guard.cjs` | Register the new isolated suite and its schema prefix |
| `frontend/components/sending/domain-onboarding.tsx` | Eight-step wizard; accepts `domainId` to resume |
| `frontend/components/sending/sending-dashboard.tsx` | Domains tab only |
| `frontend/app/sending.css` | Appended styles using existing tokens |
| `frontend/test/campaign-dispatch.spec.ts`, `frontend/test/ui-refinement.spec.ts` | New and updated browser tests |

**Not touched:**
- `sending.service.ts` (`problems()`, dispatch, queue), provider adapters, `provider-router.ts`, webhooks, `sender-confirmation.ts`;
- Google/Gmail (`backend/src/google/*`, `google-onboarding.tsx`);
- `schema.prisma` and migrations;
- environment files.

## 8. Testing results (all local and isolated, 2026-12-04)

| Suite | Result | Baseline before 7B |
|---|---|---|
| Backend typecheck and build | PASS | — |
| Backend unit tests (`npm test`) | **320/320 PASS** (304 existing + 16 new) | 304/304 |
| Isolated PostgreSQL runner, port 55432, 9 suites | **142/142 PASS** | 131/131 |
| Frontend typecheck and `next build` | PASS | — |
| Playwright UI config | **89/89 PASS** | not run locally before |
| Playwright dispatch config | **51/51 PASS** | not run locally before |
| `campaign-integration` (not in CI) | **10/10 PASS** | 10/10 |
| `sending-integration` (not in CI) | **14 pass, 1 FAIL, 1 skipped** | Same. The failure is the known, pre-existing K-T1 subtest (outdated since `76fdd4a`), which Phase 7B did not touch. |
| Google suites: `google.test`, `google-integration`, `analytics-integration` | **7/7, 18/18, 20/20 PASS** | Same |

Isolated runner breakdown:

| Suite | Result |
|---|---|
| managed-webhook-recovery | 27 |
| domain-onboarding | 26 |
| **domain-setup (new)** | **11** |
| resend-campaign | 14 |
| dispatch-activation | 11 |
| scheduled-dispatch | 11 |
| sender-authorization | 22 |
| member-admin | 9 |
| auth-integration | 11 |

**What the new tests cover:**
- **Validation:** a 46-case accept/reject table; normalisation (uppercase, trailing dot, international names); entry-error codes; both entry points create nothing on rejection.
- **SPF:** classification; merge suggestions (qualifier, duplicates, more than 10 lookups, more than 255 characters, redirect); host resolution; read-only lookups only (the fake resolver records each name); stale or mismatched evidence ignored.
- **Readiness truth tables:**
  - all inputs pass;
  - each hold keeps `readyToSend` false while `domainAuthenticated` stays true;
  - a confirmed mailbox alone never authenticates;
  - **freshness:** a check older than 1 hour, a future timestamp, a connection test older than 24 hours, a new connection version, or a rotated challenge all give not authenticated;
  - provider pending, DMARC invalid or missing, inconclusive lookups, support needed, suspended.
- **Tenant isolation:**
  - **Unit level:** another workspace's connection, sender, binding or settings are ignored; a domain from another tenant throws.
  - **PostgreSQL:**
    - workspace B gets 404 for A's domain (status and check), 403 on A's routes and 409 when claiming A's domain;
    - B's authorisation never makes A ready;
    - the schema rejects binding A to B's connection (P2003) and rejects a sender row from B for A's domain;
    - B's connection naming A's domain does not change A's result.
- **Regressions** (PostgreSQL):
  - an **existing SMTP domain** is assessed with SMTP rules and the row is unchanged by reads;
  - no managed binding is created for SMTP domains;
  - a **previously verified / legacy** row (checked days ago, a name the new policy would refuse) resumes, shows "Needs a fresh check" and is unchanged;
  - a legacy row with no challenge is never authenticated;
  - **incomplete** (ownership not visible) and **suspended** configurations;
  - an existing **Resend** managed flow runs through to ACTIVE.
- **Holds:** the environment hold and the database row are restored and asserted unchanged; no recipients or send jobs are created.
- **Browser:**
  - the full 8-step journey at 1440, 820 and 390 px (light and dark);
  - copy buttons; provider switching; SPF merge panel; the three record groups;
  - automatic checks under a fake clock: the 60 s timer, paused while hidden, never two at once, stopping at 15 minutes;
  - "already running" handling;
  - "Ready" only from `readyToSend`; the held completion screen;
  - mailbox wording;
  - dashboard resume; stale cards never show "Authenticated" or "Ready".

**Final validation pass (2026-12-04):**
- **Keyboard-only test** (new, `campaign-dispatch.spec.ts`): open from the dashboard with Enter, type the domain, move between steps, copy values, change the DNS provider with the arrow keys, run a check, keep Tab and Shift+Tab inside the dialog (50 presses), close with Escape and return focus to the button that opened it. **PASS.**
  - **Issue found and fixed:** after a keyboard check, the check button became `disabled` (while checking and during the 15 s cooldown), so focus dropped to the page and Tab could leave the dialog. The button now uses `aria-disabled` and stays focusable (activating it does nothing), and focus returns to the step panel if it ever ends up outside the dialog. The current step button stays focusable.
- **Manual provider fallback** (2 new tests): when detection fails, the backend returns `{id:'other', url:null}`, the same as for no nameservers, an unknown suffix or a lookup error. The wizard preselects "Other provider" with the general steps, says it could not identify the provider, lists every provider, and shows no "Open …" link. An id this build does not know also falls back to the general steps with no link. **PASS.**
  - **Issues found and fixed:** "Other provider" was marked "(detected)" when detection failed (removed). The manual choice was lost between steps (it is now kept). The guide also appears on the email authentication step once ownership is confirmed.
- **`frontend/test/sending.spec.ts` against a live local backend** (disposable pg-local cluster, `sending-integration.cjs` data including the 10k local-capture load, `serve-ui.cjs` on 4011, the production build on 3001, local capture only):
  - **As written: 3/3 FAIL, all pre-existing.** Every test stops at its first click, on the sidebar button "Sending infrastructure". That button became a page tab under "Getting started" in commit `4e20abe` (2026-11-24); the spec was last changed on 2026-11-16.
  - **With only `navigate()` adapted** (in a temporary copy, since deleted; the spec itself is unchanged): **tablet and phone PASS** (responsive Domains tab, forms, health, campaign delivery). **Desktop: every Domains, Connections and identity step passes**, then it fails at the Health & limits settings dialog. It looks for the label "Authorize external SMTP sending for this workspace", which was removed in `2056498` (2026-11-20) and is absent in HEAD. Pre-existing and outside Phase 7B.
- **Regression after these fixes:** Playwright dispatch 54/54, Playwright UI 89/89.

## 9. Deviations from the plan, and remaining limitations

**Deviations, each deliberate:**
- **D1:** "Add domain" stays a visible secondary button with an "Advanced …" note, instead of moving inside a collapsed section. This keeps the SMTP and existing-domain path one click away and avoids changing four unrelated test files.
- **D2:** the dashboard status comes from a new `setup` field on the existing `GET …/domains`, which means a small additive change in `sending-setup.service.ts`. The plan's §9 file list did not name that file. This avoids one onboarding request per card.
- **D3:** "Continue setup" / "Manage" appears only for guided (managed) domains. SMTP domains keep their existing controls, so an SMTP domain is never pushed into managed provisioning.

**Remaining limitations:**
- **No real authentication test (C1, deferred).** No message has been sent and received with SPF, DKIM and DMARC checked. That still needs the isolated Phase 7A environment and your approval.
- **SPF checks are partial.** Nested includes are not expanded, and DMARC alignment is not evaluated (K-D4, unchanged). For Resend domains, Resend's own verification remains the source of truth for its records. The UI only reports records as "Found" or "published", never as an SPF or DMARC "pass". It says this in three places: under the suggested SPF merge (only lookups written directly in the record are counted), on the readiness panel (included records are not checked; results on a real delivered message are not tested yet), and on the completion screen.
- **Squarespace detection is incomplete.** It recognises the legacy `googledomains.com` nameservers only; Squarespace's own nameserver suffix was not added because it was not verified.
- **Unlisted endings pass the policy.** Endings not in the Public Suffix List (for example `.test`, `.local`) are accepted, and the ownership TXT record still gates them. The free-mail list is a reviewed constant and needs occasional updates.
- **Short host assumes a standard zone.** `relativeHost` assumes the registrable domain is the DNS zone. The full name is always shown alongside for delegated sub-zones.
- **Automatic checks use the existing check endpoint.** While records are pending, that can call the provider's `/verify` up to about 15 times per open tab per 15 minutes. The shared provider rate limiter and per-domain limits apply.
- **Accessibility:** keyboard-only operation is covered by an automated test (§8). No screen-reader or manual assistive-technology testing has been done.
- **`sending.spec.ts` is stale** (pre-existing): its sidebar navigation and one Health & limits label no longer match the app. It is not in any CI config. Updating it is a separate task.
- **Out of scope** and unchanged, as tracked in Phase 7A: K-S1, K-S2, K-S3, K-D2 (squatting expiry), K-D3 and K-T1.

## 10. Production and sending configuration

**Not changed:**
- no deploy to Railway or Vercel;
- no production environment variables;
- no database records;
- no credentials;
- no DNS;
- no Google Cloud settings.

**Both holds remain as they were:**
- `CAMPAIGN_SENDING_SUSPENDED=true`;
- the database global row stays `suspended=true`.

**Safety of the test runs:**
- No real email was sent.
- All database tests used throwaway loopback clusters: the isolated runner on port 55432, and pg-local for the non-CI suites. Port 5432 was never used.
- The temporary `backend/.env` used by the non-CI suites was deleted afterwards, and its absence was confirmed.

The sending engine, provider adapters, webhooks, Google OAuth and the schema are unchanged.
