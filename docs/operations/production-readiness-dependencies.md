# EmailGenZ: outstanding production dependencies

**Read-only assessment, 2026-12-15.** Nothing here was executed against production. Production facts are from the verified checks of 2026-12-14 in `EMAILGENZ_POST_DEPLOYMENT_PRODUCTION_READINESS_REPORT.md`.

## Summary

| Dependency | Status | Blocks | Owner action |
|---|---|---|---|
| A. Signed-in production verification | Not done | Company & Team activation; sending activation | Approve a test account |
| B. External monitoring | Partial: hourly GitHub monitor ready in PR #12; no external accounts | Sending activation; wider onboarding | Create accounts |
| C. Automated backups | **No schedule.** Manual encrypted backups restore-verified (latest `20261214T163414Z`) | Sending activation; wider onboarding | Choose the backup option |
| D. Dedicated application DB role | Prepared, not switched; app still connects as `postgres` (superuser) | Wider onboarding (recommended before sending) | Approve the switch |
| E. NestJS 11 upgrade | Planned; one moderate runtime advisory (not reachable) | Wider onboarding | Approve a separate upgrade PR |

## A. Signed-in production verification

**Still untested in production with a session:** login, logout, session persistence and expiry, invalid credentials, protected routes, workspace switching, and every Company & Team screen.

The Company & Team screens can't be tested while `COMPANY_MODULE_ENABLED` is unset: every company route returns 503.

**Account needed:** one dedicated production account, for example a `qa+prod@` address on a domain you control.
- It belongs to an internal workspace with no real contacts.
- It has MFA enabled, and its password is stored as a DPAPI secret on the operator machine, never in chat.
- For Company & Team checks, a second and third account (Admin and Campaign Manager), used only after the module is enabled for staff verification (see the activation report).

**Checklist** (no email can be sent: suspension on, no real recipients):
1. Sign in: 200, and the session cookie is `HttpOnly; Secure; SameSite`.
2. Reload: the session persists.
3. `/api/auth/me`: 200.
4. Sign out, then `/api/auth/me`: 401. The old session cookie is rejected.
5. Wrong password: generic error, and an `AuthSecurityEvent` `LOGIN_FAILED` is recorded. Repeated failures: `AUTH_THROTTLED`.
6. Another workspace's id in `/api/workspaces/:id/...`: 403 or 404.
7. Campaign screen: the send action shows the platform hold. No `CampaignSendJob` is created (check with the read-only role).
8. Session expiry: optional. Shorten only by using a fresh session after the configured idle time; no configuration change.
9. Afterwards: suspension still true in both places, 0 new send jobs, the test account's `AuthSecurityEvent` rows as expected.

## B. External monitoring

- **Ready in PR #12:** an hourly GitHub Actions monitor for the frontend, `/api/health`, `/api/health/ready` (through Vercel and directly) and signed-out 401. Alerts open GitHub issues.
- **Missing:**
  - 5-minute uptime alerts (UptimeRobot or Better Stack, free tier);
  - Railway deploy-failure email (a workspace notification setting);
  - application exception tracking (Sentry Developer plan, plus a reviewed PR adding `@sentry/nestjs`);
  - log-based alerts for repeated `LOGIN_FAILED` and `AUTH_THROTTLED`, and for `COMPANY_*` or `PLATFORM_SUSPENDED` job pauses.
- **Requirements:** keyword monitors on `"database":"ok"`, alert email to you, PII scrubbing in Sentry, and a DSN passed only as a Railway variable.
- **Details:** `docs/operations/production-monitoring.md`.
- **Watch the Actions minutes:** the hourly monitor uses about 720 of the 2,000 free minutes, which CI also needs.

## C. Automated backups

| Item | Current state | Evidence |
|---|---|---|
| Schedule | None: no Railway schedule, no task on the operator PC | `backup-and-restore.md:10`; Railway refused schedules on the current plan ("only available for Pro workspaces", 2026-12-01) |
| Point-in-time recovery | Disabled, no bucket | `backup-and-restore.md:12` |
| Manual backups | `db-backup.cjs`: AES-256-GCM, through the read-only `emailgenz_backup` role, pg_dump 18.7, manifest with row counts | 2026-12-14: `20261214T161123Z`, `20261214T163414Z` |
| Restore verification | `db-restore-verify.cjs`: isolated cluster, checksum, decryption, single-transaction restore, migrations, tables, per-table rows, constraints, drift | Both 2026-12-14 backups passed |
| Retention | Not defined. Files kept indefinitely in `D:\EmailGenZ-Backups` on one PC; no off-site copy | — |
| Restore documentation | `backup-and-restore.md`, `recovery-and-rollback.md` | — |

**Options:**
1. **Railway Pro:** scheduled daily, weekly and monthly backups plus point-in-time recovery. This is a recurring cost, so it's your decision. The commands are in `backup-and-restore.md:33-35`.
2. **A free off-machine schedule:** a scheduled job (for example a GitHub Actions workflow on a self-hosted runner, or a small Railway cron service) running `db-backup.cjs` to encrypted storage. This needs a storage target and secret handling, so it's a separate design.
3. **A Windows scheduled task on the operator PC:** cheapest, but misses runs while the PC sleeps and keeps backups on a single machine.

**Recommended:** option 1, or option 2, plus a written retention rule (for example 14 daily, 8 weekly, 6 monthly) and a monthly restore test.

## D. Dedicated application database role

- **Current:** `DATABASE_URL` references `${{Postgres.DATABASE_URL}}`, so the app runs as `postgres`, a superuser. The pre-deploy step is already `node scripts/migrate-deploy.cjs`, which supports a separate `MIGRATION_DATABASE_URL`.
- **Prepared:**
  - `emailgenz_app` exists, has no superuser, create-role or bypass-RLS rights, and was verified on 2026-12-01 (31/31).
  - Default privileges from `postgres` give it read, insert, update and delete on new tables, use of sequences, and execute on functions.
  - Its password is stored as a DPAPI secret.
  - The plan is `docs/operations/application-role.md`, which includes the variable values, sequence and rollback.
- **Work required:**
  1. Re-run `app-role.sql`, then `app-role-drill.cjs`, on a disposable cluster with all 30 migrations. The company tables were created after the role.
  2. Production: verify `emailgenz_app` privileges on the 9 new tables and confirm its login works through the password-checked tunnel.
  3. Set `MIGRATION_DATABASE_URL` to the owner reference, then `DATABASE_URL` to the `emailgenz_app` connection, and deploy the same commit.
  4. Verify that the pre-deploy log shows `MIGRATION_DATABASE_URL (role postgres)`, readiness is 200, app connections show `usename = emailgenz_app`, a signed-in smoke test passes, and the suspension is unchanged.
- **Rollback:** set `DATABASE_URL` back to `${{Postgres.DATABASE_URL}}` and redeploy (`application-role.md:101-126`). No data change.
- **Gain:** a compromised app can no longer read files, run programs or alter roles. The `postgres` password then only matters for migrations.

## E. NestJS 11 upgrade

- **Advisory:** GHSA-36xv-jgw5-4q75 (`@nestjs/core` ≤ 11.1.17, moderate) is fixed in 11.1.18 and later (current 11.2.12). It isn't reachable: the app uses no server-sent events.
- **Assessment:** read-only; nothing was installed.
- **Packages:** `@nestjs/common`, `core` and `platform-express` go to 11.2.12. That brings in Express 5.2.1, path-to-regexp 8 and multer 2.
  - `@types/express` goes to 5.
  - Declare `express` explicitly: `main.ts` and `http-parsers.ts` import it, but it is only a transitive dependency today.
  - The `rxjs` and `reflect-metadata` versions already fit.
  - `@nestjs/cli` 12 clears the dev-tooling advisories; cli 11 likely leaves glob, minimatch and ajv flagged (inferred, not installed).
- **Code impact:**
  - **Low:** no wildcard, optional or regex routes, no middleware `forRoutes`, no `redirect('back')`, no ValidationPipe, no versioning, and no config or cache modules.
  - **Risk areas to test:**
    - `auth.guard.ts:12-26` matches `req.path` with regexes. This is security-critical: test trailing slashes, encoded segments and case.
    - A body-less POST gives `req.body === undefined` under Express 5: audit `@Body() b:any` handlers for non-optional access.
    - body-parser 2 error types are mapped in `api-errors.ts:23-24`: re-run the 413 and 415 tests.
    - The webhook raw-body `verify` hook (`http-parsers.ts:9`, read at `sending.controller.ts:82,85`).
    - The reversed shutdown-hook order (four `OnModuleDestroy` services).
- **Unverified:** the Node version on Railway. Nest 11 needs Node 20.11 or later; CI uses 24.18.
- **Plan:**
  1. Separate branch `chore/nest-11` with a fresh `npm ci`.
  2. Bump the packages and prune the now-redundant overrides (multer, file-type, body-parser).
  3. Add tests for the risk areas.
  4. Typecheck, unit tests and the full isolated PostgreSQL runner.
  5. Deploy to staging and run the smoke list: auth, workspace routes, Resend webhook signature, tracking and unsubscribe redirects, Postmaster OAuth, and a graceful SIGTERM.
  6. Merge with approval.
- **Rollback:** revert the merge (package files only, no migrations).
- **Effort:** about 1–1.5 days.
- **Residual after the upgrade:** the exceljs → archiver → glob/zip-stream chain (moderate, not reachable, unrelated to Nest).

## Recommended phases

1. **Now:** merge PR #12 (with approval), then run the monitor's safe alert test once.
2. **Next:** signed-in verification (A), backup decision (C), external monitoring accounts (B).
3. **Then:** app-role switch (D), in its own change window.
4. **Then:** the Nest 11 upgrade PR (E), verified on staging.
5. **Activation decisions** (separate approvals): Company & Team (see `docs/company-team/activation-readiness-assessment.md`), then lifting the sending suspension.
