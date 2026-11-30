# Continuous integration and the deploy gate

## Pipeline

`.github/workflows/ci.yml` runs on every pull request, every push to `main`, and on demand.

- It uses **no secrets and no production access**: every database is a disposable cluster
  created inside the runner.
- Permissions are read-only (`contents: read`).
- Failed jobs upload their logs as artifacts. The suite logs are sanitised: they redact
  connection strings and session tokens.

| Job | What it proves |
| --- | --- |
| **Backend** | `npm ci`; `prisma validate`; `prisma generate`; TypeScript type check; NestJS build; all backend unit tests (`test/*.test.cjs`, 300 tests) |
| **Frontend** | `npm ci`; type check; production `next build`; Playwright UI suite (89) and auth + campaign dispatch suite (47), all against mocked APIs with external requests blocked |
| **Database** | Every migration applies to an empty database; `migrate status` is clean; `schema.prisma` matches the migrations (no drift); no unreviewed destructive SQL; read-only role drill (48 checks); backup + encrypted restore drill with encryption key check (15 checks) |
| **PostgreSQL integration** | The 8 API integration suites (131 tests: webhook recovery, domain onboarding, Resend campaigns, dispatch activation, scheduled dispatch, sender authorization, member admin, auth) against a disposable cluster, through the existing isolated runner |

There is no ESLint configuration in the repository. Static checking is the TypeScript type check
in both packages. Adding a linter would be a separate change.

### Destructive migrations

The **Database** job fails if a migration newer than `20261127180000` contains any of:

- `DROP TABLE`, `DROP COLUMN`, `DROP SCHEMA` or `DROP TYPE`;
- a column type change;
- `DELETE` or `TRUNCATE`;
- a bulk `UPDATE ... SET`;
- a rename.

To pass, the file must also contain the line:

```sql
-- emailgenz: destructive-change-reviewed
```

Add that line only after a fresh verified backup exists and a rollback plan is written down (see
[recovery-and-rollback.md](recovery-and-rollback.md#4-migration-risks)). Older migrations are
reported but do not block: three of them contain bulk updates and are already deployed.

## Preventing unsafe deployments

Railway does not deploy on push in this project; production deploys are triggered manually by
commit. The gate is therefore a required step **before** any deploy:

```powershell
git fetch origin
$env:GITHUB_TOKEN = "<fine-grained token: this repository, Checks read + Contents read>"
node backend/scripts/ops/deploy-gate.cjs --sha <full commit hash>
```

It prints **DEPLOY ALLOWED** only if both conditions hold:

1. The commit is on `origin/main`.
2. All four jobs (Backend, Frontend, Database, PostgreSQL integration) completed with
   `success` for that exact commit.

Any missing, pending, failed, cancelled, skipped or timed-out job blocks the deploy. When a job
was re-run, the latest attempt decides.

Recommended GitHub settings for the owner (**Settings → Branches → Branch protection rule for
`main`**):

- Require a pull request before merging.
- Require status checks to pass: `Backend`, `Frontend`, `Database`, `PostgreSQL integration`.
- Do not allow force pushes or deletion.

With branch protection, broken code cannot reach `main`. With the deploy gate, a commit that has
not passed cannot reach production.

If Railway's GitHub auto-deploy is ever turned on, also enable Railway's "wait for CI" option
for the service. That option is not documented on the Railway pages reviewed; verify it in the
service settings.

## Running the same checks locally (Windows)

```powershell
cd backend;  npx tsc --noEmit; npm test
node scripts/ops/migration-check.cjs; node scripts/ops/readonly-role-drill.cjs; node scripts/ops/backup-drill.cjs
node scripts/run-webhook-recovery-isolated.cjs          # PowerShell, not Git Bash
cd ../frontend; npx tsc --noEmit; npx next build
npx playwright test -c playwright.ui.config.ts; npx playwright test -c playwright.dispatch.config.ts
```

The isolated runner and its guard have two fixed profiles:

- **Windows (default, unchanged):** `D:\campaign-os.tmp`, PostgreSQL 18.6 exactly, ACL-protected
  directory.
- **`linux-ci`:** applies only when the platform is Linux **and** `CI=true` **and**
  `CAMPAIGNOS_QA_PROFILE=linux-ci`. It uses `/tmp/campaign-os.tmp`, PostgreSQL 18.x and a
  `0700` directory. All other protections apply unchanged:
  - loopback only;
  - never port 5432;
  - an attested fresh cluster;
  - the production system identifier is refused;
  - external network is blocked in tests.
