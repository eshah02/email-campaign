-- AlterTable
ALTER TABLE "Campaign" ADD COLUMN     "createdBy" TEXT,
ADD COLUMN     "updatedBy" TEXT;

-- Backfill only from recorded revision actors. Legacy rows without evidence
-- retain NULL ownership; no creator is invented and no customer data is removed.
UPDATE "Campaign" c
SET "createdBy" = (SELECT r."actorUserId" FROM "CampaignRevision" r WHERE r."campaignId" = c.id AND r."workspaceId" = c."workspaceId" ORDER BY r.version ASC LIMIT 1),
    "updatedBy" = (SELECT r."actorUserId" FROM "CampaignRevision" r WHERE r."campaignId" = c.id AND r."workspaceId" = c."workspaceId" ORDER BY r.version DESC LIMIT 1)
WHERE c."createdBy" IS NULL AND c."updatedBy" IS NULL;

-- AddForeignKey
ALTER TABLE "Campaign" ADD CONSTRAINT "Campaign_createdBy_fkey" FOREIGN KEY ("createdBy") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Campaign" ADD CONSTRAINT "Campaign_updatedBy_fkey" FOREIGN KEY ("updatedBy") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Campaign" ADD CONSTRAINT "Campaign_approvedBy_fkey" FOREIGN KEY ("approvedBy") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
