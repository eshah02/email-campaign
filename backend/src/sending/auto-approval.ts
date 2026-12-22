// Automatic platform approval for sending through EmailGenZ's shared Resend account.
//
// Owner decision 2026-12-22: normal customers never wait for a manual approval. A workspace (Individual or
// Company) is approved automatically once it has an EmailGenZ-managed domain that is verified both by its
// own ownership record and in EmailGenZ's Resend account (managed binding phase ACTIVE), its Owner's account
// email is verified, and it is not suspended. The approval is recorded in platformApprovedAt, with
// platformApprovedBy = AUTOMATIC_APPROVER and an audit event, exactly like a manual approval.
//
// Approval is not permission to send: every dispatch step still checks the domain, sender, connection,
// consent, suppression, billing, plan and account limits, suspensions and the global kill switch. This
// module never touches the global kill switch and never lifts a suspension.
//
// A platform administrator's revocation (platformApprovalRevokedAt) is final until a platform administrator
// approves the workspace again: automatic approval never overrides it.

export const AUTOMATIC_APPROVER = 'AUTOMATIC';
/** Managed-domain setup phases that the background monitor keeps checking with Resend (never *_IN_FLIGHT or
 *  SUPPORT_REQUIRED, which need support to reconcile, and never ACTIVE, which is done). */
export const MONITORED_SETUP_PHASES = ['OWNERSHIP_REQUIRED', 'DNS_REQUIRED', 'KEY_READY', 'WEBHOOK_READY'];

type Eligibility = { eligible: true; domainId: string; domain: string } | { eligible: false; reason: string };

/** Why a workspace is or is not eligible for automatic approval. Reads only. */
export async function autoApprovalEligibility(db: any, workspaceId: string): Promise<Eligibility> {
  const setting = await db.workspaceSendingSetting.findUnique({ where: { workspaceId } });
  if (setting?.platformApprovedAt) return { eligible: false, reason: 'ALREADY_APPROVED' };
  if (setting?.platformApprovalRevokedAt) return { eligible: false, reason: 'REVOKED_BY_PLATFORM' };
  if (setting?.suspended) return { eligible: false, reason: 'WORKSPACE_SUSPENDED' };
  const owner = await db.membership.findFirst({ where: { workspaceId, role: 'OWNER', status: 'ACTIVE', user: { emailVerifiedAt: { not: null } } }, select: { id: true } });
  if (!owner) return { eligible: false, reason: 'OWNER_EMAIL_NOT_VERIFIED' };
  const bindings = await db.managedSendingDomain.findMany({ where: { workspaceId, phase: 'ACTIVE', providerDomainId: { not: null }, relayId: { not: null } }, select: { sendingDomainId: true, domain: true }, take: 20 });
  for (const b of bindings) {
    const d = await db.sendingDomain.findFirst({ where: { id: b.sendingDomainId, workspaceId, status: 'VERIFIED', disabledAt: null, dnsVerifiedAt: { not: null } }, select: { id: true, domain: true } });
    if (d) return { eligible: true, domainId: d.id, domain: d.domain };
  }
  return { eligible: false, reason: 'NO_VERIFIED_MANAGED_DOMAIN' };
}

/** Approves the workspace if it is eligible. Idempotent and race-safe: the conditional update only
 *  applies while the row is still unapproved, unrevoked and unsuspended. Returns true when it approved. */
export async function autoApproveWorkspace(db: any, workspaceId: string, now = new Date()): Promise<boolean> {
  const check = await autoApprovalEligibility(db, workspaceId);
  if (!check.eligible) return false;
  return db.$transaction(async (tx: any) => {
    await tx.workspaceSendingSetting.upsert({ where: { workspaceId }, create: { workspaceId }, update: {} });
    const changed = await tx.workspaceSendingSetting.updateMany({
      where: { workspaceId, platformApprovedAt: null, platformApprovalRevokedAt: null, suspended: false },
      data: { platformApprovedAt: now, platformApprovedBy: AUTOMATIC_APPROVER },
    });
    if (!changed.count) return false;
    await tx.auditEvent.create({ data: { workspaceId, actorUserId: null, action: 'sending.platform.approved', metadata: { automatic: true, domainId: check.domainId, domain: check.domain, checks: ['OWNER_EMAIL_VERIFIED', 'DOMAIN_OWNERSHIP_VERIFIED', 'DOMAIN_VERIFIED_IN_RESEND', 'WORKSPACE_NOT_SUSPENDED'] } } });
    return true;
  });
}

/** Background pass: approves workspaces that have an active managed domain but no approval yet. */
export async function autoApproveEligibleWorkspaces(db: any, limit = 20): Promise<number> {
  const rows = await db.managedSendingDomain.findMany({ where: { phase: 'ACTIVE' }, select: { workspaceId: true }, distinct: ['workspaceId'], take: 200 });
  let approved = 0;
  for (const { workspaceId } of rows) {
    if (approved >= limit) break;
    try { if (await autoApproveWorkspace(db, workspaceId)) approved++; } catch { /* retried next cycle */ }
  }
  return approved;
}
