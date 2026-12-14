# Production monitoring and alerting

Status on 2026-12-14. Nothing here can send email, start a campaign or change the sending
suspension: every automated probe is an anonymous GET, and every query is read-only.

## What runs without any external account

`.github/workflows/production-monitor.yml` (hourly, plus a manual run):

| Check | Endpoint | Pass |
|---|---|---|
| Frontend availability | `https://email-campaign-os.vercel.app/` | 200 and Next.js assets referenced |
| API health (basic) | `/api/health` through Vercel | 200, `"ok":true` |
| Database readiness | `/api/health/ready` through Vercel | 200, `"database":"ok"` |
| Database readiness, bypassing Vercel | `/api/health/ready` on the Railway domain | 200, `"database":"ok"` |
| Authentication still enforced | `/api/auth/me` signed out | 401 |

Each check is retried three times (15 s timeout per attempt, 15 s apart) before it counts as failed.

- **Real failure:** opens an issue labelled `production-alert`, or comments on the open one. GitHub emails repository watchers. The run is also marked failed.
- **Recovery:** when all checks pass again, the workflow comments on that issue and closes it.
- **Probe step crashes, times out or reports nothing:** treated as a real failure. The alert step runs with `if: always()`, the probe step is capped at 10 minutes (worst case is about 375 s) and the job at 15.
- **GitHub API trouble:** rate limits (403/429) and server errors are retried up to 4 times. If an alert still cannot be written, the run fails with the reason, so an alert is never dropped silently. If the open-alert lookup fails, a new issue is opened rather than risk dropping the alert.

**Safe alert test:** Actions → Production monitor → Run workflow → tick *simulate_failure*. The real checks run as usual. In addition, an issue titled "Production monitor: test alert (safe to ignore)" is opened with the separate label `production-alert-test` and closed in the same run. GitHub still emails the notification. A real outage is never filed under a test issue, and production is not touched.

The workflow only runs once it is on `main` (scheduled and manual workflows must exist on the default branch).

**Cost:** about 720 Actions minutes a month. The free private-repository allowance is 2,000 minutes, shared with CI. With GitHub's default $0 spending limit it cannot create a charge, but if the allowance runs out, CI also stops until the next month. Check Settings → Billing → Actions usage after the first weeks and reduce the schedule if needed.

## What needs an account the owner must create or connect

| Capability | Recommended service (free tier) | Owner action | Then |
|---|---|---|---|
| API downtime / readiness alerts within 5 minutes | UptimeRobot or Better Stack Uptime | Create the account; add HTTP(S) keyword monitors for the two `/api/health/ready` URLs above (keyword `"database":"ok"`) and the frontend URL; set the alert email | Run a paused-then-resumed monitor to see one alert arrive |
| Deployment failure alerts | Railway (built in) | Railway → Workspace settings → Notifications: enable email for failed and crashed deployments for project `campaignos-production` | Nothing to deploy |
| Application exceptions, database connection failures, background job exceptions | Sentry (Developer plan) | Create a project for the Node backend (and optionally Next.js); give the DSN to Claude as a Railway variable name to reference, never in chat | A reviewed PR adds `@sentry/nestjs` with PII scrubbing; deployed only with approval |
| Repeated authentication failures | Sentry alert on a logged event, or Better Stack log alerts on Railway logs | As above | Alert rule: more than 20 `LOGIN_FAILED` or any `AUTH_THROTTLED` burst in 10 minutes |

## Interim manual checks (read-only role)

Run with the `emailgenz_readonly` credentials (see `readonly-database-access.md`):

```sql
-- Failed or throttled sign-ins in the last 24 hours
SELECT kind, count(*), max("createdAt") FROM "AuthSecurityEvent"
 WHERE kind IN ('LOGIN_FAILED', 'AUTH_THROTTLED') AND "createdAt" > now() - interval '24 hours' GROUP BY 1;

-- Send jobs that are not finished (must stay 0 while sending is suspended)
SELECT state, count(*) FROM "CampaignSendJob" WHERE state NOT IN ('COMPLETED', 'CANCELLED') GROUP BY 1;

-- Sending suspension (must be true until the owner lifts it)
SELECT id, suspended FROM "PlatformSendingControl";
```
