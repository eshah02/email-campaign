-- F3 (owner decision 2026-12-14): sharing contacts no longer lets colleagues send to them. A member authorizes campaign
-- use explicitly, per list and per person, and can revoke it. One new, empty table; no existing table or row changes.
-- Forward-only; reverting means dropping the table (sending by others then stays refused, the safe direction).
--
-- D7: one statement (a DO block), atomic however it is sent; local 5 s lock timeout (the foreign key briefly
-- locks "Workspace").
DO $migration$
BEGIN
PERFORM set_config('lock_timeout', '5s', true);

CREATE TABLE "CompanyContactUseGrant" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "ownerUserId" TEXT NOT NULL,
    "segmentId" TEXT NOT NULL,
    "granteeUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMP(3),
    "revokedBy" TEXT,
    "revokeReason" TEXT,
    CONSTRAINT "CompanyContactUseGrant_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "CompanyContactUseGrant_workspaceId_segmentId_granteeUserId_idx" ON "CompanyContactUseGrant"("workspaceId", "segmentId", "granteeUserId");
CREATE INDEX "CompanyContactUseGrant_workspaceId_ownerUserId_idx" ON "CompanyContactUseGrant"("workspaceId", "ownerUserId");
CREATE INDEX "CompanyContactUseGrant_workspaceId_granteeUserId_idx" ON "CompanyContactUseGrant"("workspaceId", "granteeUserId");

ALTER TABLE "CompanyContactUseGrant" ADD CONSTRAINT "CompanyContactUseGrant_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
END
$migration$;
