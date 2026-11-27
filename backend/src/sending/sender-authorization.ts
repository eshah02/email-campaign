import { clean, fail, object } from './security';

// Sender authorization: which workspace member may dispatch as which sender identity.
//
// Evaluated inside SendingService.problems(), so every dispatch gate (start, schedule
// arming, preparation, each claimed recipient and the final pre-submission gate) and
// every background job applies the same rule. Existing ACTIVE-membership and role checks
// stay as they are; this adds a separate, per-sender permission.
//
// Shadow mode (default): issues are reported through secret-free telemetry and the
// diagnostics endpoint only; sending behaviour is unchanged. SENDER_GRANTS_ENFORCED=true
// turns the same issues into dispatch blockers.

/** Roles that may dispatch campaigns (mirrors SendingService operators). */
export const SENDER_GRANT_ROLES = ['OWNER', 'ADMIN', 'CAMPAIGN_MANAGER'];
export const SENDER_GRANT_KINDS = ['PERSONAL', 'SHARED'] as const;
export type SenderGrantKind = typeof SENDER_GRANT_KINDS[number];
export const SENDER_AUTHORIZATION_CODES = ['SENDER_NOT_AUTHORIZED_FOR_ACTOR', 'GOOGLE_CONNECTION_NOT_OWNED'] as const;
/** Sender verification states that prove mailbox control. */
const CONFIRMED_SENDER_STATES = ['MAILBOX_CONFIRMED', 'GOOGLE_AUTHORIZED'];
/** Only external delivery modes need sender authorization; local capture never leaves EmailGenZ. */
const EXTERNAL_MODES = ['SMTP', 'RESEND', 'GMAIL'];

export const senderGrantsEnforced = (env: NodeJS.ProcessEnv = process.env) => env.SENDER_GRANTS_ENFORCED === 'true';
export const normalizeSenderEmail = (value: string) => value.trim().toLowerCase();

type Tx = any;
// Persisted jobs carry senderId/campaignId; dispatch-start and readiness candidates carry the loaded records.
type JobLike = { id?: string; workspaceId: string; campaignId?: string; campaign?: { id: string }; senderId?: string; relayId: string; actorUserId: string; mode: string; sender: { id?: string; email: string } };
const senderIdOf = (job: JobLike) => job.senderId || job.sender.id || '';

/**
 * Authorization issues for the job's actor and sender, or [] when authorized.
 * - Sender: an active (unrevoked) grant for this actor and this sender, still bound to the
 *   sender's current address; PERSONAL grants also require the actor's account email to
 *   still be that address. For Gmail, the user who connected the account is authorized for
 *   its sender without a separate grant.
 * - Gmail: only the user who connected (authorized) the Google account may send through it.
 *   A sender grant never overrides this: the OAuth consent belongs to that user.
 */
export async function senderAuthorizationIssues(tx: Tx, job: JobLike): Promise<string[]> {
  if (!EXTERNAL_MODES.includes(job.mode)) return [];
  const issues: string[] = [];
  let gmailOwner = false;
  if (job.mode === 'GMAIL') {
    const connection = await tx.googleEmailConnection.findFirst({ where: { workspaceId: job.workspaceId, relayId: job.relayId }, select: { connectedByUserId: true } });
    if (!connection || connection.connectedByUserId !== job.actorUserId) issues.push('GOOGLE_CONNECTION_NOT_OWNED');
    else gmailOwner = true;
  }
  if (!gmailOwner) {
    const grant = await tx.senderGrant.findFirst({
      where: { workspaceId: job.workspaceId, senderAddressId: senderIdOf(job), userId: job.actorUserId, revokedAt: null },
      select: { kind: true, senderEmail: true, membership: { select: { user: { select: { email: true, emailVerifiedAt: true } } } } },
    });
    const address = normalizeSenderEmail(job.sender.email);
    const valid = !!grant && grant.senderEmail === address
      && (grant.kind !== 'PERSONAL' || (!!grant.membership.user.emailVerifiedAt && normalizeSenderEmail(grant.membership.user.email) === address));
    if (!valid) issues.push('SENDER_NOT_AUTHORIZED_FOR_ACTOR');
  }
  return issues;
}

// Secret-free shadow telemetry: identifiers and codes only (no email addresses, recipient
// data, content or credentials). Throttled per job and issue set so the 500 ms worker loop
// cannot flood logs. `write` is replaceable for tests.
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const safeId = (value: unknown) => (typeof value === 'string' && uuid.test(value) ? value : undefined);
export const senderAuthorizationTelemetry = {
  write: (entry: Record<string, unknown>) => { console.warn(JSON.stringify(entry)); },
  seen: new Map<string, number>(),
  intervalMs: 10 * 60 * 1000,
};
export function reportShadowAuthorization(job: JobLike, issues: string[], now = Date.now()) {
  try {
    const key = (job.id || senderIdOf(job) + ':' + job.actorUserId) + ':' + issues.join(',');
    const t = senderAuthorizationTelemetry;
    const last = t.seen.get(key);
    if (last !== undefined && now - last < t.intervalMs) return false;
    if (t.seen.size > 5000) t.seen.clear();
    t.seen.set(key, now);
    t.write({ event: 'SENDER_AUTHORIZATION_SHADOW', outcome: 'WOULD_BLOCK', issues: issues.filter(code => (SENDER_AUTHORIZATION_CODES as readonly string[]).includes(code)), mode: EXTERNAL_MODES.includes(job.mode) ? job.mode : undefined, workspaceId: safeId(job.workspaceId), jobId: safeId(job.id), campaignId: safeId(job.campaignId || job.campaign?.id), senderId: safeId(senderIdOf(job)), context: job.id ? 'JOB' : 'PRE_DISPATCH', actorUserId: safeId(job.actorUserId) });
    return true;
  } catch { return false; /* telemetry must never change dispatch semantics */ }
}

type Audit = (workspaceId: string, actorUserId: string, action: string, metadata: any) => Promise<void>;
const view = { id: true, kind: true, senderAddressId: true, userId: true, grantedByUserId: true, grantedAt: true, revokedAt: true, revokedByUserId: true, revokeReason: true, sender: { select: { id: true, email: true, displayName: true } }, membership: { select: { role: true, status: true, user: { select: { id: true, email: true, displayName: true } } } } } as const;

/** Owner/Admin grant management. Callers must have already enforced Owner/Admin access. */
export class SenderGrants {
  constructor(readonly db: any, readonly audit: Audit) {}

  async list(w: string, query: Record<string, string> = {}) {
    const senderAddressId = query.senderId ? clean(query.senderId, 'sender ID', 100, true) : undefined;
    const items = await this.db.senderGrant.findMany({ where: { workspaceId: w, ...(senderAddressId ? { senderAddressId } : {}), ...(query.includeRevoked === 'true' ? {} : { revokedAt: null }) }, select: view, orderBy: { grantedAt: 'asc' }, take: 500 });
    return { enforced: senderGrantsEnforced(), items };
  }

  async grant(w: string, actor: string, senderId: string, raw: unknown) {
    const b = object(raw, ['userId', 'kind', 'confirmShared']);
    const userId = clean(b.userId, 'member', 100, true);
    const kind = b.kind as SenderGrantKind;
    if (!SENDER_GRANT_KINDS.includes(kind)) fail('Choose PERSONAL for a member\'s own mailbox or SHARED for a shared mailbox.');
    const id = clean(senderId, 'sender ID', 100, true);
    return this.db.$transaction(async (tx: Tx) => {
      // Serialize grant changes for this sender so concurrent requests cannot race.
      await tx.$queryRaw`SELECT id FROM "SenderAddress" WHERE id=${id} AND "workspaceId"=${w} FOR UPDATE`;
      const sender = await tx.senderAddress.findFirst({ where: { id, workspaceId: w, disabledAt: null } });
      if (!sender) fail('Sender identity not found', 404);
      if (!CONFIRMED_SENDER_STATES.includes(sender.verificationStatus) || !sender.verifiedAt) fail('Confirm this sender mailbox before granting access to it.', 409);
      const member = await tx.membership.findUnique({ where: { workspaceId_userId: { workspaceId: w, userId } }, include: { user: { select: { email: true, emailVerifiedAt: true } } } });
      // Same response for "not in this workspace" and "unknown user": no cross-workspace probing.
      if (!member || member.status !== 'ACTIVE') fail('This person is not an active member of this workspace.', 404);
      if (!SENDER_GRANT_ROLES.includes(member.role)) fail('Only Owners, Admins and Campaign Managers can send campaigns. Change this member\'s role before granting sender access.', 409);
      const address = normalizeSenderEmail(sender.email);
      const ownsAddress = !!member.user.emailVerifiedAt && normalizeSenderEmail(member.user.email) === address;
      if (kind === 'PERSONAL' && !ownsAddress) fail('A personal sender can only be granted to the member whose verified account email is this address.', 409);
      if (kind === 'SHARED') {
        if (b.confirmShared !== true) fail('Confirm that this is a shared mailbox and that you authorize this member to send from it.', 400);
        if (normalizeSenderEmail(member.user.email) === address) fail('This is the member\'s own address. Grant it as a personal sender instead.', 409);
        // A workspace member's own mailbox is personal: only that member may be granted it.
        const owner = await tx.membership.findFirst({ where: { workspaceId: w, user: { email: { equals: address, mode: 'insensitive' } } }, select: { id: true } });
        if (owner) fail('This address belongs to a member of this workspace. Only that member can be granted it, as a personal sender.', 409);
      }
      const existing = await tx.senderGrant.findUnique({ where: { senderAddressId_userId: { senderAddressId: id, userId } } });
      if (existing && !existing.revokedAt && existing.senderEmail === address) fail('This member already has access to this sender.', 409);
      const data = { kind, senderEmail: address, grantedByUserId: actor, grantedAt: new Date(), revokedAt: null, revokedByUserId: null, revokeReason: null };
      const grant = existing
        ? await tx.senderGrant.update({ where: { id: existing.id }, data, select: view })
        : await tx.senderGrant.create({ data: { workspaceId: w, senderAddressId: id, userId, ...data }, select: view });
      await this.audit(w, actor, 'sender_grant.granted', { grantId: grant.id, senderId: id, userId, kind });
      return grant;
    });
  }

  async revoke(w: string, actor: string, grantId: string, raw: unknown) {
    const b = object(raw ?? {}, ['reason']);
    const id = clean(grantId, 'grant ID', 100, true);
    const reason = b.reason === undefined ? null : clean(b.reason, 'revocation reason', 300, false) || null;
    return this.db.$transaction(async (tx: Tx) => {
      const changed = await tx.senderGrant.updateMany({ where: { id, workspaceId: w, revokedAt: null }, data: { revokedAt: new Date(), revokedByUserId: actor, revokeReason: reason } });
      if (changed.count !== 1) {
        const known = await tx.senderGrant.findFirst({ where: { id, workspaceId: w }, select: { id: true } });
        fail(known ? 'This sender access was already revoked.' : 'Sender access not found', known ? 409 : 404);
      }
      const grant = await tx.senderGrant.findFirstOrThrow({ where: { id, workspaceId: w }, select: view });
      await this.audit(w, actor, 'sender_grant.revoked', { grantId: id, senderId: grant.senderAddressId, userId: grant.userId });
      return grant;
    });
  }

  /** Jobs that would be blocked if enforcement were on. Identifiers and codes only. */
  async diagnostics(w: string) {
    const jobs = await this.db.campaignSendJob.findMany({
      where: { workspaceId: w, state: { in: ['PREPARING', 'QUEUED', 'RUNNING', 'PAUSED'] } },
      select: { id: true, workspaceId: true, campaignId: true, senderId: true, relayId: true, actorUserId: true, mode: true, state: true, sender: { select: { email: true } } },
      orderBy: { createdAt: 'asc' }, take: 200,
    });
    const items = [];
    for (const job of jobs) {
      const issues = await senderAuthorizationIssues(this.db, job);
      items.push({ jobId: job.id, campaignId: job.campaignId, state: job.state, mode: job.mode, senderId: job.senderId, actorUserId: job.actorUserId, authorized: issues.length === 0, issues });
    }
    return { enforced: senderGrantsEnforced(), checkedJobs: items.length, wouldBlock: items.filter(i => !i.authorized).length, items };
  }
}
