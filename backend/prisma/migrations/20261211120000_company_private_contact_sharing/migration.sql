-- Phase B (R-14): an employee's private contacts stay private unless that member explicitly shares them.
-- Sharing lets company admins see the contacts (read only) and lets admins or collaborators dispatch
-- the member's own campaigns to the member's private lists. Small company-only table; metadata-only change.
-- D7: the whole migration is ONE statement (a DO block), so it is atomic however it is sent, and a
-- failure never leaves the session inside an aborted transaction (PostgreSQL's own error and SQLSTATE
-- reach Prisma, which records the failed attempt). The lock timeout is local to this statement's
-- transaction: if a table lock is not granted within 5 seconds the migration stops and rolls back
-- instead of queueing behind a long-running query and blocking every later query on that table.
DO $migration$
BEGIN
PERFORM set_config('lock_timeout', '5s', true);

ALTER TABLE "CompanyMemberSettings" ADD COLUMN "contactsShared" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "contactsSharedAt" TIMESTAMP(3);
END
$migration$;
