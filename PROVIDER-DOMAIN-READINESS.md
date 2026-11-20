# Provider-aware domain authentication and readiness

Base: `30659818d252f79c40ba810b02ef88d642148e6f`. Worktree: `D:\campaign-os\.tmp\provider-domain-readiness`, branch `release/provider-domain-readiness`. Local implementation only. No production database, DNS, environment, provider account or sending configuration was changed; no real email was sent.

## Findings and scope

Confirmed source defect: the generic DNS report inspects SPF TXT at the visible From domain and DKIM TXT at one configured selector. It cannot describe every provider's return-path/delegated record configuration. Resend's API verifies its own domain and sending capability, including provider-specific SPF/return-path and DKIM records. Its documented domain response includes both TXT/MX and CNAME SPF records. Missing SPF TXT at the From domain is not evidence that a separately delegated return-path is misconfigured.

The existing dispatch implementation already exempted Resend from the generic SPF/DKIM TXT prerequisites. This release does not claim to fix a nonexistent universal SPF dispatch gate. It makes that policy explicit and reusable, retains truthful raw probe statuses, records provider evidence and explains the distinction in the approved UI. A provider response that says required records remain pending fails its connection test, even if its overall domain status inconsistently says verified.

Separate confirmed source defect: DMARC discovery checked only `_dmarc.<exact From domain>`, missing organizational-domain policy inheritance. The new PSL-based lookup supports inherited `sp`, `aspf` and `adkim`. An invalid/duplicate child policy or inconclusive child lookup never falls back to a valid parent to hide the problem.

Public DNS inspection on November 20, 2026 returned zero SPF records at `marketing.rootsmultimedia.com` and zero DMARC records at `_dmarc.marketing.rootsmultimedia.com` through the application's bounded DNS-over-HTTPS fallback. The organizational-domain lookup was inconclusive. Local system DNS first timed out/refused connections. No production provider credentials were accessed and Resend's current domain state was not independently reverified in this task. Its verified CNAME state is operator-reported. Therefore the exact current production DMARC inheritance state remains unverified.

## Evidence architecture

`domain-authentication.ts` defines a typed provider evidence contract and provider policy registry. Every supported transport has an explicit verification method; future vendor integrations remain unsupported until a concrete verifier, transport integration and tests exist. Generic readiness consumes those policies instead of hardcoding a provider's DNS layout.

Independent evidence layers:

1. Workspace ownership: current `_campaignos` TXT proof, domain status, workspace binding and check time. Provider verification never replaces it.
2. DNS publication: existing `spfStatus`, `dkimStatus`, `dmarcStatus` remain raw publication/inspection results, not message authentication verdicts.
3. Provider verification: authenticated server-side domain API result bound to provider ID, exact domain, workspace, relay and relay version.
4. SPF/DKIM/return-path configuration: provider-reported records distinguish CONFIGURED, NEEDS_ATTENTION and NOT_EVALUATED. A provider-verified domain without detailed records does not invent per-mechanism evidence.
5. DMARC: exact/inherited policy source, effective policy and alignment modes are exposed separately from actual message alignment.
6. Sending readiness: tested current connection, verified mailbox, approved revision, consent, suppression, quota, suspension, tenant and idempotency controls remain in the existing campaign Delivery flow. A domain panel never declares an unselected campaign ready to send.

Actual message SPF/DKIM/DMARC alignment remains NOT_EVALUATED. Neither a CNAME nor provider verification nor a signed delivery event proves a recipient's authentication results. API/SMTP acceptance remains distinct from confirmed delivery.

Provider evidence uses the existing `SendingDomain.dnsEvidence` JSON, with one relay-bound entry per connection. No new table or migration is needed. Only public DNS record fields are projected; no API keys, webhook secrets or manager credentials are stored there. Short row-locked transactions merge evidence without holding locks during DNS/provider requests. Generic checks preserve concurrent provider results. Rotated ownership challenges cannot be verified by an older in-flight check. Prisma availability failures remain visible rather than being relabeled as DNS failures.

Existing successful Resend connection tests already verified the domain API. Until their normal 24-hour expiry they retain summary-level verification; detailed SPF/DKIM/return-path evidence stays NOT_EVALUATED until a new connection test obtains it. Once stored, mismatched, stale or negative detailed evidence cannot be reused as legacy verification.

## Concrete verification support

| Transport/vendor | Implemented method and limits |
| --- | --- |
| Resend HTTPS, managed or unmanaged | Exact domain UUID/name and enabled sending capability through authenticated domain API; safe TXT/MX/CNAME projection; required record statuses; existing signed webhook URL/subscription/secret checks. Scoped managed sending credentials and management-key separation unchanged. |
| Generic SMTP | Secure authenticated connection test, existing provider authorization reference and DKIM attestation; published SPF and selected DKIM key plus DMARC policy remain required. TXT resolution can follow DNS delegation, but no vendor account/domain API or custom return-path identity is invented. |
| Gmail | Existing OAuth account authorization, identity, quota and Gmail sending policy. It does not certify custom-domain DNS or recipient message alignment. |
| CAPTURE | Local-only message capture; no external sending or authentication certification. |
| Amazon SES, SendGrid, Mailgun, Brevo, others | No native domain-verification integration implemented. An existing SMTP connection or supported event signature is not a vendor domain verifier. Future support requires a concrete verifier and tests under the common evidence/policy contract. |

DMARC inheritance uses pinned `tldts@7.5.5` / locked `tldts-core@7.5.5`, including private suffix boundaries, rather than guessing the organizational domain by removing one label. Maintain the PSL dependency as suffix ownership changes. Discovery follows exact-domain then organizational-domain policy; it does not claim a full receiver implementation or message evaluation.

Standards limitation verified during final review: RFC 9989 (May 2026) supersedes RFC 7489 and introduces DNS Tree Walk discovery. This minimal compatibility improvement explicitly labels its policy metadata `discoveryMethod: RFC7489_PSL`; it does not implement the full RFC 9989 tree walk, PSD handling or receiver organizational/alignment evaluation. Newer receivers can choose a different policy for complex delegated namespaces. Advanced tree-walk-dependent configurations need administrator review and a separately implemented/tested discovery strategy; they must not be represented as a proven DMARC pass by this release. The common direct-domain/organizational-root cases are covered here. This limitation does not justify adding duplicate DNS records or weakening an existing policy.

## DNS action required

Do not add an SPF TXT record at the From domain solely to clear a generic MISSING badge. Use only the exact DNS records supplied for the provider domain. Never add a second SPF record at the same hostname or merge unrelated provider instructions blindly. Preserve website and receiving-mail records.

Recheck ownership and provider connection after deployment. For DMARC, first inspect both the exact subdomain and its PSL organizational domain. A valid inherited policy needs no duplicate child record. If both are missing, obtain an approved DMARC policy appropriate to the business; if an existing policy is invalid/conflicting, correct that policy rather than add another or weaken it. This task did not establish an exact production DNS change requirement.

## Dashboard and compatibility preservation

Explicit approval was obtained for `frontend/components/sending/sending-dashboard.tsx`: label generic TXT probes accurately and render a dedicated evidence component inside existing domain cards. No layout/style/navigation/shared CSS change. The dedicated onboarding wizard reuses that component. All other protected dashboard files must remain byte-identical to the base; original dirty-tree preservation and final release scans are required before commit.

Existing endpoint fields remain available; `authentication`, `dmarcPolicy` and `ownershipVerified` are additive. New frontend tolerates an older backend without these fields. New backend preserves legacy connection-test semantics through the normal expiry window. Authentication-email code, keys and API contracts are unchanged.

## Validation and release gates

Final scoped implementation validation PASS. The successful diagnostic run does not retroactively pass the failed earlier capture run or establish its root cause. A local review commit is appropriate; unrestricted production sending remains NO-GO pending the production checks and residual risks below. Early backend compilation caught an optional-evidence TypeScript narrowing issue, fixed with an explicit presence guard. Prisma validation initially failed because the clean worktree deliberately lacked DATABASE_URL; it passed using a non-connecting validation-only placeholder. DNS inspection failures remain documented above. No failing assertion was removed or skipped and no automatic retry wrapper is used.

| Check | Actual result |
| --- | --- |
| Fresh isolated dependency installs, frontend/backend builds and TypeScript | PASS; only tldts and tldts-core added; Prisma version unchanged |
| Prisma generation/schema validation | PASS; existing 17 migrations sufficient, no schema/SQL change |
| Final unit/security suite | 192/192 passed, zero skipped |
| Browser/authentication/sending | 35/35 passed, zero retries; desktop/tablet/mobile, existing light/dark checks, built security headers and two fail-closed callback checks |
| Final provider evidence PostgreSQL | 8/8 passed, including tenant binding, concurrent evidence merge, selector change race, independent ownership and visible P1001 classification |
| Final managed onboarding / Resend / dispatch activation | 15/15, 14/14 and 11/11 passed |
| Broader auth / invitation / M1–3 API / campaign integration | 11/11, 7/7, 29/29 and 10/10 passed |
| Instrumented sending / Google integration | 17/17 and 18/18 passed; unchanged full 10,000-recipient capture completed with the original assertions |
| Historical capture failure | NOT PASSED: earlier run captured 9,999/10,000; original exception unavailable; not reproduced in the instrumented run |
| Original database | Full public-table counts/digests unchanged; local email_saas remains 14 migrations/79 tables |
| Test isolation | New retained local databases only, 17 migrations/84 public tables; no production connections or real email |

The final rebuilt backend includes the DKIM-selector race guard and explicit legacy policy-discovery label. The final focused/database run used `campaignos_launch_1795201886109_d6f1d3450e`. Evidence is retained in `.tmp/provider-readiness-unit-final.log`, `.tmp/provider-readiness-validation-diagnostic/result.json` and per-suite logs; earlier failed runs remain in their separate directories. Browser artifacts are ignored under the release worktree's `frontend/test-results/provider-authentication`, including an inspected 390px screenshot with no horizontal document overflow. These checks cover the named routes and suites; they do not claim every production dashboard action or actual message authentication was tested. Automation/experiment PostgreSQL suites were not rerun for this scoped change; their unit/security coverage passed.

An initial isolated regression correctly stopped on an inconsistent legacy mock: the provider domain was labeled verified while its required records remained pending. Four onboarding checks failed directly or consequently. Only the mock response was corrected to make record statuses track its existing providerVerified variable; every assertion was retained. The failed database/results remain under `.tmp/provider-readiness-validation`. The corrected run uses a different isolated database and evidence directory, `.tmp/provider-readiness-validation-corrected`. No live provider result was invented or overwritten.

The broader corrected run subsequently failed the unchanged 10,000-recipient capture assertion: the job was COMPLETED with 9,999 CAPTURED and one FAILED recipient (`RENDER_OR_CONFIGURATION_ERROR`). Aggregate read-only inspection of its retained isolated schema confirmed no unsubscribe token and no submission timestamp for that failure. The existing CAPTURE exception handler discards the original error, so P1001 is not a confirmed cause. That path does not execute the new SMTP/Resend readiness policy. No assertion is weakened and this failed run is not marked passed. A separately identified diagnostic run adds isolated-only wrappers that log stage and allowlisted error code/category, then rethrow into the unchanged application handling. It performs no automatic error retry, uses a fresh test database and retains the failed database. That run passed 17/17, including all 10,000 captures, and logged no isolated sending-failure entries or runtime Prisma error codes. The earlier failure remains an unresolved reliability risk; no worker fix or root-cause resolution is claimed. Retain its schema `campaignos_test_1795200971385` in `campaignos_launch_1795200542997_b82c5a2e3d` for further investigation before unrestricted activation.

The historical original-tree environment checksum comparison found `backend/.env` had changed before this task: its last modification was 16:48:09 UTC, while the new worktree was created at 18:27:42 UTC on November 20 (21:48 and 23:27 Pakistan time). It was not changed by this work. The historical snapshot was preserved, a separate metadata-only current-task environment baseline was recorded, and the integration runner independently captures/checks its starting environment bytes. The frontend environment, original 50 pending files and all original protected source files still match the historical source checkpoint.

The fresh backend dependency audit reports four high findings (`@prisma/config`, `deepmerge-ts`, `effect`, `prisma`), 14 moderate, one low and zero critical. Neither new suffix parser package has an audit finding. These existing advisories are not remediated or hidden by this release.

## Exact release scope

- `PROVIDER-DOMAIN-READINESS.md`
- `backend/package.json`
- `backend/package-lock.json`
- `backend/src/sending/domain-authentication.ts`
- `backend/src/sending/domain-dns.ts`
- `backend/src/sending/domain-onboarding.service.ts`
- `backend/src/sending/resend-campaign.ts`
- `backend/src/sending/sending-setup.service.ts`
- `backend/src/sending/sending.service.ts`
- `backend/src/sending/dispatch-readiness.ts`
- `backend/test/domain-authentication.test.cjs`
- `backend/test/domain-authentication-postgres.cjs`
- `backend/test/domain-onboarding-postgres.cjs` (consistent mock only; assertions unchanged)
- `frontend/components/sending/domain-authentication-evidence.tsx`
- `frontend/components/sending/domain-onboarding.tsx`
- `frontend/components/sending/sending-dashboard.tsx` (approved narrow exception)
- `frontend/test/campaign-dispatch.spec.ts`

## Controlled deployment and rollback

1. Review the exact release, dependency additions and current backup evidence. Keep backend auto-deployment controlled and campaign sending suspended; perform a current read-only queue check before any backend restart/activation. Recognizing a valid inherited DMARC policy can remove an existing DNS blocker for queued jobs, so verify the effective sending hold before deploying the backend.
2. Deploy frontend first, then backend after separate approval. No new environment variable, Prisma schema edit or migration is introduced; the existing 17-migration production schema is sufficient. Preserve current keys and feature flags.
3. Without sending, recheck the workspace ownership proof and current provider connection. Confirm provider evidence, raw probes and inherited DMARC source are accurately distinguished. Verify existing signup/login, tenant isolation, integrations and dashboard routes with authorized smoke tests.
4. If later authorizing an internal live test, inspect queues and obtain separate approval. Validate recipient authentication headers independently; never equate provider acceptance with delivery or alignment. Do not unsuspend automatically.
5. On code rollback retain migration history, provider resources, credentials and checkpoints. The previous code tolerates the additive response/JSON fields, but its next generic DNS check can replace `dnsEvidence` and discard the new derived provider details. Those details can be reconstructed by retesting after re-upgrade; they are not credentials or provisioning checkpoints. Preserve audit/backup evidence if needed. No DNS rollback, database restore, resource deletion or key rotation is required. Keep sending held if readiness is uncertain.

Production GO/NO-GO depends on final local validation, production no-send verification, current sending/queue controls and independent security clearance. Google clearance remains unconfirmed. This change alone does not authorize sending or resolve that warning.

Primary references reviewed: [Resend domain response](https://resend.com/docs/api-reference/domains/get-domain), [custom return-path](https://resend.com/changelog/custom-return-path), [legacy DMARC discovery](https://www.rfc-editor.org/rfc/rfc7489.html), [current DMARC standard and tree walk](https://www.rfc-editor.org/rfc/rfc9989.html), [tldts PSL parser](https://github.com/remusao/tldts).
