# Remaining CampaignOS authentication release — November 19, 2026

This local release is based on verified GitHub main
`ef0038705b685e243d662778d5f7e233de378288`. The owner confirms that backend commit
and Migration 15 deployed successfully to Railway. No production database was
queried or changed to establish that claim. This candidate completes frontend
authentication integration; public signup/email/extensions remain held.

## Reviewed scope and original-worktree preservation

All 50 original modified/untracked files were inspected and compared to the base.
27 are already present (normalizing Git CRLF), one is only an EOF difference that
would undo the reviewed backend formatting fix, and five unrelated or local-only
diagnostic files are deferred. The other 17 files plus this report form the exact
18-file candidate below. Every original pending file was copied before work to
`.checkpoints/remaining-auth-1795074731551/`; comparison and a 367-file original
snapshot are retained there. Environment contents were never copied or displayed;
only preservation hashes were recorded. Original files remain untouched.

```text
MILESTONE-7.5.md
README.md
SECURITY-INVESTIGATION.md
LAUNCH-READINESS.md
PUBLIC-AUTH-READINESS.md
FRONTEND-AUTH-RELEASE.md
backend/scripts/test-auth-browser.cjs
backend/test/auth-transport.test.cjs
frontend/app/auth.css
frontend/components/auth/account-security.tsx
frontend/components/auth/auth-portal.tsx
frontend/components/auth/change-password.tsx
frontend/components/auth/password-field.tsx
frontend/components/auth/workspace-mfa-policy.tsx
frontend/package.json
frontend/package-lock.json
frontend/playwright.auth.config.ts
frontend/test/auth-security.spec.ts
```

Already-deployed backend auth source/schema/packages/Migration 15, auth-api.ts and
next.config.ts are excluded because no additional content change exists. The
original extra EOF in auth-completion-postgres.cjs is deliberately not restored.
Deferred: backend/test/analytics-integration.cjs (unrelated mock-date maintenance),
backend/scripts/launch-isolated-validation.cjs, launch-public-review.cjs,
launch-source-review.cjs and backend/test/isolated-launch-preload.cjs (diagnostics
with machine-specific prerequisites). All remain preserved in the original tree.

## Functionality and deployed API compatibility

Signup collects no password/email while config is pending, closed, unreachable or
delivery offline. Password confirmation prevents mismatched signup/reset submits;
show/hide controls retain correct autocomplete semantics and length limits.
Account Security requires verified session loading, adds local QR/manual TOTP setup,
signed-in password change and recent activity. Workspace MFA controls render only
when workspaceMfaPolicyAvailable is true; owners still need server reauthentication.

Calls match ef00387's existing controllers: auth/config, me, sessions, security,
signup/login, verify-email/reset-password, mfa/setup/enable/recover/disable,
change-password and auth/workspaces/:id/policy; workspace lists use /workspaces.
Field names are unchanged: currentPassword/newPassword/confirmPassword/code and
requireMfa/password/code. No new backend endpoint or contract is required. Server
guards, MFA, verification, CSRF/origin, cookie and tenant checks remain authoritative.
Changing a password invalidates sessions and the form offers sign-in afterward.
No frontend action bypasses server flags or enables registrations/delivery.

Fresh anonymous HTTPS GETs returned 200/ok for direct Railway and Vercel-proxied
health, and identical config shapes: registrationMode=closed,
emailDeliveryAvailable=false, mfaAvailable=true, workspaceMfaPolicyAvailable=false.
This confirms the currently exposed readiness contract and flags, not a successful
account login, private deployment SHA or enrolled-MFA/inbox delivery verification.
No cookies or production auth POSTs were used.

The only dependency delta is locked qrcode.react 4.2.0 (ISC, React 19-compatible
peer range), rendering SVG locally. No package upgrade, remote QR script/resource,
backend dependency override or Prisma major upgrade is introduced.

The backend browser driver change is test-only: it requires explicit local-schema
write approval, confirms passwords, checks refresh/navigation and captures safe
failure metadata. It is not called by app startup/build. For a future approved
PostgreSQL browser run, build Next with API_PROXY_ORIGIN=http://127.0.0.1:4017
before starting the driver's backend on 4017: rewrites are compiled at build time.
That driver requires its own local-only environment/fixture evidence and is not
run against any existing database in this release preparation.

## Existing Dashboard and Milestones 1–8 Preservation Audit

Final preservation checks require all 37 protected files to match baseline,
original HEAD and release base. No dashboard layout/navigation/theme/shared component/business API
source is changed. auth.css adds only new auth-specific classes; existing rules
are retained. The current mock browser checks exercise authentication at desktop,
tablet and mobile widths with both themes represented. Historical six-flow real-
proxy/20-route coverage is separate evidence; it is not a new pixel-diff or a new
populated contacts/campaigns/analytics/integration regression run. No campaign,
automation or production-account operation is authorized here.

## Validation

Fresh clean npm ci passed for frontend and backend, without lockfile changes.
Both builds and TypeScript checks passed; Prisma 6.19.3 client generation and schema
validation passed. All 142 backend unit/security tests, eight synthetic HTTP
parent/child checks and 14 browser tests passed, zero failures/skips. The browser
suite includes one new deployed extensions-off compatibility check in addition to
the original 13. Built headers passed, both callback routes failed closed as
expected with the dummy upstream, and signup SSR contained zero password fields.
The browser tests use synthetic intercepted APIs; they are not production login
or PostgreSQL-backed browser verification. Local evidence is retained separately
under `.tmp/remaining-auth-validation/` in the original workspace.

Fresh frontend audit has zero findings. Backend full audit has 18 (3 high,
14 moderate, 1 low); omit-dev has nine (3 high, 6 moderate), unchanged known chain.
No new dependency/security finding or unexpected package change was observed.
Deprecation notices and Nest's optional funding postinstall notice did not fail
installation; no additional install-script permission was approved.

PostgreSQL-backed tests and real email/login are not run: they write
records and require separate approval. Synthetic HTTP/provider/browser tests are
distinct from production login, actual Resend delivery and Google clearance.

## Deployment impact and controls

No push/merge/deployment is part of local preparation. Railway's owner-confirmed
pre-deploy is npx prisma migrate deploy, start node dist/main.js. All 15 migration
files and schema remain byte-identical to ef00387; no Migration 16 exists. If
Railway redeploys on a later main push, Prisma should find no pending migration
only if production history matches the owner-reported completed Migration 15.
Do not manually migrate or force history resolution for this frontend release.

Railway GitHub main autodeploy is owner-confirmed: the prior ef00387 push triggered
a successful deployment. Therefore a future main push can redeploy Railway again,
including its pre-deploy command; this candidate has backend test paths too.
No versioned provider auto-deploy/watch-path configuration was found. Private
Railway watch filters/root and Vercel settings cannot be established from Git or
public health. No provider settings were changed.

Before any push, the owner must verify Vercel's connected repository and Production
Branch=main; Git automatic deployments enabled/paused state; Root Directory=frontend
(or equivalent confirmed monorepo routing); Framework Preset=Next.js; Build Command
and Install Command honoring frontend/package-lock.json; Ignored Build Step and
"skip unaffected projects" rules; and existing Production API_PROXY_ORIGIN pointing
to the intended HTTPS Railway origin with no /api suffix. Ensure this commit is
not skipped and does not accidentally deploy before release approval. Share only
non-secret settings/results; never copy environment values broadly. Actual Vercel
configuration remains an explicit deployment blocker, not a failed local code test.
[Vercel Git deployment behavior](https://vercel.com/docs/git),
[Railway autodeploy controls](https://docs.railway.com/deployments/github-autodeploys).

For a separately approved release, coordinate both provider triggers first; verify
the backend remains ef00387-compatible and its history is complete, then build
Vercel with the existing backend-only API_PROXY_ORIGIN (no /api suffix). Verify
direct/proxied health, config still closed/off, unauthenticated credential gating,
same-origin OAuth/Postmaster callbacks/redirect rejection and actual response
headers. A production login smoke needs separate approval because it creates
sessions/events. Never bypass Google's warning. Actual signup/email/extensions
activation and Google review submission are separate approvals.

Rollback is the previous known Vercel deployment; no database rollback or migration
is necessary. Keep the deployed backend, all records, keys, security flags and
15-migration history intact. Do not deploy this frontend against older backend
code missing auth/security or change-password endpoints.

## Remaining release gates

Known backend dependency risk remains three high findings inherited through
deepmerge-ts 7.1.5 / @prisma/config 6.19.3 / prisma 6.19.3. No fix or new backend
dependency is introduced. The prior focused assessment found CLI/config exposure
without an observed Nest HTTP path; production risk acceptance/remediation remains
an owner decision. Google clearance and actual production login/provider delivery
remain unverified here. Local commit readiness is separate from deployment/public
activation readiness.
