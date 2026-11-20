-- Additive workspace-bound provisioning checkpoints. No existing data changes.
CREATE TABLE "ManagedSendingDomain" (
 "domain" TEXT NOT NULL,
 "workspaceId" TEXT NOT NULL,
 "sendingDomainId" TEXT NOT NULL,
 "relayId" TEXT,
 "providerDomainId" TEXT,
 "providerWebhookId" TEXT,
 "encryptedSetup" TEXT,
 "records" JSONB NOT NULL DEFAULT '[]',
 "phase" TEXT NOT NULL DEFAULT 'OWNERSHIP_REQUIRED',
 "lastError" TEXT,
 "leaseToken" TEXT,
 "leaseUntil" TIMESTAMP(3),
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 "updatedAt" TIMESTAMP(3) NOT NULL,
 CONSTRAINT "ManagedSendingDomain_pkey" PRIMARY KEY ("domain")
);
CREATE UNIQUE INDEX "ManagedSendingDomain_sendingDomainId_key" ON "ManagedSendingDomain"("sendingDomainId");
CREATE UNIQUE INDEX "ManagedSendingDomain_relayId_key" ON "ManagedSendingDomain"("relayId");
CREATE UNIQUE INDEX "ManagedSendingDomain_providerDomainId_key" ON "ManagedSendingDomain"("providerDomainId");
CREATE UNIQUE INDEX "ManagedSendingDomain_sendingDomainId_workspaceId_key" ON "ManagedSendingDomain"("sendingDomainId","workspaceId");
CREATE UNIQUE INDEX "ManagedSendingDomain_relayId_workspaceId_key" ON "ManagedSendingDomain"("relayId","workspaceId");
CREATE INDEX "ManagedSendingDomain_workspaceId_phase_idx" ON "ManagedSendingDomain"("workspaceId","phase");
CREATE INDEX "ManagedSendingDomain_phase_createdAt_idx" ON "ManagedSendingDomain"("phase","createdAt");
ALTER TABLE "ManagedSendingDomain" ADD CONSTRAINT "ManagedSendingDomain_sendingDomainId_workspaceId_fkey" FOREIGN KEY ("sendingDomainId","workspaceId") REFERENCES "SendingDomain"("id","workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ManagedSendingDomain" ADD CONSTRAINT "ManagedSendingDomain_relayId_workspaceId_fkey" FOREIGN KEY ("relayId","workspaceId") REFERENCES "SmtpRelayConnection"("id","workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;
