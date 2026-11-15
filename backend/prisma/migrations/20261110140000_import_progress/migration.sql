-- Add durable import staging and progress without removing existing data.
ALTER TABLE "ContactImportJob" ADD COLUMN "processed" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "payload" JSONB, ADD COLUMN "headers" JSONB, ADD COLUMN "mapping" JSONB;
UPDATE "ContactImportJob" SET "processed" = "total" WHERE "state" = 'completed';
CREATE UNIQUE INDEX "ContactImportJob_id_workspaceId_key" ON "ContactImportJob"("id", "workspaceId");
ALTER TABLE "ContactImportError" ADD COLUMN "workspaceId" TEXT;
UPDATE "ContactImportError" e SET "workspaceId" = j."workspaceId" FROM "ContactImportJob" j WHERE j."id" = e."jobId";
ALTER TABLE "ContactImportError" ALTER COLUMN "workspaceId" SET NOT NULL;
ALTER TABLE "ContactImportError" DROP CONSTRAINT "ContactImportError_jobId_fkey";
ALTER TABLE "ContactImportError" ADD CONSTRAINT "ContactImportError_jobId_workspaceId_fkey"
 FOREIGN KEY ("jobId", "workspaceId") REFERENCES "ContactImportJob"("id", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;
CREATE INDEX "Contact_workspaceId_createdAt_id_idx" ON "Contact"("workspaceId", "createdAt", "id");
