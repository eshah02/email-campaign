-- Company Campaign Sending (Phase B, owner decisions O1 and O4).
-- O4: recipient list names become unique per owner instead of per workspace. Segment.ownerKey is ''
--     for every non-company list (individual workspaces keep exactly the old rule) and the owner's user
--     id for company lists. Shared-list name uniqueness is enforced by the application under a lock.
-- O1: Segment.audienceChangedAt records when contacts were moved to the list owner (member removal);
--     the sending engine refuses approvals older than that.
-- The only data change fills ownerKey for company lists that already have an owner. Company lists exist
-- only where the company module has been used (never in production at the time of writing).

-- AlterTable
ALTER TABLE "Segment" ADD COLUMN     "audienceChangedAt" TIMESTAMP(3),
ADD COLUMN     "ownerKey" TEXT NOT NULL DEFAULT '';

-- Backfill company list owners
UPDATE "Segment" s SET "ownerKey" = s."ownerUserId"
FROM "Workspace" w
WHERE w."id" = s."workspaceId" AND w."kind" = 'COMPANY' AND s."ownerUserId" IS NOT NULL;

-- CreateIndex
CREATE UNIQUE INDEX "Segment_workspaceId_ownerKey_name_key" ON "Segment"("workspaceId", "ownerKey", "name");

-- DropIndex
DROP INDEX "Segment_workspaceId_name_key";
