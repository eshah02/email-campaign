BEGIN;
ALTER TABLE "Contact" ADD COLUMN "suppressed" BOOLEAN NOT NULL DEFAULT false;
-- AlterTable
ALTER TABLE "CampaignSendJob" ADD COLUMN     "experimentVariantId" TEXT;

-- CreateTable
CREATE TABLE "Experiment" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "version" INTEGER NOT NULL DEFAULT 1,
    "draft" JSONB NOT NULL,
    "approvedSnapshot" JSONB,
    "seed" TEXT NOT NULL,
    "createdBy" TEXT NOT NULL,
    "updatedBy" TEXT NOT NULL,
    "approvedBy" TEXT,
    "approvedAt" TIMESTAMP(3),
    "startedAt" TIMESTAMP(3),
    "evaluateAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT (now() AT TIME ZONE 'UTC'::text),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Experiment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ExperimentVariant" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "experimentId" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "allocation" INTEGER NOT NULL,
    "snapshot" JSONB NOT NULL,
    "scheduledAt" TIMESTAMP(3),

    CONSTRAINT "ExperimentVariant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ExperimentAssignment" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "experimentId" TEXT NOT NULL,
    "variantId" TEXT NOT NULL,
    "contactId" TEXT NOT NULL,
    "recipientId" TEXT NOT NULL,
    "eligibility" JSONB NOT NULL,
    "assignedAt" TIMESTAMP(3) NOT NULL DEFAULT (now() AT TIME ZONE 'UTC'::text),

    CONSTRAINT "ExperimentAssignment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ExperimentDecision" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "experimentId" TEXT NOT NULL,
    "variantLabel" TEXT NOT NULL,
    "method" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "evidence" JSONB NOT NULL,
    "decidedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT (now() AT TIME ZONE 'UTC'::text),

    CONSTRAINT "ExperimentDecision_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Experiment_workspaceId_status_updatedAt_id_idx" ON "Experiment"("workspaceId", "status", "updatedAt", "id");

-- CreateIndex
CREATE UNIQUE INDEX "Experiment_id_workspaceId_key" ON "Experiment"("id", "workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "ExperimentVariant_experimentId_label_key" ON "ExperimentVariant"("experimentId", "label");

-- CreateIndex
CREATE UNIQUE INDEX "ExperimentVariant_id_workspaceId_key" ON "ExperimentVariant"("id", "workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "ExperimentVariant_id_experimentId_workspaceId_key" ON "ExperimentVariant"("id", "experimentId", "workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "ExperimentAssignment_recipientId_key" ON "ExperimentAssignment"("recipientId");

-- CreateIndex
CREATE INDEX "ExperimentAssignment_workspaceId_experimentId_variantId_idx" ON "ExperimentAssignment"("workspaceId", "experimentId", "variantId");

-- CreateIndex
CREATE UNIQUE INDEX "ExperimentAssignment_recipientId_workspaceId_key" ON "ExperimentAssignment"("recipientId", "workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "ExperimentAssignment_experimentId_contactId_key" ON "ExperimentAssignment"("experimentId", "contactId");

-- CreateIndex
CREATE INDEX "ExperimentDecision_workspaceId_experimentId_createdAt_idx" ON "ExperimentDecision"("workspaceId", "experimentId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "CampaignSendJob_experimentVariantId_key" ON "CampaignSendJob"("experimentVariantId");

-- CreateIndex
CREATE UNIQUE INDEX "CampaignSendJob_experimentVariantId_workspaceId_key" ON "CampaignSendJob"("experimentVariantId", "workspaceId");

-- AddForeignKey
ALTER TABLE "CampaignSendJob" ADD CONSTRAINT "CampaignSendJob_experimentVariantId_workspaceId_fkey" FOREIGN KEY ("experimentVariantId", "workspaceId") REFERENCES "ExperimentVariant"("id", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Experiment" ADD CONSTRAINT "Experiment_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Experiment" ADD CONSTRAINT "Experiment_campaignId_workspaceId_fkey" FOREIGN KEY ("campaignId", "workspaceId") REFERENCES "Campaign"("id", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExperimentVariant" ADD CONSTRAINT "ExperimentVariant_experimentId_workspaceId_fkey" FOREIGN KEY ("experimentId", "workspaceId") REFERENCES "Experiment"("id", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExperimentAssignment" ADD CONSTRAINT "ExperimentAssignment_experimentId_workspaceId_fkey" FOREIGN KEY ("experimentId", "workspaceId") REFERENCES "Experiment"("id", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExperimentAssignment" ADD CONSTRAINT "ExperimentAssignment_variantId_experimentId_workspaceId_fkey" FOREIGN KEY ("variantId", "experimentId", "workspaceId") REFERENCES "ExperimentVariant"("id", "experimentId", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExperimentAssignment" ADD CONSTRAINT "ExperimentAssignment_recipientId_workspaceId_fkey" FOREIGN KEY ("recipientId", "workspaceId") REFERENCES "CampaignRecipient"("id", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExperimentDecision" ADD CONSTRAINT "ExperimentDecision_experimentId_workspaceId_fkey" FOREIGN KEY ("experimentId", "workspaceId") REFERENCES "Experiment"("id", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE FUNCTION campaignos_experiment_immutable() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Published experiment evidence is immutable'; END $$;
CREATE TRIGGER experiment_variant_immutable BEFORE UPDATE OR DELETE ON "ExperimentVariant" FOR EACH ROW EXECUTE FUNCTION campaignos_experiment_immutable();
CREATE TRIGGER experiment_assignment_immutable BEFORE UPDATE OR DELETE ON "ExperimentAssignment" FOR EACH ROW EXECUTE FUNCTION campaignos_experiment_immutable();
CREATE TRIGGER experiment_decision_immutable BEFORE UPDATE OR DELETE ON "ExperimentDecision" FOR EACH ROW EXECUTE FUNCTION campaignos_experiment_immutable();
CREATE FUNCTION campaignos_experiment_design_guard() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF OLD."approvedAt" IS NOT NULL AND (NEW.draft IS DISTINCT FROM OLD.draft OR NEW."approvedSnapshot" IS DISTINCT FROM OLD."approvedSnapshot" OR NEW.seed IS DISTINCT FROM OLD.seed OR NEW.type IS DISTINCT FROM OLD.type OR NEW."campaignId" IS DISTINCT FROM OLD."campaignId" OR NEW."workspaceId" IS DISTINCT FROM OLD."workspaceId" OR NEW."evaluateAt" IS DISTINCT FROM OLD."evaluateAt" AND OLD."evaluateAt" IS NOT NULL) THEN RAISE EXCEPTION 'Approved experiment design is immutable'; END IF; RETURN NEW; END $$;
CREATE TRIGGER experiment_design_guard BEFORE UPDATE ON "Experiment" FOR EACH ROW EXECUTE FUNCTION campaignos_experiment_design_guard();
CREATE INDEX "Contact_workspace_updated_idx" ON "Contact"("workspaceId","updatedAt",id);
CREATE INDEX "ConsentEvent_workspace_occurred_idx" ON "ConsentEvent"("workspaceId","occurredAt");
CREATE INDEX "Contact_workspace_suppression_idx" ON "Contact"("workspaceId",suppressed,status);
CREATE FUNCTION campaignos_contact_suppression_state() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW.suppressed := EXISTS(SELECT 1 FROM "Suppression" s WHERE s."workspaceId"=NEW."workspaceId" AND s."normalizedEmail"=NEW."normalizedEmail"); RETURN NEW; END $$;
CREATE TRIGGER contact_suppression_state BEFORE INSERT OR UPDATE OF "normalizedEmail","workspaceId",suppressed ON "Contact" FOR EACH ROW EXECUTE FUNCTION campaignos_contact_suppression_state();
CREATE FUNCTION campaignos_suppression_contact_sync() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF TG_OP='DELETE' THEN UPDATE "Contact" SET suppressed=false WHERE "workspaceId"=OLD."workspaceId" AND "normalizedEmail"=OLD."normalizedEmail"; RETURN OLD; END IF; UPDATE "Contact" SET suppressed=true WHERE "workspaceId"=NEW."workspaceId" AND "normalizedEmail"=NEW."normalizedEmail"; RETURN NEW; END $$;
CREATE TRIGGER suppression_contact_sync AFTER INSERT OR DELETE ON "Suppression" FOR EACH ROW EXECUTE FUNCTION campaignos_suppression_contact_sync();
UPDATE "Contact" c SET suppressed=true WHERE EXISTS(SELECT 1 FROM "Suppression" s WHERE s."workspaceId"=c."workspaceId" AND s."normalizedEmail"=c."normalizedEmail");
COMMIT;
