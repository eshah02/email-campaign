-- Phase C: company roles. Before Phase C a company "Employee" was stored as the workspace role EDITOR.
-- Phase C gives company workspaces five roles (Owner, Admin, Campaign Manager, Editor, Analyst), where Editor
-- is a new, narrower role (content only, never sends). So that nobody's access changes, every existing
-- company EDITOR membership and pending company EDITOR invitation becomes CAMPAIGN_MANAGER, the role whose
-- rights (governed by CompanyMemberSettings) match what an Employee could do.
--
-- emailgenz: destructive-change-reviewed
-- Reviewed rewrite: only the role value of rows in COMPANY workspaces changes, from EDITOR to CAMPAIGN_MANAGER.
-- No row is deleted, no other column changes, individual (non-company) workspaces are untouched, and the
-- statement is idempotent (running it again changes nothing). Rollback, if ever needed: the audit trail is
-- unaffected, and the reverse UPDATE (CAMPAIGN_MANAGER -> EDITOR, company workspaces only) restores the
-- previous values, because company workspaces never had CAMPAIGN_MANAGER members before this migration.
-- No schema change.
--
-- D7: one statement (a DO block), atomic however it is sent; local 5 s lock timeout.
DO $migration$
BEGIN
PERFORM set_config('lock_timeout', '5s', true);

UPDATE "Membership" SET "role" = 'CAMPAIGN_MANAGER'
WHERE "role" = 'EDITOR' AND "workspaceId" IN (SELECT "id" FROM "Workspace" WHERE "kind" = 'COMPANY');

UPDATE "Invitation" SET "role" = 'CAMPAIGN_MANAGER'
WHERE "role" = 'EDITOR' AND "acceptedAt" IS NULL AND "workspaceId" IN (SELECT "id" FROM "Workspace" WHERE "kind" = 'COMPANY');
END
$migration$;
