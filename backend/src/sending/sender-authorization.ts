import { clean, fail, object } from './security';

// Sender authorization: which workspace member may dispatch as which sender identity.
//
// Evaluated inside SendingService.problems(), so every dispatch gate (start, schedule
// arming, preparation, each claimed recipient and the final pre-submission gate) and
// every background job applies the same rule. Existing ACTIVE-membership and role checks
// stay as they are; this adds a separate, per-sender permission.
//
// Enforced (default since Phase 7C, owner decision): evaluated inside the dispatch
// transaction and fails closed; a lookup error fails the dispatch step. Production
// (NODE_ENV=production) always enforces, whatever SENDER_GRANTS_ENFORCED says.
// Shadow mode exists only for non-production test fixtures that exercise other features:
// it needs SENDER_GRANTS_ENFORCED=false explicitly. It is observational: it runs on the root
// client, outside the dispatch transaction and without being awaited by it, so a failed lookup
// can neither abort the PostgreSQL transaction nor delay or fail the dispatch step; failures
// are reported as SHADOW_EVALUATION_FAILED.

/** Roles that may dispatch campaigns (mirrors SendingService operators). */
export const SENDER_GRANT_ROLES = ['OWNER', 'ADMIN', 'CAMPAIGN_MANAGER'];
export const SENDER_GRANT_KINDS = ['PERSONAL', 'SHARED'] as const;
export type SenderGrantKind = typeof SENDER_GRANT_KINDS[number];
export const SENDER_AUTHORIZATION_CODES = ['SENDER_CLASSIFICATION_REQUIRED', 'SENDER_NOT_AUTHORIZED_FOR_ACTOR', 'GOOGLE_CONNECTION_NOT_OWNED', 'RESUME_NOT_AUTHORIZED'] as const;
export const MAILBOX_TYPES = ['PERSONAL', 'SHARED'] as const;
export type MailboxType = typeof MAILBOX_TYPES[number];
/** Classification fields of a sender. A classification only counts for the address it was made for. */
type Classified = { email: string; mailboxType: string | null; assignedUserId: string | null; classifiedEmail: string | null; ownerConfirmedByUserId: string | null; ownerConfirmedEmail: string | null };
const CLASSIFICATION_SELECT = { email: true, mailboxType: true, assignedUserId: true, classifiedEmail: true, ownerConfirmedByUserId: true, ownerConfirmedEmail: true } as const;
/** The sender's effective type, or null when unclassified (legacy) or classified for a different address. */
export function effectiveMailboxType(sender: Classified | null | undefined): MailboxType | null {
  if (!sender || !sender.mailboxType || !(MAILBOX_TYPES as readonly string[]).includes(sender.mailboxType)) return null;
  const address = normalizeSenderEmail(sender.email);
  if (sender.classifiedEmail !== address) return null;
  if (sender.mailboxType === 'PERSONAL' && !sender.assignedUserId) return null;
  return sender.mailboxType as MailboxType;
}
/** A personal mailbox is usable only after its assigned member confirmed this exact address while signed in. */
export const personalOwnerConfirmed = (sender: Classified, userId: string) => effectiveMailboxType(sender) === 'PERSONAL' && sender.assignedUserId === userId && sender.ownerConfirmedByUserId === userId && sender.ownerConfirmedEmail === normalizeSenderEmail(sender.email);
/** A shared mailbox is usable only after whoever controls it confirmed it, after it was classified as
 *  shared, through the confirmation that explains shared sending. An administrator therefore cannot
 *  silently turn someone's mailbox into a shared one: the mailbox holder has to agree. */
export const sharedMailboxConfirmed = (sender: Classified) => effectiveMailboxType(sender) === 'SHARED' && sender.ownerConfirmedByUserId === null && sender.ownerConfirmedEmail === normalizeSenderEmail(sender.email);
/** Sender verification states that prove mailbox control. */
const CONFIRMED_SENDER_STATES = ['MAILBOX_CONFIRMED', 'GOOGLE_AUTHORIZED'];
/** The only exempt mode: local capture never leaves EmailGenZ. Every other mode, including any
 *  future provider, requires sender authorization (deny by default). */
const NON_SENDING_MODES = ['CAPTURE'];
const safeMode = (value: unknown) => (typeof value === 'string' && /^[A-Z][A-Z0-9_]{0,23}$/.test(value) ? value : undefined);

export const senderGrantsEnforced = (env: NodeJS.ProcessEnv = process.env) => env.NODE_ENV === 'production' || env.SENDER_GRANTS_ENFORCED !== 'false';
export const normalizeSenderEmail = (value: string) => value.trim().toLowerCase();

type Tx = any;
// Persisted jobs carry senderId/campaignId; dispatch-start and readiness candidates carry the loaded records.
type JobLike = { id?: string; workspaceId: string; campaignId?: string; campaign?: { id: string }; senderId?: string; relayId: string; actorUserId: string; mode: string; sender: { id?: string; email: string } };
const senderIdOf = (job: JobLike) => job.senderId || job.sender.id || '';

/**
 * Authorization issues for the job's actor and sender, or [] when authorized.
 * - Gmail: only the user who connected (authorized) the Google account may send through it; a
 *   sender grant never overrides this (the OAuth consent belongs to that user). The connecting
 *   user is authorized for its sender without classification or a grant.
 * - Every other sender must be explicitly classified for its current address. Unclassified
 *   (legacy) senders are never authorized: SENDER_CLASSIFICATION_REQUIRED.
 * - The actor needs an active grant of the same kind as the classification, bound to the current
 *   address. PERSONAL also requires the actor to be the assigned member who confirmed the mailbox;
 *   SHARED requires the mailbox to have been confirmed as shared after it was classified.
 * The sender's classification is read fresh from the database, never from a cached job snapshot.
 */
export async function senderAuthorizationIssues(tx: Tx, job: JobLike): Promise<string[]> {
  if (NON_SENDING_MODES.includes(job.mode)) return [];
  if (job.mode === 'GMAIL') {
    // Gmail authorization is the OAuth consent of the connecting user and nothing else.
    const connection = await tx.googleEmailConnection.findFirst({ where: { workspaceId: job.workspaceId, relayId: job.relayId }, select: { connectedByUserId: true } });
    return connection && connection.connectedByUserId === job.actorUserId ? [] : ['GOOGLE_CONNECTION_NOT_OWNED'];
  }
  const address = normalizeSenderEmail(job.sender.email);
  const sender: Classified | null = await tx.senderAddress.findFirst({ where: { id: senderIdOf(job), workspaceId: job.workspaceId }, select: CLASSIFICATION_SELECT });
  const type = sender && normalizeSenderEmail(sender.email) === address ? effectiveMailboxType(sender) : null;
  if (!type) return ['SENDER_CLASSIFICATION_REQUIRED', 'SENDER_NOT_AUTHORIZED_FOR_ACTOR'];
  const grant = await tx.senderGrant.findFirst({ where: { workspaceId: job.workspaceId, senderAddressId: senderIdOf(job), userId: job.actorUserId, revokedAt: null }, select: { kind: true, senderEmail: true } });
  const valid = !!grant && grant.senderEmail === address && grant.kind === type && (type === 'PERSONAL' ? personalOwnerConfirmed(sender!, job.actorUserId) : sharedMailboxConfirmed(sender!));
  return valid ? [] : ['SENDER_NOT_AUTHORIZED_FOR_ACTOR'];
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
    t.write({ event: 'SENDER_AUTHORIZATION_SHADOW', outcome: 'WOULD_BLOCK', issues: issues.filter(code => (SENDER_AUTHORIZATION_CODES as readonly string[]).includes(code)), mode: safeMode(job.mode), workspaceId: safeId(job.workspaceId), jobId: safeId(job.id), campaignId: safeId(job.campaignId || job.campaign?.id), senderId: safeId(senderIdOf(job)), context: job.id ? 'JOB' : 'PRE_DISPATCH', actorUserId: safeId(job.actorUserId) });
    return true;
  } catch { return false; /* telemetry must never change dispatch semantics */ }
}

const errorClass = (error: unknown) => { const code = (error as any)?.code; return typeof code === 'string' && /^P\d{4}$/.test(code) ? code : 'UNCLASSIFIED'; };
function report(entry: Record<string, unknown>, key: string, now: number) {
  try {
    const t = senderAuthorizationTelemetry;
    const last = t.seen.get(key);
    if (last !== undefined && now - last < t.intervalMs) return false;
    if (t.seen.size > 5000) t.seen.clear();
    t.seen.set(key, now);
    t.write(entry);
    return true;
  } catch { return false; }
}
const ids = (job: JobLike) => ({ workspaceId: safeId(job.workspaceId), jobId: safeId(job.id), campaignId: safeId(job.campaignId || job.campaign?.id), senderId: safeId(senderIdOf(job)), actorUserId: safeId(job.actorUserId) });

/** A failed shadow lookup: error class only (Prisma code or UNCLASSIFIED), never the message. */
export function reportShadowFailure(job: JobLike, error: unknown, now = Date.now()) {
  return report({ event: 'SENDER_AUTHORIZATION_SHADOW', outcome: 'SHADOW_EVALUATION_FAILED', errorClass: errorClass(error), mode: safeMode(job.mode), context: job.id ? 'JOB' : 'PRE_DISPATCH', ...ids(job) }, 'failed:' + (job.id || senderIdOf(job) + ':' + job.actorUserId), now);
}

/** Shadow-mode resume by someone other than the original dispatcher or an Owner/Admin. */
export function reportShadowResume(job: JobLike, resumingUserId: string, now = Date.now()) {
  return report({ event: 'SENDER_AUTHORIZATION_SHADOW', outcome: 'WOULD_BLOCK', issues: ['RESUME_NOT_AUTHORIZED'], mode: safeMode(job.mode), context: 'RESUME', ...ids(job), resumingUserId: safeId(resumingUserId) }, 'resume:' + (job.id || '') + ':' + resumingUserId, now);
}

// Observational evaluation, decoupled from the caller. At most one evaluation per job (or
// pre-dispatch sender+actor) per interval, so the worker loop adds negligible load.
export const shadowEvaluation = { intervalMs: 60 * 1000, evaluatedAt: new Map<string, number>(), pending: new Set<Promise<void>>() };
export function evaluateShadowAuthorization(db: Tx, job: JobLike, now = Date.now()): Promise<void> | undefined {
  try {
    const key = job.id || senderIdOf(job) + ':' + job.actorUserId;
    const last = shadowEvaluation.evaluatedAt.get(key);
    if (last !== undefined && now - last < shadowEvaluation.intervalMs) return undefined;
    if (shadowEvaluation.evaluatedAt.size > 5000) shadowEvaluation.evaluatedAt.clear();
    shadowEvaluation.evaluatedAt.set(key, now);
    const snapshot: JobLike = { id: job.id, workspaceId: job.workspaceId, campaignId: job.campaignId || job.campaign?.id, senderId: senderIdOf(job), relayId: job.relayId, actorUserId: job.actorUserId, mode: job.mode, sender: { id: senderIdOf(job), email: job.sender?.email || '' } };
    const run = (async () => {
      try { const issues = await senderAuthorizationIssues(db, snapshot); if (issues.length) reportShadowAuthorization(snapshot, issues); }
      catch (error) { reportShadowFailure(snapshot, error); }
    })();
    shadowEvaluation.pending.add(run);
    void run.finally(() => shadowEvaluation.pending.delete(run));
    return run;
  } catch { return undefined; /* shadow evaluation must never change dispatch semantics */ }
}
/** Waits for in-flight shadow evaluations (shutdown and tests). Never throws. */
export async function settleShadowEvaluations() { await Promise.allSettled([...shadowEvaluation.pending]); }
const view = { id: true, kind: true, senderAddressId: true, userId: true, grantedByUserId: true, grantedAt: true, revokedAt: true, revokedByUserId: true, revokeReason: true, sender: { select: { id: true, email: true, displayName: true } }, membership: { select: { role: true, status: true, user: { select: { id: true, email: true, displayName: true } } } } } as const;

/** Owner/Admin grant management. Callers must have already enforced Owner/Admin access. */
export class SenderGrants {
  constructor(readonly db: any) {}
  /** Same transaction as the grant change: a rolled-back grant never leaves an audit claim. */
  private audit(tx: Tx, workspaceId: string, actorUserId: string, action: string, metadata: Record<string, unknown>) {
    return tx.auditEvent.create({ data: { workspaceId, actorUserId, action: 'sending.' + action, metadata } });
  }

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
      // Serialize grant and classification changes for this sender so concurrent requests cannot race.
      await tx.$queryRaw`SELECT id FROM "SenderAddress" WHERE id=${id} AND "workspaceId"=${w} FOR UPDATE`;
      const sender = await tx.senderAddress.findFirst({ where: { id, workspaceId: w, disabledAt: null }, include: { relay: { select: { mode: true } } } });
      if (!sender) fail('Sender identity not found', 404);
      if (sender.relay?.mode === 'GMAIL') fail('Only the member who connected this Google account can send through it. Google-connected senders are not granted.', 409);
      const type = effectiveMailboxType(sender);
      if (!type) fail('Classify this sender as a personal or shared mailbox before granting access to it.', 409);
      if (kind !== type) fail(`This sender is classified as a ${type.toLowerCase()} mailbox. Grant it as ${type}.`, 409);
      if (!CONFIRMED_SENDER_STATES.includes(sender.verificationStatus) || !sender.verifiedAt) fail('Confirm this sender mailbox before granting access to it.', 409);
      const member = await tx.membership.findUnique({ where: { workspaceId_userId: { workspaceId: w, userId } } });
      // Same response for "not in this workspace" and "unknown user": no cross-workspace probing.
      if (!member || member.status !== 'ACTIVE') fail('This person is not an active member of this workspace.', 404);
      // Company Campaign Sending: company employees are workspace EDITORs whose sending is governed by the company
      // module (CompanyMemberSettings), so they may hold sender grants in COMPANY workspaces only.
      if (!SENDER_GRANT_ROLES.includes(member.role) && !(member.role === 'EDITOR' && (await tx.workspace.findUnique({ where: { id: w }, select: { kind: true } }))?.kind === 'COMPANY')) fail('Only Owners, Admins and Campaign Managers can send campaigns. Change this member\'s role before granting sender access.', 409);
      const address = normalizeSenderEmail(sender.email);
      if (type === 'PERSONAL') {
        if (sender.assignedUserId !== userId) fail('A personal mailbox can only be granted to the member it is assigned to.', 409);
        if (!personalOwnerConfirmed(sender, userId)) fail('The assigned member must confirm this mailbox while signed in before it can be granted.', 409);
      } else {
        if (b.confirmShared !== true) fail('Confirm that this is a shared mailbox and that you authorize this member to send from it.', 400);
        if (!sharedMailboxConfirmed(sender)) fail('Send a new mailbox confirmation for this shared mailbox and have it confirmed before granting access to it.', 409);
        // Defense in depth: a workspace member's own account address is personal by nature.
        const owner = await tx.membership.findFirst({ where: { workspaceId: w, user: { email: { equals: address, mode: 'insensitive' } } }, select: { id: true } });
        if (owner) fail('This address belongs to a member of this workspace. Classify it as that member\'s personal mailbox instead.', 409);
      }
      const existing = await tx.senderGrant.findUnique({ where: { senderAddressId_userId: { senderAddressId: id, userId } } });
      if (existing && !existing.revokedAt && existing.senderEmail === address && existing.kind === kind) fail('This member already has access to this sender.', 409);
      const data = { kind, senderEmail: address, grantedByUserId: actor, grantedAt: new Date(), revokedAt: null, revokedByUserId: null, revokeReason: null };
      const grant = existing
        ? await tx.senderGrant.update({ where: { id: existing.id }, data, select: view })
        : await tx.senderGrant.create({ data: { workspaceId: w, senderAddressId: id, userId, ...data }, select: view });
      await this.audit(tx, w, actor, 'sender_grant.granted', { grantId: grant.id, senderId: id, userId, kind });
      return grant;
    });
  }

  /**
   * Owner/Admin classification. PERSONAL: assigned to one ACTIVE member, who must then confirm the
   * mailbox while signed in. SHARED: explicit confirmation plus written evidence of company
   * authorization; never a workspace member's account address, and usable only once the mailbox is
   * confirmed again as shared. Changing the type or assignee revokes every active grant
   * (SENDER_RECLASSIFIED), clears the owner/shared confirmation and cancels any pending confirmation
   * link. Existing mailbox verification is kept and the sender version is not bumped, so sending is
   * not interrupted while enforcement is off.
   */
  async classify(w: string, actor: string, senderId: string, raw: unknown) {
    const b = object(raw, ['mailboxType', 'assignedUserId', 'note', 'confirmShared']);
    const type = b.mailboxType as MailboxType;
    if (!(MAILBOX_TYPES as readonly string[]).includes(type)) fail('Choose PERSONAL for one member\'s own mailbox or SHARED for a company-controlled mailbox.');
    const id = clean(senderId, 'sender ID', 100, true);
    return this.db.$transaction(async (tx: Tx) => {
      await tx.$queryRaw`SELECT id FROM "SenderAddress" WHERE id=${id} AND "workspaceId"=${w} FOR UPDATE`;
      const sender = await tx.senderAddress.findFirst({ where: { id, workspaceId: w, disabledAt: null }, include: { relay: { select: { mode: true } } } });
      if (!sender) fail('Sender identity not found', 404);
      if (sender.relay?.mode === 'GMAIL') fail('Google-connected senders are authorized by the member who connected them and are not classified.', 409);
      const address = normalizeSenderEmail(sender.email);
      let assignedUserId: string | null = null, note: string | null = null;
      if (type === 'PERSONAL') {
        assignedUserId = clean(b.assignedUserId, 'assigned member', 100, true);
        const member = await tx.membership.findUnique({ where: { workspaceId_userId: { workspaceId: w, userId: assignedUserId } } });
        if (!member || member.status !== 'ACTIVE') fail('This person is not an active member of this workspace.', 404);
        if (b.confirmShared !== undefined) fail('A personal mailbox cannot be confirmed as shared.');
        // A member's own account address can only ever be that member's personal mailbox.
        const owner = await tx.membership.findFirst({ where: { workspaceId: w, user: { email: { equals: address, mode: 'insensitive' } } }, select: { userId: true } });
        if (owner && owner.userId !== assignedUserId) fail('This address is another workspace member\'s account email. It can only be assigned to that member.', 409);
        note = b.note === undefined ? null : clean(b.note, 'note', 500, false) || null;
      } else {
        if (b.assignedUserId !== undefined) fail('A shared mailbox is not assigned to one member.');
        if (b.confirmShared !== true) fail('Confirm that this is a company-controlled mailbox that members you authorize may send from.', 400);
        note = clean(b.note, 'company authorization evidence', 500, true);
        if (note.trim().length < 10) fail('Describe the company authorization for this shared mailbox (at least 10 characters).');
        const owner = await tx.membership.findFirst({ where: { workspaceId: w, user: { email: { equals: address, mode: 'insensitive' } } }, select: { id: true } });
        if (owner) fail('This address is a workspace member\'s account email. Classify it as that member\'s personal mailbox instead.', 409);
      }
      const previous = effectiveMailboxType(sender);
      const changed = previous !== type || sender.assignedUserId !== assignedUserId;
      const revoked = changed ? (await tx.senderGrant.updateMany({ where: { workspaceId: w, senderAddressId: id, revokedAt: null }, data: { revokedAt: new Date(), revokedByUserId: actor, revokeReason: 'SENDER_RECLASSIFIED' } })).count : 0;
      const updated = await tx.senderAddress.update({
        where: { id },
        data: { mailboxType: type, assignedUserId, classifiedEmail: address, classifiedByUserId: actor, classifiedAt: new Date(), classificationNote: note,
          ...(changed ? { ownerConfirmedByUserId: null, ownerConfirmedEmail: null, ownerConfirmedAt: null, ...(sender.confirmationHash ? { confirmationHash: null, confirmationExpiresAt: null, confirmationUserId: null } : {}) } : {}) },
        select: { id: true, email: true, mailboxType: true, assignedUserId: true, classifiedEmail: true, classifiedByUserId: true, classifiedAt: true, classificationNote: true, ownerConfirmedByUserId: true, ownerConfirmedAt: true, verificationStatus: true },
      });
      await this.audit(tx, w, actor, 'sender.classified', { senderId: id, from: previous, to: type, assignedUserId, changed, revokedGrants: revoked, evidenceProvided: !!note });
      return { ...updated, changed, revokedGrants: revoked };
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
      await this.audit(tx, w, actor, 'sender_grant.revoked', { grantId: id, senderId: grant.senderAddressId, userId: grant.userId });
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
