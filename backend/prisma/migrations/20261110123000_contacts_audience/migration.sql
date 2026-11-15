-- Additive CampaignOS contacts and audience-management schema.
ALTER TABLE "Contact"
  ADD COLUMN "phone" TEXT,
  ADD COLUMN "company" TEXT,
  ADD COLUMN "country" TEXT,
  ADD COLUMN "source" TEXT,
  ADD COLUMN "customFields" JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN "verificationStatus" "VerificationStatus" NOT NULL DEFAULT 'PENDING';

ALTER TABLE "Segment"
  ADD COLUMN "description" TEXT,
  ADD COLUMN "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

ALTER TABLE "Suppression"
  ADD COLUMN "email" TEXT,
  ADD COLUMN "source" TEXT NOT NULL DEFAULT 'manual';

CREATE TABLE "Tag" (
  "id" TEXT NOT NULL,
  "workspaceId" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "normalizedName" TEXT NOT NULL,
  "color" TEXT NOT NULL DEFAULT '#64748B',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "Tag_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ContactTag" (
  "workspaceId" TEXT NOT NULL,
  "contactId" TEXT NOT NULL,
  "tagId" TEXT NOT NULL,
  CONSTRAINT "ContactTag_pkey" PRIMARY KEY ("contactId", "tagId")
);

CREATE TABLE "ConsentEvent" (
  "id" TEXT NOT NULL,
  "workspaceId" TEXT NOT NULL,
  "contactId" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "proof" TEXT,
  "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ConsentEvent_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ContactImportJob" (
  "id" TEXT NOT NULL,
  "workspaceId" TEXT NOT NULL,
  "filename" TEXT NOT NULL,
  "mode" TEXT NOT NULL,
  "state" TEXT NOT NULL DEFAULT 'processing',
  "total" INTEGER NOT NULL DEFAULT 0,
  "accepted" INTEGER NOT NULL DEFAULT 0,
  "duplicates" INTEGER NOT NULL DEFAULT 0,
  "invalid" INTEGER NOT NULL DEFAULT 0,
  "skipped" INTEGER NOT NULL DEFAULT 0,
  "updated" INTEGER NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "completedAt" TIMESTAMP(3),
  CONSTRAINT "ContactImportJob_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ContactImportError" (
  "id" TEXT NOT NULL,
  "jobId" TEXT NOT NULL,
  "rowNumber" INTEGER NOT NULL,
  "email" TEXT,
  "message" TEXT NOT NULL,
  CONSTRAINT "ContactImportError_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "Tag_workspaceId_normalizedName_key" ON "Tag"("workspaceId", "normalizedName");
CREATE UNIQUE INDEX "Tag_id_workspaceId_key" ON "Tag"("id", "workspaceId");
CREATE INDEX "Tag_workspaceId_createdAt_idx" ON "Tag"("workspaceId", "createdAt");
CREATE INDEX "ContactTag_workspaceId_tagId_idx" ON "ContactTag"("workspaceId", "tagId");
CREATE INDEX "ConsentEvent_workspaceId_contactId_occurredAt_idx" ON "ConsentEvent"("workspaceId", "contactId", "occurredAt");
CREATE INDEX "ContactImportJob_workspaceId_createdAt_idx" ON "ContactImportJob"("workspaceId", "createdAt");
CREATE INDEX "ContactImportError_jobId_rowNumber_idx" ON "ContactImportError"("jobId", "rowNumber");
CREATE INDEX "Suppression_workspaceId_createdAt_idx" ON "Suppression"("workspaceId", "createdAt");

ALTER TABLE "Tag" ADD CONSTRAINT "Tag_workspaceId_fkey"
  FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ContactTag" ADD CONSTRAINT "ContactTag_contactId_workspaceId_fkey"
  FOREIGN KEY ("contactId", "workspaceId") REFERENCES "Contact"("id", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ContactTag" ADD CONSTRAINT "ContactTag_tagId_workspaceId_fkey"
  FOREIGN KEY ("tagId", "workspaceId") REFERENCES "Tag"("id", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ConsentEvent" ADD CONSTRAINT "ConsentEvent_contactId_workspaceId_fkey"
  FOREIGN KEY ("contactId", "workspaceId") REFERENCES "Contact"("id", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ContactImportJob" ADD CONSTRAINT "ContactImportJob_workspaceId_fkey"
  FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ContactImportError" ADD CONSTRAINT "ContactImportError_jobId_fkey"
  FOREIGN KEY ("jobId") REFERENCES "ContactImportJob"("id") ON DELETE CASCADE ON UPDATE CASCADE;
