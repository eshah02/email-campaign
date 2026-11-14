# CampaignOS — Milestone 5 implementation and operations

## Baseline and preservation

Implemented inside the existing `D:\campaign-os` NestJS/Next.js/PostgreSQL application. The baseline already contained the Milestone 1–4 authentication, memberships, invitations, roles, audience/import/consent/suppression features, verification engine, campaign editor, templates, revisions, reviews, and preparation schedules. SendingDomain, SenderAddress, and DeliveryEvent existed, but there was no customer SMTP configuration, domain challenge workflow, recipient delivery queue, public unsubscribe handler, or authenticated delivery-event ingestion.

There is no Git repository, so individual Copilot changes cannot be reliably attributed. The complete source checkpoint is `.checkpoints/before-milestone-5-20261111-001508`. Existing functioning modules were extended. Working `.env` files, database credentials, customer records, and Prisma **6.19.3** were preserved. No reset, Docker, payment processing, external provider load test, or Milestone 6 implementation was performed.

**External sending remains disabled by default.** Synthetic SMTP queue cases use an injected test adapter; actual wire tests use a loopback TLS server. Capture confirmations never establish real mailbox control.

## Delivered UI

The sidebar now opens **Sending infrastructure**, with Domains, Sender identities, Connections, and Health & limits tabs. It includes TXT challenge instructions/copying, selector configuration, DNS evidence, domain disable/enable/challenge rotation, sender setup and confirmation, secure connection configuration/editing, connection tests/history, authorization references, signed event endpoints, workspace limits, suspension/remediation controls, and recent job/health tables. Secrets are never populated back into forms. Controls respect server roles.

Campaigns now have a seventh **Delivery** step. It shows server readiness blockers, local/external mode, dispatch confirmation, explicit schedule arming, pause/resume/cancel controls, processed progress, distinct submission/delivery/capture metrics, searchable/paginated recipient outcomes, attempts, bounded local MIME samples, and authenticated event history. Desktop/tablet/phone layouts reuse the existing dark/light design system and keyboard-accessible dialogs.

Saving a schedule alone does not submit mail. The Delivery step explicitly arms the approved schedule. Active and paused jobs prevent content edits and archival; cancel first and obtain a fresh approval for changed content. Legacy revisions must be saved and approved again to freeze their audience rules and sender configuration version.

## Applied non-destructive migrations

Both migrations were explained and reviewed before `npx prisma migrate deploy`:

| Migration | Changes |
| --- | --- |
| `20261111010000_delivery_infrastructure` | Adds DNS ownership/evidence fields and sender confirmation/connection/version fields. Creates workspace sending settings, SMTP connections/tests, dispatch jobs/recipients/attempts, durable unsubscribe tokens, rate buckets, health events, and a platform suspension control. Adds tenant composite keys and history indexes. |
| `20261111020000_delivery_queue_guards` | Adds partial queue/capture indexes and checks that nullable contact references belong to the row’s workspace. |

Existing DeliveryEvent contact references are backfilled into `contactWorkspaceId`. Its old cascading contact foreign key is replaced with a nullable composite reference using `SET NULL`, so future contact deletions retain event history. New recipient references behave the same way. No table, user, workspace, contributor, contact, or delivery-history records were dropped. Migration status is current; Prisma validation passes and the live database-to-model comparison produces an empty migration.

## Queue and submission architecture

PostgreSQL is the durable queue and distributed rate limiter; Redis is not required. Workers run in each API process, wake every 500 ms, and use `FOR UPDATE SKIP LOCKED`, leases, and advisory locks to coordinate processes. Preparation reads contacts in pages of 250 using a deletion-safe keyset cursor. Recipient uniqueness is `(jobId, normalizedEmail)`; revision/mode and workspace/idempotency keys prevent accidental duplicate job creation. A campaign accepts at most 10,000 recipients and obeys the workspace’s lower configured limit.

Dispatch freezes the approved document/metadata, audience rule JSON, sender version and identification/postal fields, relay version, and workspace name. It never trusts a browser-supplied status, approval, recipient list, or workspace identity. Before claiming and immediately before SMTP submission, it checks active contributor authority, current approval and separation-of-duties policy, configuration versions, suspensions, relay/domain readiness, subscription and recorded consent, current approved audience match, unchanged address, and suppression. A consent advisory lock serializes SMTP submission with unsubscribe, suppression, contact edits, and individual contact deletion.

Rendering uses the existing safe structured document renderer for HTML and plain text. Personalization supports `first_name`, `last_name`, `company`, `email`, `workspace_name`, and operator-allowlisted scalar custom fields as `custom_KEY`. Defaults are explicit, contact markup is escaped, and values are never evaluated as expressions. Header values are validated. Marketing messages include sender identification/postal information, a recipient-specific unsubscribe URL, and List-Unsubscribe/List-Unsubscribe-Post headers.

The adapter authenticates through the customer’s configured relay on **465 with implicit TLS** or **587 with required STARTTLS**. It validates certificates and TLS hostname/SNI, pins a freshly resolved public destination IP, rejects mixed/private/reserved DNS answers, and disables URL/file content loading, pooling, debug logging, and arbitrary ports. Tests verify DNS/connect/auth/TLS without issuing DATA. No relay rotation or fallback evades provider restrictions.

Each recipient has a stable Message-ID and durable attempt records. A committed submission marker precedes possible DATA. Explicit temporary failures receive exponential backoff with jitter and at most three attempts; provider deferrals also cool down the relay. Explicit `5.1.1` hard bounces suppress the address. Authentication, TLS, unsafe-host, and provider policy failures pause the job and invalidate the connection test. Accepted submissions are not retried when a provider later reports a delivery deferral.

SMTP does not provide transactional exactly-once delivery. After a crash, expired leases without a submission marker can recover; possible submissions become **UNKNOWN** and are never automatically resent. Review provider logs before deliberately creating any replacement campaign. SMTP `250` means **accepted by relay**, not inbox delivery. Only authenticated provider events establish delivered/bounced/complained facts. Local stream transport produces **CAPTURED**, never accepted or delivered. At most 20 MIME samples per job are stored, each capped at 250 KB.

Default safeguards: workspace 30/minute and 500 per rolling 24-hour window; relay 20/minute, 500 per rolling 24-hour window and one connection; global 60/minute and three connections; destination 10/minute and at most two simultaneous submissions. Environment settings are bounded; invalid numeric values use safe defaults. Daily exhaustion pauses remaining work and prevents resume until the applicable window permits it. Defaults suspend unhealthy lists at 5% hard bounces after 20 attempts or one complaint. Clearing workspace suspension requires explicit remediation acknowledgement. An allowlisted platform operator can suspend all sending; workspace roles cannot override it.

Shutdown drains sending workers before the database’s application-shutdown hook disconnects. An abrupt process loss is handled by the durable lease/uncertainty rules. Keep at least two database connections available per SMTP worker: the consent mutex and durable submission marker deliberately use separate transactions. Configure the Prisma URL connection pool and worker count for the deployment’s PostgreSQL connection budget.

## Credentials and key rotation

`SMTP_CREDENTIAL_KEYS` is a JSON map of key IDs to independent base64-encoded 32-byte keys. `SMTP_ACTIVE_KEY_ID` selects the encryption key for new saves. AES-256-GCM uses a fresh 12-byte IV, authentication tag, and workspace/connection-specific additional authenticated data. Stored envelopes contain a version and key ID. Passwords and bridge signing secrets never appear in GET responses, audit metadata, error messages, or form values.

Generate keys locally with:

```powershell
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
```

For rotation, add a new key ID while retaining old keys, change the active ID, restart all API processes, and save each connection to re-encrypt its credentials. Saving increments the relay version, pauses affected jobs, invalidates connection tests, and requires sender confirmation/current campaign review again. Keep old keys until every referenced credential envelope has been re-encrypted and backups have an intentional recovery policy. Missing/corrupt keys fail closed. Store and back up keys separately from the database; losing a key makes its credentials unreadable.

`UNSUBSCRIBE_SIGNING_KEY` is a separate base64 32-byte key. Issued tokens contain a random token ID and HMAC; only SHA-256 capability hashes are persisted. Existing issued links continue working after signing-key rotation because the durable hash remains authoritative. Links intentionally do not expire with a short session lifetime; they can be explicitly revoked in the token record. New attempts issue new tokens without invalidating earlier messages. Local capture can derive a separate purpose key from JWT_SECRET when no unsubscribe key is configured, but SMTP requires the explicit dedicated key.

## Relay/domain setup and enabling real sending

1. Keep the working `backend/.env`. Add only the new variables documented in the root `.env.example`. Leave `ENABLE_CAMPAIGN_SENDING=false` during setup. Configure independent credential/unsubscribe keys, an exact HTTPS `APP_ORIGIN` for production browser writes, and a public HTTPS `SENDING_PUBLIC_BASE_URL` that routes `/api/public/*` to this API.
2. As Owner/Admin, add a domain and publish its unique `_campaignos.DOMAIN` TXT value. Configure the provider’s real SPF, DKIM selector/key, and DMARC policy. Check DNS through the UI. Ownership and authentication health are separate results.
3. Create a customer-owned SMTP connection with provider-approved credentials and a supported TLS port. Supply the owned sender domains, provider authorization reference, and explicit attestation that the provider signs aligned DKIM including both unsubscribe headers. Test the connection successfully; SMTP dispatch requires a test within 24 hours.
4. Create a sender on the verified domain, associate that connection, and set a display name and postal address. Configure a signed event integration before relying on delivery/bounce/complaint metrics.
5. After operator validation, explicitly set `ENABLE_CAMPAIGN_SENDING=true` on the server and restart. As Owner/Admin, explicitly authorize workspace SMTP sending. Request the sender confirmation message, then confirm through that mailbox. A local capture confirmation is insufficient. Saving sender/relay configuration requires renewed checks and review.
6. Save and approve a campaign revision with its saved audience and sender. Inspect Delivery readiness, prepare a local capture batch first when appropriate, and explicitly dispatch or arm its future schedule. DNS evidence must be current (within one hour); active SMTP jobs recheck DNS after five minutes. DNS failures/lost ownership pause work.

SPF reporting inspects basic record form, IP/CIDR terms, duplicate records and direct lookup counts; it does **not** recursively evaluate SPF, authorize a relay IP, or establish DMARC alignment. DKIM reporting validates a published RSA/Ed25519 key; it does **not** prove that the provider signed an actual message or covered the required headers. Provider sender authorization and signing coverage are explicit administrator attestations, not a provider-account API verification. Validate actual messages with your provider before production use. Receiving providers may ignore one-click unsubscribe unless actual DKIM covers the required headers.

## Unsubscribe and event integrations

GET `/api/public/unsubscribe?token=...` is a non-mutating confirmation page. POST accepts its form token, a JSON token, or the RFC8058 query token plus `List-Unsubscribe=One-Click` form body. No login is required. Responses do not reveal recipient information. Valid POSTs persist the workspace suppression/contact state and consent audit, mark the token/recipient, and cancel queued/deferred occurrences across that workspace. Requests are idempotent; messages already in transit cannot be recalled. Headers disallow scripts, framing, caching, and referrer leakage. Keep this route and its database available for the lifetime of sent email.

Configure either SendGrid signed events or your own signed bridge:

| Integration | Signature and payload |
| --- | --- |
| Signed bridge | POST `/api/webhooks/email-provider/signed?relayId=ID`; `X-CampaignOS-Timestamp` is Unix seconds. `X-CampaignOS-Signature` is hex HMAC-SHA256 of `timestamp + '.' + rawBody`, using the connection’s encrypted bridge secret (at least 32 characters). |
| SendGrid | POST `/api/webhooks/email-provider/sendgrid?relayId=ID`; the configured base64 SPKI ECDSA public key verifies SendGrid’s timestamp and signature headers over timestamp + exact raw body. Enable signed events in the provider account. |

Bodies are bounded to 256 KB and 100 events, signatures must be fresh within five minutes, and event IDs are deduplicated per connection. Workspace, connection, stable SMTP Message-ID, and normalized recipient email must all match. Contact IDs or caller-supplied workspace IDs alone never authorize an event. Late delivered events do not erase complaints/hard bounces. SendGrid blocked/temporary bounce events do not create permanent hard-bounce suppression.

Example bridge body (sign these exact bytes, including your chosen whitespace):

```json
[{"id":"unique-provider-event-id","type":"delivered","messageId":"stored-id@sender-domain","email":"recipient@example.com","timestamp":"2026-11-11T12:00:00Z"}]
```

Bridge types: `delivered`, `hard_bounce`, `soft_bounce`, `deferred`, `rejected`, `complaint`, `unsubscribe`. The bridge must translate **authenticated** provider signals; do not expose an unsigned forwarding endpoint. Hard bounces/complaints/unsubscribes feed permanent suppression. Basic SMTP alone cannot observe downstream events; no mailbox-polling/IMAP bounce parser is included.

Reference behavior follows [Nodemailer SMTP transport](https://nodemailer.com/smtp), [RFC8058 one-click unsubscribe](https://www.rfc-editor.org/rfc/rfc8058), and [SendGrid signed webhooks](https://www.twilio.com/docs/sendgrid/for-developers/tracking-events/getting-started-event-webhook-security-features).

## API reference

Authenticated workspace routes use `/api/workspaces/:workspaceId` and the existing cookie session/origin protection. All reads require active membership; setup mutations require Owner/Admin; dispatch controls require Owner/Admin/Campaign Manager. Editor/Analyst cannot dispatch. The existing campaign role/review rules still apply.

| Method | Suffix | Purpose |
| --- | --- | --- |
| GET / PATCH | `/sending/settings` | Configuration readiness, limits, authorization, suspension/remediation |
| GET / POST | `/sending/domains` | List/add ownership challenges |
| PATCH | `/sending/domains/:id` | Enable/disable, selector update, rotate challenge |
| POST | `/sending/domains/:id/verify` | Check real ownership and DNS evidence |
| GET / POST | `/sending/relays` | Redacted connections and creation |
| PATCH | `/sending/relays/:id` | Versioned configuration/credential rotation |
| POST | `/sending/relays/:id/test` | Bounded connect/TLS/auth test without mail |
| GET / POST | `/sending/identities` | Sender list/create |
| PATCH | `/sending/identities/:id` | Versioned sender update/disable |
| POST | `/sending/identities/:id/verify` | Explicit confirmation submission or labelled capture |
| GET | `/sending/health` | Workspace jobs, recipient outcome counts, health alerts |
| GET | `/campaigns/:id/delivery` | Readiness/actions, jobs, facts, recipient page and attempts; `page`, `search`, `state`, optional `jobId` |
| POST | `/campaigns/:id/send` | `{version,idempotencyKey,scheduled?:boolean}` creates one approved-revision dispatch |
| POST | `/campaigns/:id/pause`, `/resume`, `/cancel` | Persist queue controls; cancellation retains history |

Public sender confirmation uses GET/POST `/api/public/sender-confirmation`; tokens are single-use and expire after 24 hours. GET never confirms. Platform POST `/api/platform/sending/suspension` requires an authenticated user ID explicitly listed in server `PLATFORM_ADMIN_USER_IDS`, plus `{suspended,reason}`. Being a workspace Owner/Admin is insufficient. Connection/DNS/confirmation actions have additional server rate limits; tenant ownership is checked before consuming an entity’s shared action bucket.

## Startup and worker operation without Docker

Use the existing PostgreSQL installation. Never run reset/force-reset commands.

```powershell
cd D:\campaign-os\backend
npm ci
npx prisma generate
npx prisma migrate deploy
npm run build
npm start
```

```powershell
cd D:\campaign-os\frontend
npm ci
npm run build
npm start
```

For development use `npm run dev` in each directory. The API binds `127.0.0.1:4000`; Next.js uses port 3000 and proxies `/api`. Keep the API behind a correctly configured TLS reverse proxy for public deployment. Set `NODE_ENV=production` and an exact HTTPS `APP_ORIGIN`; wildcard/path/credentialed origins are rejected. Local development retains the existing localhost/127.0.0.1 defaults. Run only the intended number of API worker processes. Graceful shutdown stops new claims and waits for current sending work before disconnecting the database; abrupt losses use leases. Worker failures emit a bounded sanitized diagnostic. `node scripts/sending-status.cjs` in backend prints a read-only operational summary without secrets or recipient addresses. The health UI shows safeguards and blockers; resolving an issue does not silently resume paused jobs.

New environment variables are documented in `.env.example`: `APP_ORIGIN`, `ENABLE_CAMPAIGN_SENDING`, `SMTP_CREDENTIAL_KEYS`, `SMTP_ACTIVE_KEY_ID`, `UNSUBSCRIBE_SIGNING_KEY`, `SENDING_PUBLIC_BASE_URL`, `SENDING_WORKERS`, `SENDING_GLOBAL_PER_MINUTE`, `SENDING_DESTINATION_PER_MINUTE`, `SENDING_MAX_CONNECTIONS`, `CAMPAIGN_SENDING_SUSPENDED`, `PLATFORM_ADMIN_USER_IDS`, and optional `SENDING_CUSTOM_FIELDS`. No Redis URL or Docker setup is needed.

## Files

New backend: `src/sending/security.ts`, `domain-dns.ts`, `relay-adapter.ts`, `sending-setup.service.ts`, `sending.service.ts`, `sending-events.service.ts`, and `sending.controller.ts`; the two migrations above; `scripts/sending-status.cjs`; `test/sending-security.test.cjs`, `sending-smtp.test.cjs`, `sending-integration.cjs`, and `sending-operational-scenarios.cjs`.

Extended backend: Prisma schema/client relations, module/main wiring and raw webhook parsing, database shutdown lifecycle, campaign controller/service snapshots and active-job protection, allowlisted renderer tokens, contact/suppression consent locking, and package/lockfile for `nodemailer@10.5.0` plus development `@types/nodemailer@8.0.2`.

New frontend: `components/sending/sending-dashboard.tsx`, `campaign-delivery.tsx`, `app/sending.css`, and `test/sending.spec.ts`. Extended: root dashboard/sidebar/copy, campaign steps/readiness copy, builder token controls, layout styles, and the verification test’s selector for its legitimate empty state. Root documentation: `.env.example`, README, and this report. Source changes are enumerated in `docs/evidence/milestone-5/change-manifest.json`; screenshots are in the same evidence directory.

## Validation and limits

Executed checks and evidence are recorded in `docs/evidence/milestone-5/validation.json`. Both builds and TypeScript checks pass; the full earlier-milestone HTTP regression passes 29 tests including its parent, focused sending passes 16 including its parent, and all 11 desktop/tablet/phone browser tests pass. The 10,000 sending load case was run separately before the final focused additions. Tests create unique `campaignos_test_*` schemas and retain them for inspection. Customer/public data is not used for fixtures. The 10,000-recipient capture test completed with 10,000 unique Message-IDs, exactly 20 stored MIME samples, no SMTP accepted timestamps, and zero delivery events. Measured duration was **784,205 ms** (about 13 minutes), including a period of memory pressure; this is a correctness/capacity exercise rather than an external SMTP throughput benchmark. A second API process also claimed work from the same isolated queue. The separate verification regression completed 10,000 records in **260,425 ms**.

All **48 unit tests** pass. Coverage includes GCM tenant binding/tampering/rotation, HMAC/ECDSA signatures, DNS evidence, header/origin safety, shared allowlisted custom personalization, SSRF, authenticated implicit TLS and STARTTLS, no-DATA connection tests, certificate rejection, hard bounce, and uncertain DATA disconnect. Focused HTTP cases cover tenant/role boundaries, capture confirmation honesty, approval snapshots, live suppression, idempotency, public unsubscribe, signed/deduplicated/out-of-order provider events, recovery, explicit scheduling/cancellation, daily quotas, policy pauses, configuration rotation, selector evidence invalidation, platform restrictions, history retention, deletion-safe preparation, and an emptied audience.

Live customer-provider delivery, real public DNS ownership, actual DKIM message alignment/header coverage, and webhook delivery from a real provider account were **not** tested or enabled. Basic SMTP has no universal downstream observability. OAuth2-only authentication, arbitrary MIME/attachments, dedicated outbound DKIM signing, IMAP bounce ingestion, standalone worker CLI, automated retention/cleanup, and cloud deployment are outside this implementation. Persistent job/rate/audit history is retained; plan storage and backups. Existing authentication/public deployment hardening and pre-existing backend dependency audit findings remain separate work. No forced dependency upgrades were used to obscure them.
