BEGIN;
-- DropIndex
DROP INDEX "CampaignSendJob_campaignId_revisionId_mode_key";

-- AlterTable
ALTER TABLE "CampaignSendJob" ADD COLUMN     "automationExecutionId" TEXT,
ADD COLUMN     "dispatchScope" TEXT NOT NULL DEFAULT 'CAMPAIGN';

-- CreateTable
CREATE TABLE "AutomationWorkflow" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "draftRevision" INTEGER NOT NULL DEFAULT 1,
    "draft" JSONB NOT NULL,
    "publishedVersion" INTEGER,
    "activatedBy" TEXT,
    "createdBy" TEXT NOT NULL,
    "updatedBy" TEXT NOT NULL,
    "activatedAt" TIMESTAMP(3),
    "pausedAt" TIMESTAMP(3),
    "archivedAt" TIMESTAMP(3),
    "dateCursor" TEXT,
    "dateComplete" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AutomationWorkflow_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AutomationWorkflowVersion" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "workflowId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "snapshot" JSONB NOT NULL,
    "validation" JSONB NOT NULL,
    "publishedBy" TEXT NOT NULL,
    "publishedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AutomationWorkflowVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AutomationEvent" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "contactId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processedAt" TIMESTAMP(3),

    CONSTRAINT "AutomationEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AutomationEnrollment" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "workflowId" TEXT NOT NULL,
    "versionId" TEXT NOT NULL,
    "contactId" TEXT,
    "contactWorkspaceId" TEXT,
    "eventId" TEXT NOT NULL,
    "entryKey" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "currentNode" TEXT NOT NULL,
    "nextAt" TIMESTAMP(3),
    "enrolledAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),
    "reason" TEXT,

    CONSTRAINT "AutomationEnrollment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AutomationExecution" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "enrollmentId" TEXT NOT NULL,
    "nodeId" TEXT NOT NULL,
    "nodeType" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "attempt" INTEGER NOT NULL DEFAULT 0,
    "dueAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "leaseToken" TEXT,
    "leaseUntil" TIMESTAMP(3),
    "startedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "branch" TEXT,
    "errorCode" TEXT,

    CONSTRAINT "AutomationExecution_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AutomationActionLog" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "enrollmentId" TEXT NOT NULL,
    "executionId" TEXT,
    "code" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AutomationActionLog_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AutomationWorkflow_workspaceId_status_updatedAt_id_idx" ON "AutomationWorkflow"("workspaceId", "status", "updatedAt", "id");

-- CreateIndex
CREATE UNIQUE INDEX "AutomationWorkflow_id_workspaceId_key" ON "AutomationWorkflow"("id", "workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "AutomationWorkflowVersion_workflowId_version_key" ON "AutomationWorkflowVersion"("workflowId", "version");

-- CreateIndex
CREATE UNIQUE INDEX "AutomationWorkflowVersion_id_workspaceId_key" ON "AutomationWorkflowVersion"("id", "workspaceId");

-- CreateIndex
CREATE INDEX "AutomationEvent_processedAt_occurredAt_id_idx" ON "AutomationEvent"("processedAt", "occurredAt", "id");

-- CreateIndex
CREATE INDEX "AutomationEvent_workspaceId_contactId_occurredAt_idx" ON "AutomationEvent"("workspaceId", "contactId", "occurredAt");

-- CreateIndex
CREATE UNIQUE INDEX "AutomationEvent_workspaceId_idempotencyKey_key" ON "AutomationEvent"("workspaceId", "idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "AutomationEvent_id_workspaceId_key" ON "AutomationEvent"("id", "workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "AutomationEnrollment_entryKey_key" ON "AutomationEnrollment"("entryKey");

-- CreateIndex
CREATE INDEX "AutomationEnrollment_workspaceId_workflowId_status_enrolled_idx" ON "AutomationEnrollment"("workspaceId", "workflowId", "status", "enrolledAt", "id");

-- CreateIndex
CREATE INDEX "AutomationEnrollment_workflowId_contactId_enrolledAt_idx" ON "AutomationEnrollment"("workflowId", "contactId", "enrolledAt");

-- CreateIndex
CREATE UNIQUE INDEX "AutomationEnrollment_id_workspaceId_key" ON "AutomationEnrollment"("id", "workspaceId");

-- CreateIndex
CREATE INDEX "AutomationExecution_status_dueAt_leaseUntil_idx" ON "AutomationExecution"("status", "dueAt", "leaseUntil");

-- CreateIndex
CREATE INDEX "AutomationExecution_workspaceId_enrollmentId_startedAt_idx" ON "AutomationExecution"("workspaceId", "enrollmentId", "startedAt");

-- CreateIndex
CREATE UNIQUE INDEX "AutomationExecution_enrollmentId_nodeId_key" ON "AutomationExecution"("enrollmentId", "nodeId");

-- CreateIndex
CREATE UNIQUE INDEX "AutomationExecution_id_workspaceId_key" ON "AutomationExecution"("id", "workspaceId");

-- CreateIndex
CREATE INDEX "AutomationActionLog_workspaceId_enrollmentId_occurredAt_id_idx" ON "AutomationActionLog"("workspaceId", "enrollmentId", "occurredAt", "id");

-- CreateIndex
CREATE UNIQUE INDEX "CampaignSendJob_automationExecutionId_key" ON "CampaignSendJob"("automationExecutionId");

-- CreateIndex
CREATE UNIQUE INDEX "CampaignSendJob_automationExecutionId_workspaceId_key" ON "CampaignSendJob"("automationExecutionId", "workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "CampaignSendJob_revision_scope_key" ON "CampaignSendJob"("campaignId", "revisionId", "mode", "dispatchScope");

-- AddForeignKey
ALTER TABLE "CampaignSendJob" ADD CONSTRAINT "CampaignSendJob_automationExecutionId_workspaceId_fkey" FOREIGN KEY ("automationExecutionId", "workspaceId") REFERENCES "AutomationExecution"("id", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AutomationWorkflow" ADD CONSTRAINT "AutomationWorkflow_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AutomationWorkflowVersion" ADD CONSTRAINT "AutomationWorkflowVersion_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AutomationWorkflowVersion" ADD CONSTRAINT "AutomationWorkflowVersion_workflowId_workspaceId_fkey" FOREIGN KEY ("workflowId", "workspaceId") REFERENCES "AutomationWorkflow"("id", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AutomationEvent" ADD CONSTRAINT "AutomationEvent_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AutomationEnrollment" ADD CONSTRAINT "AutomationEnrollment_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AutomationEnrollment" ADD CONSTRAINT "AutomationEnrollment_workflowId_workspaceId_fkey" FOREIGN KEY ("workflowId", "workspaceId") REFERENCES "AutomationWorkflow"("id", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AutomationEnrollment" ADD CONSTRAINT "AutomationEnrollment_versionId_workspaceId_fkey" FOREIGN KEY ("versionId", "workspaceId") REFERENCES "AutomationWorkflowVersion"("id", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AutomationEnrollment" ADD CONSTRAINT "AutomationEnrollment_contactId_contactWorkspaceId_fkey" FOREIGN KEY ("contactId", "contactWorkspaceId") REFERENCES "Contact"("id", "workspaceId") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AutomationEnrollment" ADD CONSTRAINT "AutomationEnrollment_eventId_workspaceId_fkey" FOREIGN KEY ("eventId", "workspaceId") REFERENCES "AutomationEvent"("id", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AutomationExecution" ADD CONSTRAINT "AutomationExecution_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AutomationExecution" ADD CONSTRAINT "AutomationExecution_enrollmentId_workspaceId_fkey" FOREIGN KEY ("enrollmentId", "workspaceId") REFERENCES "AutomationEnrollment"("id", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AutomationActionLog" ADD CONSTRAINT "AutomationActionLog_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AutomationActionLog" ADD CONSTRAINT "AutomationActionLog_enrollmentId_workspaceId_fkey" FOREIGN KEY ("enrollmentId", "workspaceId") REFERENCES "AutomationEnrollment"("id", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AutomationActionLog" ADD CONSTRAINT "AutomationActionLog_executionId_workspaceId_fkey" FOREIGN KEY ("executionId", "workspaceId") REFERENCES "AutomationExecution"("id", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Appended to migration.sql before deployment. Capture events in the same
-- transaction as their source change, including imports and provider callbacks.
CREATE FUNCTION campaignos_automation_contact_event() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE fields jsonb := '[]'::jsonb; key text;
BEGIN
 IF current_setting('campaignos.automation_action',true)='true' THEN RETURN NEW; END IF;
 IF NOT EXISTS(SELECT 1 FROM "AutomationWorkflow" WHERE "workspaceId"=NEW."workspaceId" AND status='ACTIVE') THEN RETURN NEW; END IF;
 IF TG_OP='INSERT' THEN
  INSERT INTO "AutomationEvent"(id,"workspaceId","contactId",type,source,"idempotencyKey",metadata) VALUES(gen_random_uuid()::text,NEW."workspaceId",NEW.id,'CONTACT_CREATED','CONTACT_DATABASE',gen_random_uuid()::text,'{}');
 ELSE
  FOREACH key IN ARRAY ARRAY['firstName','lastName','company','country','source','status','verificationStatus'] LOOP
   IF to_jsonb(OLD)->key IS DISTINCT FROM to_jsonb(NEW)->key THEN fields := fields || to_jsonb(key); END IF;
  END LOOP;
  FOR key IN SELECT jsonb_object_keys(COALESCE(OLD."customFields",'{}'::jsonb) || COALESCE(NEW."customFields",'{}'::jsonb)) LOOP
   IF OLD."customFields"->key IS DISTINCT FROM NEW."customFields"->key THEN fields := fields || to_jsonb('custom.'||key); END IF;
  END LOOP;
  IF jsonb_array_length(fields)>0 THEN
   INSERT INTO "AutomationEvent"(id,"workspaceId","contactId",type,source,"idempotencyKey",metadata) VALUES(gen_random_uuid()::text,NEW."workspaceId",NEW.id,'FIELD_CHANGED','CONTACT_DATABASE',gen_random_uuid()::text,jsonb_build_object('fields',fields));
  END IF;
 END IF;
 IF NEW.status='SUBSCRIBED' AND NEW."consentAt" IS NOT NULL AND NEW."consentAt"<=NOW() AND LENGTH(TRIM(COALESCE(NEW."consentSource",'')))>0 THEN
  IF TG_OP='INSERT' OR OLD.status IS DISTINCT FROM NEW.status THEN
   INSERT INTO "AutomationEvent"(id,"workspaceId","contactId",type,source,"idempotencyKey",metadata) VALUES(gen_random_uuid()::text,NEW."workspaceId",NEW.id,'CONTACT_SUBSCRIBED','CONTACT_DATABASE',gen_random_uuid()::text,'{}');
  END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER automation_contact_event AFTER INSERT OR UPDATE ON "Contact" FOR EACH ROW EXECUTE FUNCTION campaignos_automation_contact_event();

CREATE FUNCTION campaignos_automation_tag_event() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF current_setting('campaignos.automation_action',true)='true' THEN RETURN NEW; END IF;
 IF EXISTS(SELECT 1 FROM "AutomationWorkflow" WHERE "workspaceId"=NEW."workspaceId" AND status='ACTIVE') THEN
  INSERT INTO "AutomationEvent"(id,"workspaceId","contactId",type,source,"idempotencyKey",metadata) VALUES(gen_random_uuid()::text,NEW."workspaceId",NEW."contactId",'TAG_ADDED','CONTACT_DATABASE',gen_random_uuid()::text,jsonb_build_object('tagId',NEW."tagId"));
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER automation_tag_event AFTER INSERT ON "ContactTag" FOR EACH ROW EXECUTE FUNCTION campaignos_automation_tag_event();

CREATE FUNCTION campaignos_automation_engagement_event() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE contact text;
BEGIN
 IF NEW."eventType" NOT IN ('OPENED','CLICKED') OR NEW.details->>'source' IS DISTINCT FROM 'OPT_IN_TRACKING' OR NEW.details->>'confidence' IS DISTINCT FROM 'OBSERVED_REQUEST' THEN RETURN NEW; END IF;
 IF NOT EXISTS(SELECT 1 FROM "AutomationWorkflow" WHERE "workspaceId"=NEW."workspaceId" AND status='ACTIVE') THEN RETURN NEW; END IF;
 SELECT "contactId" INTO contact FROM "CampaignRecipient" WHERE id=NEW."recipientId" AND "workspaceId"=NEW."workspaceId";
 IF contact IS NOT NULL THEN
  INSERT INTO "AutomationEvent"(id,"workspaceId","contactId",type,source,"idempotencyKey",metadata,"occurredAt") VALUES(gen_random_uuid()::text,NEW."workspaceId",contact,'ENGAGEMENT_'||NEW."eventType",'AUTHORIZED_OBSERVED_TRACKING','engagement:'||NEW.id,jsonb_build_object('sourceEventId',NEW.id,'campaignId',NEW."campaignId"),NEW."occurredAt") ON CONFLICT ("workspaceId","idempotencyKey") DO NOTHING;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER automation_engagement_event AFTER INSERT ON "DeliveryEvent" FOR EACH ROW EXECUTE FUNCTION campaignos_automation_engagement_event();

CREATE UNIQUE INDEX "AutomationEnrollment_one_unfinished_contact" ON "AutomationEnrollment"("workflowId","contactId") WHERE status IN ('ACTIVE','WAITING') AND "contactId" IS NOT NULL;
CREATE FUNCTION campaignos_automation_version_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'Published automation versions are immutable'; END $$;
CREATE TRIGGER automation_version_immutable BEFORE UPDATE OR DELETE ON "AutomationWorkflowVersion" FOR EACH ROW EXECUTE FUNCTION campaignos_automation_version_immutable();

COMMIT;
