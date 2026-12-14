-- D-C6 (owner decision 2026-12-13, Option A): private contacts of a removed member are locked, not moved.
-- Two new, empty tables. No existing table or row changes. Forward-only; reverting means dropping both
-- tables (only after releasing or accepting the loss of the lock records).
--
-- D7: one statement (a DO block), atomic however it is sent; local 5 s lock timeout (the foreign key
-- briefly locks "Workspace").
DO $migration$
BEGIN
PERFORM set_config('lock_timeout', '5s', true);

CREATE TABLE "CompanyContactLock" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "formerUserId" TEXT NOT NULL,
    "formerName" TEXT NOT NULL,
    "removedBy" TEXT NOT NULL,
    "lockedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "contacts" INTEGER NOT NULL,
    "lists" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'LOCKED',
    "releasedBy" TEXT,
    "releasedTo" TEXT,
    "releasedAt" TIMESTAMP(3),
    "releasedContacts" INTEGER,
    "keptContacts" INTEGER,
    CONSTRAINT "CompanyContactLock_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "CompanyContactLockItem" (
    "lockId" TEXT NOT NULL,
    "contactId" TEXT NOT NULL,
    CONSTRAINT "CompanyContactLockItem_pkey" PRIMARY KEY ("lockId","contactId")
);

CREATE INDEX "CompanyContactLock_workspaceId_status_lockedAt_idx" ON "CompanyContactLock"("workspaceId", "status", "lockedAt");

ALTER TABLE "CompanyContactLock" ADD CONSTRAINT "CompanyContactLock_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CompanyContactLockItem" ADD CONSTRAINT "CompanyContactLockItem_lockId_fkey" FOREIGN KEY ("lockId") REFERENCES "CompanyContactLock"("id") ON DELETE CASCADE ON UPDATE CASCADE;
END
$migration$;
