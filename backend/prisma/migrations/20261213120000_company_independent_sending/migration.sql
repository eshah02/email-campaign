-- D-C3 (final owner decision, 2026-12-09): Campaign Managers send on their own by default. A new company's
-- sending rules, a new Campaign Manager's settings and a new invitation default to "can send" and "no approval
-- needed". Owners and Administrators can still turn approval on, per company (Sending rules) or per person.
--
-- Column defaults only. No existing row changes: settings an admin already chose stay exactly as they are.
-- Sending safety is not affected: sending suspension, domain checks, sender authorization, limits, the
-- do-not-email list and unsubscribes are enforced by the sending engine regardless of these values.
-- Forward-only; reverting means setting the previous defaults (false / true) again. Idempotent.
--
-- D7: one statement (a DO block), atomic however it is sent; local 5 s lock timeout.
DO $migration$
BEGIN
PERFORM set_config('lock_timeout', '5s', true);

ALTER TABLE "CompanySendingPolicy" ALTER COLUMN "defaultCanSend" SET DEFAULT true;
ALTER TABLE "CompanySendingPolicy" ALTER COLUMN "defaultRequiresApproval" SET DEFAULT false;
ALTER TABLE "CompanyMemberSettings" ALTER COLUMN "canSend" SET DEFAULT true;
ALTER TABLE "CompanyMemberSettings" ALTER COLUMN "requiresApproval" SET DEFAULT false;
ALTER TABLE "CompanyInvitationTerms" ALTER COLUMN "canSend" SET DEFAULT true;
ALTER TABLE "CompanyInvitationTerms" ALTER COLUMN "requiresApproval" SET DEFAULT false;
END
$migration$;
