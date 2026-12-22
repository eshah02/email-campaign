// Phase 7C test fixtures.
// platformApproved: the workspace has been approved by a platform administrator to send through
// the shared provider account (K-S3). Suites that model an approved, sending workspace use this;
// sending-controls-postgres tests the approval flow itself through the platform API.
exports.platformApproved=(db,workspaceId)=>db.workspaceSendingSetting.upsert({where:{workspaceId},create:{workspaceId,platformApprovedAt:new Date(),platformApprovedBy:'qa-platform-admin'},update:{platformApprovedAt:new Date(),platformApprovedBy:'qa-platform-admin',platformApprovalRevokedAt:null}});
// Suites that test other features dispatch from unclassified fixture senders. Sender grants are
// enforced by default since Phase 7C (and always in production); these suites opt into the
// explicit non-production shadow mode. sender-authorization-postgres and sending-controls-postgres
// cover enforcement.
exports.grantsShadowForFixture=()=>{if(process.env.NODE_ENV==='production')throw Error('Shadow sender grants are not available in production');process.env.SENDER_GRANTS_ENFORCED='false';};
