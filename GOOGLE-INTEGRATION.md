# CampaignOS Google integration

## Documentation review before implementation

Reviewed Google's current primary documentation on 11 November 2026, before implementation. `gmail.send` is a **sensitive** scope, not a restricted mailbox-reading scope. This integration requests `openid email profile` for stable account identity/display name, plus `https://www.googleapis.com/auth/gmail.send`. It will not request inbox, settings, read, modify, or delete scopes. See [Gmail scope classifications](https://developers.google.com/workspace/gmail/api/auth/scopes).

Public external applications using sensitive scopes generally require Google's verification unless an exception applies. Prepare a verified application domain, accurate branding, a public home page, privacy policy, terms and data deletion/disconnect instructions, and a demonstration of the minimal requested scope. A successful local flow is not production approval. See [sensitive scope verification](https://developers.google.com/identity/protocols/oauth2/production-readiness/sensitive-scope-verification) and [production policy compliance](https://developers.google.com/identity/protocols/oauth2/production-readiness/policy-compliance).

Use a separate Google Cloud development project with External audience in Testing and explicitly registered test users. Testing has a limited test-user audience; offline grants involving Gmail can expire after seven days. Refresh tokens may also stop working after revocation, password/policy changes, inactivity, or token limits. See [OAuth lifecycle rules](https://developers.google.com/identity/protocols/oauth2) and [web-server authorization-code flow](https://developers.google.com/identity/protocols/oauth2/web-server). Organization administrators can block authorization; their restrictions must be respected.

The Gmail API accepts base64url MIME with `users.messages.send`; successful API submission is not confirmed recipient delivery. API quotas and daily mailbox sending restrictions are separate, may depend on account/project circumstances, and can change. No 10,000-recipient Gmail promise is made. See [message sending](https://developers.google.com/workspace/gmail/api/guides/sending), [usage quotas](https://developers.google.com/workspace/gmail/api/reference/quota), [error handling](https://developers.google.com/workspace/gmail/api/guides/handle-errors), and [Workspace sending limits](https://knowledge.workspace.google.com/admin/gmail/gmail-sending-limits-in-google-workspace).

## Implementation record

Source checkpoint: `.checkpoints/before-google-integration-20261111-210800`. There is no Git repository. Existing Milestone 1–5 source, records and environment files are preserved. Live Google authorization and sending remain **unverified and disabled** without real operator-supplied credentials. Automated tests use explicitly isolated, in-process Google mocks; they do not establish Google production approval.

## Google Cloud setup (manual operator steps)

1. Select or create a separate development project in [Google Cloud Console](https://console.cloud.google.com/). Enable **Gmail API** under APIs & Services → Library.
2. Open **Google Auth Platform**. Configure Branding with the actual application name, support address, developer contacts and, for public production, your verified application domains, public homepage, privacy policy and terms. Configure Audience as External for personal Gmail and customers outside your organization. Internal audience is appropriate only for an eligible organization's own users.
3. Keep the development application in **Testing** and explicitly add each authorized test account in Audience → Test users. Follow the current Console audience limits. Workspace administrators may still deny third-party access. An unverified-app or unregistered-test-user block must be resolved in Console, not bypassed in CampaignOS.
4. In Data Access request only `openid`, `email`, `profile`, and `https://www.googleapis.com/auth/gmail.send`. The profile supplies the account display name; the verified ID token's stable `sub` supplies identity. No inbox, settings, alias discovery, modify or delete permission is requested.
5. Create a **Web application** OAuth client under Clients. Register this exact Authorized redirect URI for the default local application:

   ```text
   http://localhost:3000/api/integrations/google/callback
   ```

   The callback is a Nest route reached through Next's existing `/api` proxy. Using the **same browser origin** preserves the HttpOnly application session and OAuth browser-binding cookie. Do not replace `localhost:3000` with `127.0.0.1:4000`: those are different origins and do not share the initiating browser cookie. Do not add wildcards. Browser JavaScript does not exchange tokens; an Authorized JavaScript origin is not used by this flow.
6. Locally edit **backend/.env yourself**, retaining its existing database/session/key configuration. Never paste secrets into chat, source control, frontend code, screenshots or `NEXT_PUBLIC_` variables. Add the backend client ID and secret and the exact URI above from `.env.example`. A missing client/key/valid callback disables Connect with Google, with an actionable UI explanation.
7. Configure the existing `SMTP_CREDENTIAL_KEYS` and `SMTP_ACTIVE_KEY_ID` keyring with a real random 32-byte key. Existing relay keys must stay available. OAuth uses the same authenticated AES-256-GCM infrastructure, with a workspace and connection ID as associated data.
8. Run `npm run dev` in backend and frontend. Log in at **http://localhost:3000**, choose the intended workspace → Getting started → Connect email → Connect with Google. Choose the registered test account on Google's official consent screen and explicitly allow sending. Confirm the returned primary address. Do not use a Google password in CampaignOS.
9. Leave `GOOGLE_GMAIL_SENDING_ENABLED=false`, `GOOGLE_GMAIL_TEST_MODE=true`, and `ENABLE_CAMPAIGN_SENDING=false` while validating authorization, sender settings, contact consent and drafts. Test mode **blocks sends**, rather than fabricating successful submissions or connections. The Google consent project's Testing audience is separate from this application's sending test-mode flag.
10. Before any separately authorized controlled live send: configure a real HTTPS `SENDING_PUBLIC_BASE_URL` that routes public unsubscribe requests, a separate `UNSUBSCRIBE_SIGNING_KEY`, all three live sending switches, explicit workspace authorization in Sending infrastructure → Health & limits, a connected primary sender with postal address, an eligible opted-in segment, valid content and current approval. Use only an authorized test recipient. **No live Google flow or live send was performed during this implementation.**

For production use `APP_ORIGIN=https://your-verified-app-domain` and `GOOGLE_OAUTH_REDIRECT_URI=https://your-verified-app-domain/api/integrations/google/callback`. Route `/api` to Nest and keep the callback on that same origin. Register the exact URI in a production OAuth client. Set production HTTPS/session configuration and retain encryption/signing keys securely. Submit the sensitive-scope verification requested by Google with accurate branding, scope justification, public privacy policy and a demonstration of the actual authorization/send/disconnect flow. Follow [Google's branding rules](https://developers.google.com/identity/branding-guidelines). Publishing the consent screen or passing local tests does not complete verification. Operator policies must explain Google data use, retention, access removal and deletion requests; this source repository cannot supply your organization's legal identity or verified-domain documents.

## What was reused and changed

The existing implementation already supplied authentication, role-scoped workspaces, contacts/consent/imports, verification, eight original templates, campaign revisions/approvals/scheduling, the durable PostgreSQL delivery queue, SMTP adapters, encryption, provider events and unsubscribe handling. These continue to be used. There is no second campaign engine, new application, Docker or payment processing.

New backend files in `backend/src/google/` implement Google authorization, connection management, the Gmail adapter and workspace onboarding. `backend/src/sending/provider-router.ts` selects Gmail or the existing SMTP/capture adapter. Changes to the sending service preserve the shared approval, consent mutex, suppression, lease, idempotency and event handling. Campaign sender/readiness APIs recognize a Google-authorized primary identity without claiming custom-domain ownership. Advanced SMTP editing rejects Google connections rather than rewriting their credentials.

New frontend files `frontend/components/google/google-onboarding.tsx` and `frontend/app/google.css` add the six-step wizard, Google cards, primary sender form, account settings/reconnect/disconnect, importer, template previews/draft creation and actual readiness checks. The dedicated `frontend/app/api/integrations/google/callback/route.ts` forwards the callback without the generic rewrite proxy's query-string error logging. Workspace navigation, the overview entry card, campaign sender chooser and provider submission metrics use the existing dark/light design system. No campaign starts during onboarding. Steps can be skipped/resumed; step completion never grants sending authorization.

Dependency added: official `google-auth-library` 11.3.4, pinned exactly. Prisma remains 6.19.3. No automatic dependency-major or audit-force upgrade was performed.

## Database migration and preservation

Migration `20261111170000_google_integration` was explained before application and deployed non-destructively. It creates five tables: `GoogleEmailConnection`, `GoogleOAuthState`, `GoogleAccountControl`, `GoogleSendReservation`, `WorkspaceOnboarding`, with tenant foreign keys, indexes and uniqueness constraints. It adds nullable HTTP/provider-message-ID fields to `DeliveryAttempt` and permits `SenderAddress.sendingDomainId` to be null for OAuth identities. Existing sender/domain foreign keys and values stay intact. **No records/tables were deleted, no reset was run, and backend/.env was not overwritten.**

Google connections reuse an existing relay row with mode `GMAIL` as the queue's provider handle. That row has no SMTP credentials; it is never connected through SMTP. OAuth establishes only the account's primary address. Google senders have no domain ownership record; authenticating Gmail does not verify `gmail.com` or a customer's DNS domain. Existing SMTP sender-address conflicts are reported without replacing the working identity.

## Security and lifecycle

- Authorization code flow: PKCE S256, cryptographic state/nonce/browser secret, hashed state/session/browser/nonce bindings, encrypted verifier, ten-minute expiry and an atomic single-use state claim. The callback rechecks active Owner/Admin membership, the initiating authenticated session and exact redirect. Parallel flows have distinct HttpOnly SameSite=Lax callback cookies. Production requires HTTPS.
- The official Google SDK checks ID-token signature, issuer, audience and expiry; CampaignOS also checks verified email, stable subject, authorized party when present, nonce and granted send scope. A query email or workspace ID cannot authorize a connection.
- Tokens stay backend-only, authenticated-encrypted and tenant-bound. Account/status/capability APIs omit tokens, encrypted payloads, Google subject and internal account hash. Fixed Google endpoints reject redirects, bound response size, time out and expose only sanitized error codes. Do not enable infrastructure access logging of callback query strings, request bodies, authorization headers or cookies.
- Offline access is required for `CONNECTED` status. A missing refresh token produces `REAUTH_REQUIRED`; re-consent can retain an existing valid refresh grant for the same connection. Refresh uses a PostgreSQL advisory lock and fresh row read so workers do not concurrently rotate credentials. Revoked credentials stop the queue, clear local tokens and require explicit reconnect.
- Key rotation: add the new key ID while retaining old keys, switch `SMTP_ACTIVE_KEY_ID`, then reconnect or allow normal token refresh to re-encrypt using the new key. Do not remove an old key until every encrypted credential/state using it is expired or rewrapped. Merely changing the active key does not bulk-rewrite stored tokens.
- Reconnect must select the same stable Google account. Choosing another account requires a new connection. Changing sender settings or reconnecting invalidates pending approvals/schedules and pauses affected jobs. Existing frozen dispatches cannot silently adopt changed sender credentials; deliberately review a new revision/campaign as appropriate.
- Disconnect immediately clears local tokens, disables the provider, invalidates outstanding workspace OAuth flows, removes sender authorization and pauses queued work. Google token revocation is best effort, reported honestly; on failure, remove CampaignOS in Google Account → third-party connections. Revocation can affect other connections that share the same Google app grant. Records/history and suppression stay preserved; already submitted messages cannot be recalled. Account/data erasure requests should follow the operator's published policy; disconnect itself deliberately does not delete customer records.

## Sending behavior and limits

The Gmail adapter renders the existing canonical HTML/plain-text template through Nodemailer into CRLF MIME, then sends base64url `raw` to `https://gmail.googleapis.com/gmail/v1/users/me/messages/send`. It preserves personalization, stable Message-ID, an authorized Reply-To, marketing identity/postal address, visible unsubscribe and RFC8058 one-click headers. Only the connected primary address is allowed as From. Arbitrary aliases are unavailable because checking send-as settings would require a broader scope.

HTTP 200 with a Google message ID becomes **ACCEPTED_BY_PROVIDER**, records HTTP status/provider ID and an acceptance timestamp, and leaves delivery unconfirmed. Send-only access supplies no inbox reading, confirmed delivery, bounce or complaint feed. Existing known suppressions and authenticated provider-event infrastructure continue to apply; no Gmail analytics are fabricated.

Default operator ceilings are **50 submissions per rolling 24 hours**, **6 per minute**, and **50 recipients per campaign**. Workspace account settings may reduce those limits. Env ceilings are bounded (daily 1–1000, minute 1–30, campaign 1–200); raising them never overrides Google policy. Workspace-wide limits and existing global/destination limits also apply. Durable reservations count attempts conservatively, including failed/uncertain attempts, across every workspace linked to the same stable Google account. Reconnect does not reset reservations. Only one account submission may be in progress at a time across workspaces. Local captures do not consume Gmail allowance.

429 and recognized quota errors pause work with bounded Retry-After/cooldown; daily account restrictions wait at least 24 hours. Resume revalidates provider policy and quotas. Authentication/organization/API-configuration errors stop affected work with an actionable connection status. There is no automatic account rotation or fallback to circumvent restrictions. Provider acceptance followed by lost response, malformed success, timeout or 5xx is **UNKNOWN** and never automatically resent: Gmail messages.send has no client idempotency key. Transient failures before submission use bounded queue retry. Campaign idempotency and durable submission markers prevent normal duplicate work.

Audience checks reject campaigns exceeding the available account/workspace allowance or campaign size and suggest an authorized dedicated bulk provider. Audience eligibility and suppression are checked again before every submission. Google OAuth does not grant marketing consent. CampaignOS makes no promise of 10,000-recipient Gmail delivery, maximum published Workspace quotas, inbox placement or administrator-policy bypass.

## API reference

All workspace routes require an active membership. Owner/Admin controls Google accounts; campaign managers/editors can update onboarding and create drafts; analysts can read. Mutations require the configured exact browser Origin and use existing session authentication and rate limits.

| Method | Path under `/api` | Result |
| --- | --- | --- |
| GET | `/workspaces/:w/integrations/google` | Redacted accounts, usage, capabilities, configuration availability |
| POST | `/workspaces/:w/integrations/google/connect` | Authorization URL and expiry; HttpOnly flow cookie |
| GET | `/integrations/google/callback` | Validates single-use state and redirects to onboarding with safe result only |
| POST | `/workspaces/:w/integrations/google/:id/reconnect` | Fresh authorization for that account |
| PATCH | `/workspaces/:w/integrations/google/:id` | Versioned display name, authorized reply-to, postal address and reduced allowances |
| POST | `/workspaces/:w/integrations/google/:id/disconnect` | Requires `{ "confirm": true }`; local clear and remote revocation result |
| GET | `/workspaces/:w/integrations/google/:id/status` | Redacted account and usage |
| GET | `/workspaces/:w/integrations/google/:id/capabilities` | Explicit send/read/analytics capabilities |
| GET/PATCH | `/workspaces/:w/onboarding` | Actual readiness / persisted steps, skip, pause, selected campaign |
| POST | `/workspaces/:w/onboarding/campaign` | Original-template draft; never sends |

Existing campaign `/send`, `/pause`, `/resume`, `/cancel` and `/delivery` routes handle both providers. First create an approved `/schedule`, then explicitly arm it through `/send` with `scheduled: true`; scheduling alone does not send. No browser API exposes or directly refreshes Google tokens.

## Validation and evidence

Run backend `npm run typecheck`, `npm run build`, `npm test`, `npm run test:google`, and existing integration scripts. Google unit/integration tests use only mocked Google transport, actual Nest routes and isolated PostgreSQL schemas. The schemas are retained for inspection. `test/google-fake.cjs` and `test/serve-google-ui.cjs` are explicit test helpers; no production environment flag or HTTP route installs a mock.

For browser checks, set `TEST_SCHEMA` to the retained Google integration fixture schema and run `node test/serve-google-ui.cjs` in backend (port 4012), then `npm run start -- -p 3001` in the built frontend and `npx playwright test test/google.spec.ts`. The test forwards application APIs to the isolated backend and mocks the Google origin, token exchange and identity verification. This verifies application behavior, not Google's hosted consent screen, real token issuance or production approval. Never point these fixtures at the public schema.

Validation results and screenshots are recorded in `docs/evidence/google-integration/`. Operational limitations remaining are the operator's real Cloud credentials, registered/verified domains and public policies, Google verification, a controlled live OAuth test and separately authorized live sending test. Until those are completed, leave live sending disabled.

Validated on 11 November 2026:

| Check | Result |
| --- | --- |
| Backend and frontend TypeScript checks / production builds | Passed |
| Backend unit tests | 55 passed |
| Google OAuth/onboarding/Gmail integration (isolated PostgreSQL) | 18 passed, including parent suite |
| Milestone 1–4 HTTP regressions, including focused campaign suite | 39 passed, including suite parents |
| Milestone 5 focused HTTP/queue regressions | 16 passed, including parent suite |
| Existing desktop/tablet/mobile browser regressions | 11 passed |
| Google onboarding / safe callback browser checks | 4 passed |
| Prisma validation, migration status and live schema diff | Valid; 9 migrations current; no difference |
| Synthetic verification batch | 10,000 processed, 352,626 ms |
| Synthetic local-capture delivery batch | 10,000 captured; 10,000 unique message IDs; 20 retained MIME samples; zero external submissions |

The long capture run was interrupted by the execution environment after partially completing. `TEST_SCHEMA=campaignos_test_1794416366908 node test/resume-capture.cjs` recovered the existing durable job and completed the remaining records in 385,726 ms without recreating its contacts or recipient rows. This is a recovered load validation, not a claim that the interrupted test process exited successfully. The focused sending suite passed independently. The current Google integration fixture is `campaignos_test_1794417038219`; the browser fixture is `campaignos_test_1794415706188`. All are isolated schemas, retained for inspection.

Screenshots include desktop dark/light welcome, connect, sender, import and readiness; tablet/phone welcome, connection cards, account settings, templates and readiness. They use synthetic identities and mocked Google authorization. The source checkpoint comparison in `docs/evidence/google-integration/source-changes.json` lists modified/new files and hashes. No pre-existing application source file was removed.

Final local services were restored at `http://localhost:3000` and `http://127.0.0.1:4000`; frontend and API health smoke checks returned HTTP 200. The same-origin callback proxy returned a sanitized HTTP 303 with `Cache-Control: no-store`. Temporary QA services on 3001/4011/4012 were stopped. Live external/Gmail sending switches are off in the restored process environment; backend/.env remains unchanged.
