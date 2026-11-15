-- Additive queue optimization and tenant invariants. No records are removed.
CREATE INDEX "CampaignRecipient_dispatch_ready_idx"
ON "CampaignRecipient" ("nextAttemptAt", "id")
WHERE state IN ('QUEUED', 'DEFERRED');

CREATE INDEX "DeliveryAttempt_capture_sample_idx"
ON "DeliveryAttempt" ("recipientId") WHERE "captureMime" IS NOT NULL;

ALTER TABLE "CampaignRecipient" ADD CONSTRAINT "CampaignRecipient_contact_tenant_check"
CHECK ("contactWorkspaceId" IS NULL OR "contactWorkspaceId" = "workspaceId");

ALTER TABLE "DeliveryEvent" ADD CONSTRAINT "DeliveryEvent_contact_tenant_check"
CHECK ("contactWorkspaceId" IS NULL OR "contactWorkspaceId" = "workspaceId");
