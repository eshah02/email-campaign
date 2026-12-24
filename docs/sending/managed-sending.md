# Managed Sending

Managed Sending lets an individual customer send campaigns without a domain of their own. They send from an address on EmailGenZ's shared sending subdomain, for example `Roots Multimedia <roots@send.emailgenz.com>`. Each customer chooses their own business display name and email prefix, and replies go to their verified account email. Google Sending is included. The plan is $30 a month, sold through the same Paddle checkout as the other plans.

## How it works

- **Shared domain.** A platform administrator registers the subdomain set in `MANAGED_SENDING_DOMAIN` in EmailGenZ's campaign Resend account. EmailGenZ then creates a sending key restricted to that one domain and stores it encrypted (`PlatformSendingDomain`). The key is read only when a message is submitted. It is never copied into a customer connection, and it is never returned by any API. A background check every 10 minutes re-confirms the domain with Resend. The domain must have been confirmed within the last 24 hours, otherwise sending stops.
- **One sender identity per workspace.** The workspace Owner chooses a business display name, an email prefix, a reply-to address and a postal address, and confirms that the workspace only sends to people who agreed to receive its email. EmailGenZ then creates the following, in one transaction (`ManagedSenderIdentity`):
  - a sending connection, which holds only the shared domain's name;
  - the sender address, `<prefix>@<MANAGED_SENDING_DOMAIN>`, built on the server from the saved prefix (the request cannot name a domain or a full address);
  - the Owner's sender grant.
- **Email prefix.** 2 to 32 lowercase letters, numbers and single hyphens, starting and ending with a letter or number; input is trimmed and lowercased. Reserved and system names (admin, support, security, postmaster, abuse, no-reply, mailer-daemon, anything containing "emailgenz" and similar) are refused. A prefix belongs to one workspace at a time: availability is shown live while typing (`GET /api/workspaces/:id/sending/managed/prefix?prefix=`, Owner only, 120 per minute), and the database's unique index and format check settle two workspaces asking at the same moment (the second gets `PREFIX_TAKEN`). A prefix a workspace gives up (by changing it, or by its sender being deleted) is held for that workspace for exactly 15 days (`ManagedPrefixReservation`): no other workspace can take it (`409 PREFIX_HELD`), the workspace can take it back, and after 15 days anyone can choose it, with no clean-up job. A database trigger on `ManagedSenderIdentity` creates the hold and refuses other workspaces, so the rule holds for every write path; a check constraint keeps every hold at exactly 15 days. The Owner confirms a prefix change in a dialog that shows the old and new addresses and the 15-day hold.
- **Business display name.** Any legitimate business or brand name, 2 to 60 characters after trimming; it does not have to match the account or workspace name. Refused: email or web addresses, quotes, angle brackets, backslashes, line breaks and invisible characters, the EmailGenZ name, and names that are only a role ("Support", "Security Team", "No-Reply"). EmailGenZ cannot verify that a name belongs to the customer; impersonating another business is handled by complaint monitoring, the abuse guard and the terms.
- **Changing the identity.** The Owner can change name, prefix, reply-to and postal address at any time (with the current version, otherwise 409). The sender's authorization (classification, owner confirmation and grants) moves to the new address in the same transaction, and the change is audited with the old and new address. Each send job keeps the From name and address it was dispatched with in its snapshot, so campaign history is not rewritten; jobs still queued under the old identity stop with `SENDER_CHANGED`, and campaigns must be approved again for the new identity.
- **Reply-to.** It must be the verified account email of the workspace Owner or an Admin. This is re-checked for every campaign and every message (`MANAGED_REPLY_TO_CHANGED`).
- **Fixed sender name and connection.** Campaigns always send with the display name saved in Managed Sending; a campaign's own From name is not used on the shared domain. The connection's on/off state and limits are run by EmailGenZ (only its label can be renamed); a workspace sends less with its own workspace sending limits. The connection is retested automatically every cycle, without calling Resend.
- **Individual workspaces only.** Company plans send from company domains with Domain Sending.
- **Every usual check still applies**, at every dispatch step:
  - consent, suppression and unsubscribe;
  - approval and sender authorization;
  - the subscription;
  - Managed plan limits (`MANAGED_DAILY_SEND_LIMIT`, `MANAGED_MONTHLY_SEND_LIMIT`);
  - the shared Resend account limits;
  - workspace and platform suspensions;
  - the global kill switch.
- **Platform approval** is automatic once the Owner's email is verified, the Managed Sending subscription is active and the shared domain is verified and not suspended. A platform administrator's revocation is final, as for Domain Sending.
- **Abuse protection.** A workspace's own complaint threshold suspends that workspace, as before. In addition, when complaints come from `MANAGED_DOMAIN_COMPLAINT_LIMIT` (default 3) different Managed Sending workspaces within 24 hours, the shared domain is suspended. That pauses all Managed Sending, but not Domain or Google Sending. A platform administrator resumes it after review.
- **Events.** Delivery events for the shared domain arrive on the shared account webhook (`/api/webhooks/email-provider/resend-managed`), the same one Domain Sending uses. Events for Managed connections are refused on the per-connection route.

## Billing

- **When it is on sale.** Managed Sending is on sale only when `MANAGED_SENDING_ENABLED=true` and all of the following are valid:
  - `PADDLE_PRICE_MANAGED`;
  - `MANAGED_DAILY_SEND_LIMIT` and `MANAGED_MONTHLY_SEND_LIMIT`;
  - `MANAGED_SENDING_DOMAIN`.
- **Anything missing** keeps it "Coming soon". It never closes checkout or blocks sending for the other plans.
- **Purchases** use the existing Paddle checkout and webhook. A subscription carrying the Managed price is granted only if it was bought from a Managed checkout, or if it is a renewal of a recorded Managed subscription. So switching sales off never revokes a paid subscription, and a price swapped to Managed in Paddle grants nothing.
- **Plan changes:** Google, Domain and Managed can be swapped while Managed is on sale.

## Turning it on (owner steps)

Before you start, all of these must already be set in production, and Domain Sending uses them too:
- `ENABLE_MANAGED_SENDING_ONBOARDING`
- `CAMPAIGN_RESEND_MANAGEMENT_KEY`
- `ENABLE_RESEND_CAMPAIGNS`
- `RESEND_DOMAIN_CAPACITY`
- `RESEND_ACCOUNT_DAILY_LIMIT` and `RESEND_ACCOUNT_MONTHLY_LIMIT`

Then:

1. **Paddle sandbox.** Create a product "Managed Sending" with a monthly USD price of exactly $30.00 and no trial. Copy its price ID (`pri_…`).
2. **Choose the subdomain,** for example `send.emailgenz.com`. It must be a subdomain EmailGenZ controls in DNS, and no customer may have added it in Domain Sending.
3. **Railway (production), without `MANAGED_SENDING_ENABLED` yet.** Set:
   - `PADDLE_PRICE_MANAGED` to the price ID;
   - `MANAGED_SENDING_DOMAIN` to the subdomain;
   - `MANAGED_DAILY_SEND_LIMIT` and `MANAGED_MONTHLY_SEND_LIMIT` to the per-customer caps.

   Optionally set `MANAGED_DOMAIN_COMPLAINT_LIMIT`.
4. **Register the domain.** Signed in as a platform administrator on the app, run `POST /api/platform/sending/managed-domain` with body `{}`.
   - It registers the subdomain in the Resend account (one domain slot) and creates the shared webhook if none exists.
   - It returns the DNS records Resend requires. `GET /api/platform/sending/managed-domain` shows them again.
5. **DNS.** Add exactly those records at the DNS provider. Add a DMARC record for the subdomain as well (for example `_dmarc.send` `v=DMARC1; p=quarantine`).
6. **Check the domain.** Run `POST /api/platform/sending/managed-domain` again, or wait for the 10-minute check, until `status` is `VERIFIED` and `hasSendingKey` is `true`.
7. **Turn it on.** Set `MANAGED_SENDING_ENABLED=true` on Railway. The plan appears with a Subscribe button on Plans & billing, and the Managed Sending tab offers setup.

To pause all Managed Sending, run `POST /api/platform/sending/managed-domain/suspension` with `{"suspended":true,"reason":"…"}`. Send `false` to resume. To stop selling it, remove `MANAGED_SENDING_ENABLED`: existing subscribers keep their subscription, but nothing sends while it is off.

## Shared limits

Managed Sending mail counts towards the shared Resend account allowance (`RESEND_ACCOUNT_DAILY_LIMIT` / `RESEND_ACCOUNT_MONTHLY_LIMIT`), together with every other customer. On Resend's Free plan that is 100 a day and 3,000 a month for everyone. The shared domain also takes one of the account's domain slots (three on the Free plan).
