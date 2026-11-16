# CampaignOS security investigation

Investigation dates: **November 15–16, 2026**. Changes remain **not deployed**. The site has **not been cleared as safe**. See the latest production-readiness section for the confirmed private-IP rewrite error, current dependency audit and release gates; earlier findings describe the checkout/deployment at their recorded times. Google's warning remains unresolved pending evidence-based remediation and owner review.

## Outcome and evidence boundaries

- **User-provided Google evidence:** suspected social engineering/deceptive content; “Some pages on this site are unsafe”; last updated November 14, 2026. No Search Console sample URLs or authenticated Security Issues report were available. This investigation did not independently obtain Google's underlying detection evidence.
- **Confirmed availability defect:** the Vercel `/api` routes return 404 while the supplied Railway backend serves the corresponding API routes. This explains a reproducible route to the signup “Request failed” message. It does not establish why Google flagged the site.
- **Confirmed security weaknesses:** vulnerable backend dependencies, unrestricted production registration in the original controller, missing authentication abuse controls, missing browser response protections, and OAuth proxies hardcoded to localhost with unchecked upstream redirects.
- **No confirmed malicious payload, production secret leak, credential exfiltration destination, or operator-account compromise was identified in the reviewed material.** This is a bounded negative finding, not proof that the deployment or historical content is clean.

Frontend: `https://email-campaign-five.vercel.app`. Backend: `https://email-campaign-production-0b690c2e.up.railway.app`.

Raw HTTP diagnostics used ordinary TLS validation, bounded responses, no redirect following, no cookies or authorization headers, and no script execution. Two empty-object signup probes contained no name, email or password. The reviewed handler rejects a missing email before database access. No successful signup, login, OAuth connection, email send, tracking-token visit, database operation, migration, deployment, Git push, or Google review submission was performed.

## Repository provenance and inspection

The checkout was clean before investigation at **`379a9582143e740d617e7c16fead491cb04921f4`**. A non-secret baseline and copies of the affected original files were preserved in `.checkpoints/security-investigation-20261115/`. Git history contains four reachable commits:

| Commit | Change |
| --- | --- |
| `86b6cfe` | Initial application, Milestones 1–8, November 14 |
| `a0238b2` | Adds existing Prisma migration SQL for Railway |
| `5e2e579` | Railway listener/PORT configuration |
| `379a958` | Configurable Vercel API rewrite origin |

The deployment-related diffs were reviewed. The listener uses `0.0.0.0` and `PORT`; these are appropriate for Railway, not evidence of a backdoor. No unexpected pre-existing working-tree changes or active non-sample Git hooks were found. The configured remote host is GitHub, with no URL credentials or query parameters. This small history does not independently authenticate the large initial import, remote account activity, unreachable objects, or the deployed commit.

Inspection combined tracked-file inventories (301 files), source pattern scans, manual review of the app entry points, authentication, OAuth, API rewrite, rendering, tracking and import paths, plus credential-format scans across the four reachable commits. The history scan covered 168 relevant text files per commit; it was not an exhaustive forensic scan of every binary or object. Assignment-pattern matches were reviewed without printing credential values. Actual environment files are ignored and not tracked. Matches in example configuration and isolated test fixtures were distinguished from production credentials. The tracked SMTP private-key fixture is documented as a deliberately untrusted, loopback-only self-signed test fixture; its presence alone does not establish a production key leak. No fixture key value is included here.

The oddly named tracked root file `tones 1 to 8` is a newline-separated repository file inventory, not an executable or encoded payload. Existing migration/test helper scripts invoke local tooling; they were inspected, not run. Integration helpers load `.env` and can create or migrate QA schemas, so they were deliberately excluded from this investigation's test commands. No dependency installation, lifecycle script execution, `npm audit fix`, Prisma upgrade, or Docker introduction occurred.

## Confirmed findings

### F1 — Production frontend API routing failure (high operational impact)

Bounded public probes recorded at `2026-11-15T12:28:18Z`:

| Request | Vercel | Railway |
| --- | --- | --- |
| GET `/api/health` | 404 | 200, CampaignOS health payload |
| GET `/api/auth/me`, no session | 404 | 401, `Sign in required` |
| POST `/api/auth/signup`, body `{}`, Origin set to frontend | 404 | 400, `Email required` |

The three Vercel responses in that probe had the same 68-byte body and SHA-256 `8bb8fb879d5478fc85c254e03c7f714099ae37aa1d696396d74601c045d0224b`. A later metadata-only classification at `12:42:00Z` still returned 404, with a 99-byte non-JSON response containing the known phrase “could not be found.” Response size/content varied between observations; no successful API response was observed through Vercel.

`frontend/lib/api.ts` sends relative `/api/...` requests with same-origin cookies. The original helper displayed “Request failed” when an unsuccessful response lacked a usable JSON `message`, hiding useful routing context. The comparison demonstrates that this symptom can occur before credential validation through the frontend. It does not diagnose a valid user's full registration transaction or prove there are no additional backend issues.

`frontend/next.config.ts` originally accepted `API_PROXY_ORIGIN` without validation and silently defaulted to loopback. `NEXT_PUBLIC_API_URL` is not used by this helper. Local environment settings are not evidence of cloud settings. Missing/wrong Vercel build-time origin, a stale deployment, or a platform routing override remain hypotheses until the owner inspects production configuration and logs. The successful Railway empty-body response shows this probe passed its current origin policy; it does not justify weakening that policy or adding wildcard CORS. Vercel external rewrites preserve the browser-facing origin. [Vercel rewrite documentation](https://vercel.com/docs/routing/rewrites).

**Local fix:** shared server-only origin validation now requires explicit configuration on Vercel and rejects remote HTTP, loopback on Vercel, embedded credentials, path suffixes, queries and fragments. Local loopback development still works. API errors now identify unavailable routes/services by HTTP status, avoid reflecting arbitrary proxy HTML, and reject malformed successful JSON responses. No cloud environment value was changed.

### F2 — OAuth callbacks target localhost and trust upstream redirect (medium)

Both dedicated callback routes originally forwarded to `127.0.0.1:4000`, independently of the generic rewrite. They also copied an upstream 303 Location without checking its destination. This is a confirmed production routing defect and a redirect trust-boundary weakness; there is no evidence it was exploited. The backend's reviewed callbacks construct redirects using configured application origins rather than accepting a user-supplied redirect target.

**Local fix:** Google and Postmaster now share the validated backend origin and callback proxy. Only redirects back to the incoming application origin, without URL credentials, are forwarded. Rejected redirects do not forward cookies. Timeout, manual redirect handling, no-store, no-referrer, and omission of OAuth codes/cookies from logs remain enforced. Error responses contain no provider response details. Preview domains differing from the configured application origin intentionally fail closed.

### F3 — Registration and authentication are not ready for unrestricted production use (high)

The original signup endpoint creates accounts immediately after syntax/password checks. It has no registration gate, ownership verification or signup throttling. The direct Railway empty-body probe reached validation; a real registration was not attempted. Login has no application-level rate limiting or lockout. Recovery, MFA, refresh-token rotation and server-side JWT revocation are not implemented in this checkout. Extra configuration variable names do not implement these controls. Whether an external WAF imposes limits was not available to inspect.

Existing controls were retained: bcrypt hashing, minimum signup password length, HS256 verification with issuer/purpose checks, startup JWT-secret length validation, HttpOnly/SameSite session cookies, Secure cookies in production, exact APP_ORIGIN checks, cross-site mutation rejection, and database-backed workspace membership/role checks. Stateless sessions last eight hours; logout clears the browser cookie but cannot revoke a copied JWT. Signup trims passwords while login compares the supplied string; this can confuse users with surrounding whitespace. No stored password or secret was changed to address it.

**Local fixes:** signup now returns 403 before any database access when `NODE_ENV=production`. The production frontend defaults to existing-user login and does not offer public account creation. Deployment must explicitly use production mode; its actual cloud value was not inspected. No public-registration enabling switch was added. A short form notice distinguishes CampaignOS passwords from Google passwords. Malformed percent-encoded session cookies now produce unauthenticated responses rather than an uncaught decoding error. Missing login throttling and the other authentication gaps remain unresolved and require a separate tested implementation before broad exposure.

### F4 — Backend dependency advisories (high; exploitability varies)

Read-only registry audits on November 15, using existing locks and the official npm registry:

| Project | Critical | High | Moderate | Low | Total |
| --- | ---: | ---: | ---: | ---: | ---: |
| Frontend | 0 | 0 | 0 | 0 | 0 |
| Backend, including development dependencies | 0 | 10 | 12 | 5 | 27 |

Counts are npm's affected-package findings, including inherited dependency chains, not 27 independently demonstrated attacks. Full sanitized advisory ranges, URLs and fix suggestions are in the evidence JSON. Locked frontend versions include Next 15.5.29 and React 19.3.1. Both lockfiles resolve packages through `registry.npmjs.org`; this alone does not authenticate package contents or prove a supply chain is uncompromised. Deployed dependency versions were not attested.

Priority backend paths:

| Locked component | Finding / reachability assessment |
| --- | --- |
| body-parser 1.20.4 | High: compressed-body process-crash advisory; global parsers originally accepted compression before routing/authentication. Concrete exposed parsing path in source. |
| Nest platform-express 10.4.22; multer 2.0.2 | High inherited multipart findings. No Multer interceptor was identified in the reviewed import route; imports use bounded JSON/base64. Installed risk remains, but a working multipart exploit was not demonstrated. |
| Nest core 10.4.22 | Moderate SSE field injection. Advisory requires attacker-influenced SSE type/id; no such application mapping was identified. This is not proof of an authentication bypass. |
| qs 6.14.3 | Moderate parsing/stringification advisories; extended URL-encoded parsing is enabled. Specific exploit conditions were not exercised. |
| file-type 20.4.1 | Moderate malformed-file/infinite-loop and archive advisories. Actual parser call-chain exposure requires further tracing. Existing XLSX size/ZIP/formula checks reduce some import risks, but do not replace dependency remediation. |
| ExcelJS 4.4.0 → uuid 8.3.2 | Moderate inherited uuid advisory. Do not apply npm's suggested ExcelJS downgrade blindly. |
| Prisma / @prisma/config 6.19.3 → deepmerge-ts 7.1.5 | High dependency findings, primarily tooling/configuration exposure; production reachability is not established. Prisma was not upgraded. |
| Nest CLI 10.4.9, glob 10.4.5, picomatch 4.0.1, tmp 0.0.33 | High development-tool findings. These are distinct from a confirmed remotely exploitable frontend route. ExcelJS's nested tmp 0.2.7 is a different installed version. |

Other reported packages: `@angular-devkit/core`, `@angular-devkit/schematics`, `@angular-devkit/schematics-cli`, `@nestjs/common`, `@nestjs/schematics`, `ajv`, `deepmerge`, `external-editor`, `fork-ts-checker-webpack-plugin`, `inquirer`, `minimatch`, and `webpack`. Some are inherited reports with no direct advisory in the npm node; consult the saved dependency chains/ranges before assigning application exploitability.

**Local mitigation:** all JSON and URL-encoded request parsers, including the raw-signature webhook parser, now use `inflate: false`. Unsupported compressed requests return a sanitized 415. The body-parser advisory explicitly recommends this workaround when compressed requests are unnecessary. Ordinary JSON and webhook raw bytes/size limits are regression-tested. This intentionally removes compressed request-body support and may require clients/providers using compression to send ordinary bodies. It does not eliminate the installed package finding or the other advisories. No exploit payload was sent to production. [body-parser advisory and workaround](https://github.com/advisories/GHSA-27r3-jxmh-p828). [Nest SSE advisory and preconditions](https://github.com/advisories/GHSA-36xv-jgw5-4q75).

Dependency versions and lockfiles were left unchanged: several suggested fixes involve framework major versions, a library downgrade or Prisma changes. Those need a separate compatibility-reviewed patch and regression run; the backend audit must **not** be described as clean.

### F5 — Missing browser protections and incomplete public trust information (medium/low)

Live frontend responses had HSTS, but did not include CSP, X-Content-Type-Options, X-Frame-Options, Referrer-Policy or Permissions-Policy in the observed responses. Public `/privacy` and `/terms` returned 404. Source has no corresponding pages, operator identity/contact disclosure, or public policy text; the auth screen identifies itself as a local development release. These are confirmed deployment/readiness gaps, not proven Google classification signals. Operator/legal details were not invented.

**Local fix:** Next response headers now add nosniff, frame denial, no-referrer, disabled camera/microphone/geolocation, and CSP restrictions for base URI, objects, framing and form actions. This is a deliberately partial CSP: it does not restrict script/connect/image destinations. A nonce-based script policy and compatibility testing remain future work. The local browser check verified these headers and that the login UI works with them; the deployed responses remain unchanged.

## Pages, embedded content, scripts and URLs

The app exposes one frontend page with client-side dashboard sections, a root layout, and two OAuth route handlers. Authentication forms submit to the relative CampaignOS API; no offsite password POST, hidden installer, executable download, service-worker registration, analytics beacon or app-source `dangerouslySetInnerHTML` was identified. Theme/sidebar preferences use browser storage; session credentials are not stored there in the reviewed code. Fonts are bundled through Fontsource. CSS URL inspection found an inline SVG select icon, not an external script/CDN import. No public asset files introducing external executable resources were found.

Campaign, onboarding and experiment HTML previews use `sandbox=""` frames. The document renderer escapes text, validates block properties/URLs, and does not accept arbitrary scripts. Explicitly loading external email images can still contact customer-selected HTTPS hosts; URLs/content in existing customer records were not read or certified safe. Preview sandboxing is not a guarantee that a customer's linked website is trustworthy. Experiment previews permit their rendered external images; this privacy exposure remains worth reviewing.

Google authorization is initiated through a backend-generated `accounts.google.com` URL, with state, PKCE, nonce and browser/session bindings; token exchange/signature verification and encrypted token storage are present in source. Relevant tests use mocks. No Google password is requested by the integration form. Source destinations include official Google identity/Gmail/Postmaster APIs and `dns.google`, local development hosts, example template links and package documentation/funding URLs. No unexpected exfiltration hostname was confirmed. Signed tracking redirects require stored links and current allowed public HTTPS hosts; that limits an open-redirect class of abuse but does not establish the safety of every allowed destination. Tracking links were not visited because doing so can record events.

The live root returned 200, initially rendering a loading screen before client authentication discovery. Its seven script sources were same-origin `/_next/static/chunks/...`. All seven were fetched as inert text (about 838 KB total), not executed. Four byte-for-byte matched existing local `.next` artifacts. Other filenames were absent locally, so no match was asserted. No private-key/AWS-key format markers were detected. URL literals included React/Next documentation, an example template link, polyfill feature-test strings and `vercel.live` in the webpack runtime. Literal presence does not mean a request executed. Library bundles include HTML-rendering implementation identifiers; these are not evidence that app code injects arbitrary HTML. No full source-map or deployed-build provenance verification was completed.

## Possible explanations for Google's warning — not confirmed

1. **Deceptive or abusive content on an unobserved/historical URL**, including customer-selected links/resources, a prior deployment, or compromised cloud configuration. No sample URL or historical deployment evidence was available to test this.
2. **Confusing account/integration presentation or incomplete service identity/policies.** The public prototype signup and Google integration deserve clearer identity/privacy disclosures, but missing policy pages or a login form do not establish social engineering by themselves.
3. **A deployment/account/supply-chain compromise outside the local checkout.** No such compromise was confirmed; account access, deployment logs, build provenance and prior cloud artifacts remain uninspected.
4. **A classification mistake.** Still possible, but there is insufficient evidence to conclude this or request review on that basis.

Google documents both deceptive page content and embedded third-party resources as possible social-engineering sources, and directs owners to Search Console Security Issues for affected examples. The absence of malicious content in a few unauthenticated responses cannot rule out targeted, historical or selectively served content. [Google social-engineering guidance](https://developers.google.com/search/docs/monitor-debug/security/social-engineering).

## Validation actually performed

| Check | Actual result |
| --- | --- |
| Backend `npm run build` | Passed, including rebuild after parser mitigation |
| Frontend `npm run build` with `NEXT_DIST_DIR=.next-security` | Passed; root 98.5 KB, first-load JS 201 KB; OAuth routes built |
| Backend TypeScript | Passed |
| Frontend TypeScript | Passed, including final check after restoring generated config |
| `node --test test/*.test.cjs` | **99 passed, 0 failed, 0 skipped** on final run; no DB integration suite run |
| Added security checks | Origin configuration rejection, rewrite/headers, both OAuth redirect boundaries, API error behavior, production registration before DB, malformed-cookie handling, origin enforcement, compressed-body rejection and signed-webhook raw-byte preservation |
| Local headless UI | Passed at 1440 and 390 px, all API calls mocked, external requests blocked by harness, no page errors/overflow; login visible, public signup closed, security headers present |
| Registry audits | Frontend zero findings; backend 27, unresolved as detailed above |
| Public route comparison | Railway health/session/missing-email responses normal; Vercel API consistently 404 in observations |

The first run of the new isolated test harness had two failures caused by incomplete mocks (`process.cwd` and configuration environment binding). The harness was corrected; the subsequent full suite passed 98 tests, then **99** after the parser test was added. Those initial failures were not marked as application passes. Builds temporarily modified Next-generated TypeScript support files; those generated-only changes were restored, including the tracked incremental-build cache. Protected environment-file digests matched their earlier investigation values at final verification; no values or digests are reproduced here. No production Safe Browsing interstitial was bypassed; the browser check visited only the isolated localhost build. Existing database-backed regression, load and full credentialed account tests were excluded to preserve customer records and avoid running old schema-creating helpers against a potentially production connection.

Storage: native Windows checks reported **C: 0 bytes free**, D: approximately **117 GB free**. The command runner initially/intermittently failed before launching with `helper_log_failed` / Windows error **112** while writing its setup log. Commands subsequently ran successfully; moving process temp cannot reconfigure that runner-owned setup log. No C: cleanup or PostgreSQL relocation was attempted. `D:\DevTools\temp`, `D:\DevTools\npm-cache`, `D:\campaign-os.logs\security-investigation`, and `D:\campaign-os\test-results` were created/used as applicable. Tests/builds set TEMP, TMP and TMPDIR to D:. No disk-intensive database test was run. Existing PostgreSQL configuration/data were untouched.

Sanitized evidence is stored under **`D:\campaign-os.logs\security-investigation\`**: `source-scan.json`, `history-scan.json`, `public-http.json`, `routing-http.json`, `proxy-error-classification.json`, `served-scripts.json`, both dependency-audit JSON files, `unit-tests.txt`, `browser-check.json`, and local frontend startup output. Earlier evidence was copied from the repository's ignored `.logs` folder after the D: paths were specified. No response cookies, submitted credentials, private keys or environment values are included in the report/evidence. The scripts under `backend/scripts/security-*.cjs` reproduce bounded diagnostics or isolated checks; they are not wired into application startup/deployment.

## Remaining work and owner follow-up

1. Obtain Search Console Security Issues examples and timestamps through the owner's account. Inspect those exact resources, linked destinations and historical deployments without bypassing the warning. Preserve evidence before any further remediation. No review was submitted.
2. Inspect Vercel's production root directory, build commit, rewrite output, domain mappings, platform rules and scoped build/runtime environment. The intended server-only origin is the supplied Railway HTTPS origin **without `/api`**. Inspect Railway's exact APP_ORIGIN, production NODE_ENV and allowed callback configuration without sharing secrets. Do not relax origin checks. No cloud settings were changed here; a future deployment requires separate authorization.
3. Review cloud/GitHub access and audit logs, team members, OAuth apps and unexpected deployments. No cloud-account attestation was available. If an actual secret leak is established, handle revocation through a controlled owner-led incident process; no speculative secret rotation was attempted.
4. Remediate the backend dependency findings with reviewed compatible versions and regression testing. The parser workaround is partial mitigation. Add persistent login/abuse limits and implement ownership verification/recovery/session lifecycle before reconsidering public registration. Keep registration and live sending closed.
5. Supply accurate operator, support, privacy and terms information; review external images/links and permitted tracking hosts under an explicit abuse policy. Add a full CSP only after testing the app's rendering and integration needs.
6. After an authorized deployment, repeat non-credentialed API/header checks and isolated security regressions, then evaluate Search Console remediation evidence. Neither this local report nor a successful build establishes that Google's warning should be removed.

**Disposition:** investigation and limited local hardening completed; the production routing defect, dependency remediation, cloud provenance checks, authentication readiness gaps and Safe Browsing attribution remain open. No claim of a false positive or production security clearance is made.

## Follow-up: Milestone 7.5 local implementation — November 15, 2026

The preceding sections record the original investigation. The subsequent implementation in [MILESTONE-7.5.md](MILESTONE-7.5.md) now addresses the local authentication gaps: restricted registration with real verification, single-use hashed reset tokens, separate off-by-default transactional email, TOTP and one-time recovery codes, database-backed revocable sessions, throttling, audit events and responsive account-access/security pages. Legacy users retain their accounts/hashes/memberships and are not automatically marked verified. Existing stateless cookies require fresh login after rollout. These changes are **not deployed**, so they do not establish that production has these controls or that Google Safe Browsing is resolved.

Compatible locked dependency fixes updated body-parser to 1.20.9, qs to 6.16.1 and the existing picomatch 4.x instance to 4.0.4. The new audit reports **24 backend package findings: 8 high, 11 moderate, 5 low, 0 critical**, down from 27/10 high. Prisma/client remain 6.19.3. The other runtime/tooling advisories remain; no general security clearance is claimed. Original audit evidence was retained separately from the follow-up audit under `D:\campaign-os.logs\auth-7.5\dependency-audit.json`.

Validation: 104 unit tests passed; 11 new authentication integration tests passed in fresh local schemas, with unchanged existing public-schema record counts; the targeted previously failing regression groups passed 75 tests with 3 explicit large-case skips. Existing M1–4 and M6 API groups passed in the initial run. Real browser authentication flows passed at desktop/tablet/mobile widths, with captured mail, no external browser destinations and no customer credentials. The milestone document records the initial failed fixture/harness runs and accidental execution of three isolated QA load cases rather than concealing them. The 10,000-recipient sending failure is not represented as passed.

The additive authentication migration has been validated in local QA schemas only. A preflight confirmed the existing local D: database has 13 applied migrations and only the new auth migration pending. An attempted local application migration stopped before database access because `backend/.env` changed from its starting fingerprint (timestamp `2026-11-15T13:31:15Z`); its origin is unconfirmed. `frontend/.env.local` still matched. No environment file was overwritten/restored, and no existing application or Railway schema was migrated. The owner subsequently said they were unsure about the configuration change and explicitly requested that migration remain pending. Both local application and Railway migrations remain pending at that request. This is separate from the earlier investigation's successful environment-preservation check.

Remaining release requirements include private configuration review, the reviewed application migration, production sender/key provisioning and recovery drills, remaining dependency remediation, verified proxy topology, production API routing, and Google's actual Security Issues examples. No automatic deployment, live email, public-registration enablement or Google review submission occurred.

Follow-up anonymous routing checks at `2026-11-15T15:29:11Z` again found frontend `/api/health` and `/api/auth/me` returning **404**, while the same Railway paths returned **200** and **401**. No scripts ran, redirects were followed, signup requests were sent, or credentials were submitted. This reproduces the routing symptom without identifying its precise cloud configuration cause, and provides no Safe Browsing clearance. Evidence: `D:\campaign-os.logs\auth-7.5\public-routing.json`. Both TypeScript checks, both production builds, Prisma validation and the final whitespace check passed.

## November 16, 2026 — local authentication migration completed

The owner-authorized Milestone 7.5 migration completed on **local** PostgreSQL 18.6 `email_saas` at port 5432, with 14 successful checksummed migrations, an empty post-migration Prisma schema diff, preserved existing application records/credentials and unchanged `.env`/verified backup. The earlier schema-hash blocker was a Windows LF-file versus CRLF-stdout comparison bug, not observed structural drift. Final runs passed 104 unit, 11 auth integration and 132 API regression tests (5 explicit load skips), both builds/typechecks and three browser auth flows with captured email. Earlier launcher/evidence-path/TOTP-fixture failures and their corrections are recorded in [MILESTONE-7.5.md](MILESTONE-7.5.md).

This supersedes the older **local** migration-pending statements only. No Railway access/migration, production deployment, public-registration enablement, live delivery or Google review submission occurred in this completion run. Production routing, flagged-URL attribution, cloud provenance/configuration and remaining dependency findings remain open; local migration success does not establish that production has the new controls or that Google's warning is resolved.

## November 16, 2026 — production readiness and ordered release plan

**Disposition: local Milestone 7.5 is ready as a tested implementation; production release remains blocked.** This preparation used source/lock/migration review, fresh official-registry npm audits and eight anonymous public GETs. No login/signup payload, credentials, email, script execution, redirect-following, Railway PostgreSQL connection, migration, deployment, secret rotation or `.env` change occurred. Railway/Vercel account settings and Search Console were not accessible. Exact variable names, formats, placements, all-14-migration review and full owner checklist are in [MILESTONE-7.5.md](MILESTONE-7.5.md), **Production release checklist**.

### Confirmed findings, separated from unverified causes

| Finding | Evidence / implication |
| --- | --- |
| **Private-IP rewrite target, confirmed** | At `2026-11-16T06:55:23Z` (11:55 AM Pakistan time), Vercel `/api/health`, `/api/auth/me` and `/api/auth/config` returned 404 with **`x-vercel-error: DNS_HOSTNAME_RESOLVED_PRIVATE`**. Vercel defines this as an external rewrite attempting a private-IP connection. Direct public Railway health returned 200 and unauthenticated `/api/auth/me` 401. This is a rewrite-destination failure, not evidence of bad passwords, CORS failure or database corruption. [Official definition](https://vercel.com/docs/errors/dns_hostname_resolved_private). |
| **New auth routes not publicly exposed** | Frontend root returned 200, `/auth/login` returned 404 with matched path `/404`; direct Railway `/api/auth/config` returned Nest JSON 404. New local frontend headers were absent in these samples. Old/wrong deployment configuration is supported by these observations; actual deployed commit/root and precise configured private destination remain unverified. |
| **Resend is implemented** | `backend/src/auth/transactional-email.ts` uses native fetch to fixed HTTPS Resend `/emails`, with gated mode/key/bare sender/APP_ORIGIN. No auth SMTP fallback exists. Campaign SMTP/Gmail are separate. Actual key permissions, sender/domain verification, cloud variables and mailbox delivery remain untested. |
| **Missing local auth configuration, not a cloud inventory** | All 11 inspected AUTH variables are absent from backend/.env. Frontend/.env.local lacks API_PROXY_ORIGIN and includes unused NEXT_PUBLIC_API_URL. No values were printed. Cloud settings could differ; the owner must inspect them privately rather than copying local files. |
| **Auth-mail retry idempotency gap** | Retry regenerates token/payload, invalidates prior tokens and changes idempotency key per attempt. An ambiguous accepted request can be resent with a new key and leave an earlier link invalid. The header alone does not give one logical email exactly-once behavior. Fix secure same-key/same-payload retry handling and test ambiguous responses before broad email rollout. [Resend semantics](https://resend.com/docs/dashboard/emails/idempotency-keys). |
| **Fresh dependency findings remain** | Backend **24 affected-package findings: 8 high, 11 moderate, 5 low, 0 critical**; frontend **0**. Eight high rows include inherited chains, not eight demonstrated exploits. No package install/upgrade/audit-fix occurred. |
| **Railway migration compatibility conditional** | All 14 SQL files (2,368 lines) were reviewed and have succeeded locally on PostgreSQL 18.6. No Railway-specific syntax blocker found. Full history contains data backfills, FK/index replacement, enum/function/trigger changes; only new auth SQL is purely additive. Production version/history/ownership/data and fresh production backup are not verified. Never replay all 14 blindly. |

**Unverified hypotheses:** an older loopback fallback, a private Railway API hostname or a stale build may explain the private-IP target. These are not confirmed environment values. The new error header identifies the failure class but does not identify Google's deceptive-content trigger. No sample flagged URLs or cloud compromise/provenance evidence was obtained. Keep the Google issue separate; neither fixing the rewrite nor local tests warrants a false-positive or clearance claim.

### Exact routing remedy, for later authorized execution

Owner should verify the project/alias serving `email-campaign-five.vercel.app`, intended source commit, Root Directory **`frontend`**, Next.js framework/build and any dashboard rewrite/output overrides. Configure **Vercel Production `API_PROXY_ORIGIN=https://email-campaign-production-0b690c2e.up.railway.app`**, without `/api`, credentials or internal hostnames. The reviewed rewrite maps `/api/:path*` to this public origin plus `/api/:path*`; the shared callback proxy uses the same server-only setting. Build a new deployment from the reviewed source after separate authorization—an existing deployment does not change when its environment settings change. Keep both explicit Google/Postmaster callback routes. Do not disable Vercel private-IP protections, weaken authentication/CORS/cookies, or expose PostgreSQL to make the rewrite work. Railway's **private database** reference is appropriate within Railway; it is not an HTTP API origin for Vercel.

After an authorized backend migration/release and frontend rebuild, verify `/auth/login` 200, proxied health 200, auth config 200 with registration closed and `/api/auth/me` 401 without a cookie. Current route absence means a new auth rollout must not be represented as already deployed.

### Required dependency work

- **Runtime multer 2.0.2 → Nest platform-express 10.4.22:** investigate a tested scoped update to **2.5.0 or newer patched compatible 2.x**, or a coordinated maintained Nest update. The latest high advisory is patched in 2.5.0. No Multer interceptor was found in source, so exploit reachability is unproven, not proven safe. [Multer advisory](https://github.com/advisories/GHSA-q7qp-rjg7-q26m).
- **deepmerge-ts 7.1.5 → @prisma/config → prisma 6.19.3:** recursive-object stack exhaustion; published patch **8.0.0**. Seek a compatible backport or reviewed/tested scoped fix; do not automatically upgrade Prisma/client or force a breaking dependency override. Lock metadata includes these nodes outside a dev-only classification, so verify actual runtime and migration artifacts. [Deepmerge advisory](https://github.com/advisories/GHSA-ggr8-5vv4-36mx).
- **Build chain glob 10.4.5 and tmp 0.0.33, inherited by Nest CLI:** high command-mode injection patched at **glob 10.5.0 / 11.1.0**, and tmp path traversal patched at **0.2.6**. Upgrade compatible parents or test narrowly scoped overrides; build/dev placement does not remove supply-chain risk. Other moderate glob/minimatch advisories remain after the high-only fix. [Glob advisory](https://github.com/advisories/GHSA-5j98-mcp5-4vw2), [tmp advisory](https://github.com/advisories/GHSA-ph9p-34f9-6g65).

These chains account for high inherited parent rows `@nestjs/cli`, `@nestjs/platform-express`, `@prisma/config` and `prisma` as well as the root packages. Npm's suggested Nest major upgrade and ExcelJS downgrade are not safe automatic fixes. Preserve the locked Prisma/client version unless separately approved; verify transitive installed versions, run clean builds/security regressions and audit both build and production-pruned artifacts after remediation. Moderate Nest SSE injection and remaining findings are not covered by the earlier parser mitigations. If compatibility blocks a fix, record precise reachability and the release decision; do not mark it resolved.

### Security and operational gates

Railway alone needs the actual auth-email API key/sender, MFA key-ring/active ID, existing JWT/database/connector secrets, exact APP_ORIGIN and verified proxy configuration. Vercel needs only the public server-side API proxy origin for this feature, with its normal platform production settings. Do not expose backend values as NEXT_PUBLIC variables, reuse campaign keys for MFA, rotate existing keys, or add fictitious RESEND/SMTP settings that the adapter does not consume. The source-derived environment tables in MILESTONE-7.5.md are authoritative.

Cookie checks must prove Secure + HttpOnly + Lax + host-only Vercel scope and Cookie/Set-Cookie forwarding, no-store, exact Origin/CSRF rejection and server-side session revocation. No app.enableCors is present; same-origin rewrites do not need wildcard CORS. Proxy-hop default 0 groups users behind an ingress; blindly trusting 2 hops can accept spoofed client headers on a shorter direct backend path. Verify actual topology and header provenance or implement restricted trust. Subject/network rate limits exist, but edge/cost/CPU limits and auth-record retention remain release work. Current CSP is incomplete for script execution.

MFA needs dedicated backed-up keys and validated recovery access on every replica; retained recovery codes can work during key outage, but email-only support bypass is not implemented or acceptable. Verify clock skew/replay and key restore in staging. Resend's success state is not proof of inbox delivery: response IDs are discarded and no Resend auth-delivery webhook/admin queue API exists. Review pending mail before enabling it, test actual owned-mailbox receipt and provider DNS/authentication, and add retry/queue/provider visibility. No live provider test occurred here.

Existing application workers also need a release hold: actual probe gate is **VERIFY_SMTP_ENABLED**, not similarly named test-era aliases; analytics automatic work defaults on and includes expiry deletion. Keep ANALYTICS_AUTOMATIC_ENABLED=false during the window until retention is reviewed, and retain the sending suspension plus campaign/Gmail/probe/automation/experiment/tracking/Postmaster/DNS switches listed in the milestone plan. The sending poller is unconditional; inspect pending jobs instead of assuming a false external-send flag freezes all maintenance.

### Ordered production release plan

1. **Review and freeze the artifact.** Include the currently untracked completed auth source/migration in a reviewed commit; never commit `.env`, backups, test secrets or engine overrides. Resolve high advisory chains and retry semantics in isolated changes and rerun the affected tests/audits. The successful local test report remains baseline evidence, not evidence of the later fixes.
2. **Verify cloud provenance and Google evidence.** Privately check actual Vercel/Railway project/root/environment/commit, access/build history and settings; obtain Search Console flagged URL samples. Keep production signup closed and do not automatically submit a review.
3. **Configure staging and backend secrets.** Use isolated data and a supported Linux/Node runtime, generate Prisma engines on that runtime, reproduce builds/tests and exercise verified proxy/cookie/origin behavior. Preserve current DB/JWT/connector key rings; provision dedicated MFA keys and recovery access. Use the exact environment tables rather than copying local .env or QA process variables.
4. **Provision Resend, still off.** Verify an owned auth sending domain and provider DNS, least-privilege key, bare From address and SPF/DKIM/DMARC. Disable provider link/open tracking on password/verification links. Keep AUTH_EMAIL_MODE=off and AUTH_EMAIL_DELIVERY_ENABLED=false until a separately authorized canary; review the existing mail queue before enabling it.
5. **Verify and rehearse the actual Railway pending range.** Privately check server/database/schema, supported version/UUID/PLpgSQL, roles and every migration checksum/finished state. Take/restore-test a fresh production backup, with an authorized operator able to access it. If history/drift is unknown, stop for a reviewed baseline plan; do not auto-resolve, reset or run local-only scripts against Railway. Rehearse exactly the pending SQL and record preservation on an isolated restore.
6. **Obtain release authorization and apply the reviewed range later.** Hold all live features and retention maintenance. Use a one-shot/pre-deploy `prisma migrate deploy` before new API startup with bounded waits and preserved evidence. Stop on failure; no blind retries or destructive down migrations. None of this was executed here. [Railway pre-deploy behavior](https://docs.railway.com/deployments/pre-deploy-command).
7. **Release backend then corrected frontend later.** Verify production NODE_ENV/PORT and holds, preserve exact OAuth callbacks, set the public Vercel API origin and build/promote the reviewed commit. No localhost/private rewrite, wildcard CORS, insecure cookies or customer DB endpoint in frontend configuration.
8. **Run closed-registration smoke and controlled email/MFA canary.** First anonymous route/header checks, then only expressly approved owned test accounts. After retry fixes/queue review, separately authorize real transactional delivery and verify provider acceptance, actual inbox receipt, link expiry/replay, MFA/recovery and all-session revocation. Do not reset customer accounts, log tokens or enable campaigns with auth mail.
9. **Observe and keep a non-destructive rollback path.** Monitor 5xx/429s, provider/queue failures and limits, cookies, DB locks/pool pressure and key availability. Roll back application/config while retaining schema/data; restore any needed backup into a new recovery database before a separately approved switch. Keep signup closed and Google warning unresolved until evidence supports further action.

Fresh non-secret evidence is under `.tmp/production-readiness/production-readiness-1794812082005/`: backend/frontend audit JSON, public-routing headers/statuses/body hashes, local-config-presence and all-migration inventory. D: temp/cache/output paths were used. No dependencies, application source or configuration were changed; only these documents and ignored diagnostic artifacts were written. Production data, deployments, `.env`, keys and local backup were untouched. Fresh public checks refine the routing diagnosis only; they do not provide Google clearance or prove deployed security controls.
