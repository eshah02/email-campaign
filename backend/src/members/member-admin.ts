import { HttpException } from '@nestjs/common';
import { SENDER_GRANT_ROLES } from '../sending/sender-authorization';

// Company member administration (Phase 3B). Reuses Membership and Invitation; no seat limits
// (Phase 4). Callers must already have authenticated the request and enforced its origin.
//
// Rules:
// - Only ACTIVE Owners and Admins administer members. The actor is re-read inside the
//   transaction, under a per-workspace lock, so a concurrently demoted or suspended
//   administrator cannot act and two owners cannot demote each other at the same time.
// - Admins manage only Campaign Managers, Editors and Analysts, and assign only those roles.
//   Only Owners manage Admins and Owners or assign ADMIN/OWNER.
// - Nobody changes their own role or status or removes themselves here (no self-escalation,
//   no accidental lock-out). At least one ACTIVE Owner always remains.
// - Effects on dispatch: SendingService.problems() requires the dispatching member to be ACTIVE
//   with a sending role, so a suspended, removed or demoted member's queued, running and
//   scheduled jobs pause at their next dispatch gate (DISPATCH_AUTHORIZATION_REVOKED) whether or
//   not sender-grant enforcement is on, and only resume through the existing resume rules.

export const MEMBER_ROLES = ['OWNER', 'ADMIN', 'CAMPAIGN_MANAGER', 'EDITOR', 'ANALYST'] as const;
const ADMINS = ['OWNER', 'ADMIN'];
const ADMIN_MANAGEABLE = ['CAMPAIGN_MANAGER', 'EDITOR', 'ANALYST'];
type Tx = any;
const fail = (status: number, message: string): never => { throw new HttpException({ message }, status); };
const id = (value: unknown, label: string) => { if (typeof value !== 'string' || !value || value.length > 100) fail(400, `Invalid ${label}`); return value as string; };

/** Roles the actor may assign, and whose holders the actor may manage. */
export const manageableRoles = (actorRole: string): string[] => actorRole === 'OWNER' ? [...MEMBER_ROLES] : actorRole === 'ADMIN' ? [...ADMIN_MANAGEABLE] : [];

export interface GoogleDisconnector { disconnect(w: string, connectionId: string, actor: string): Promise<{ disconnected: boolean; remoteRevocationConfirmed: boolean }> }

export class MemberAdmin {
  constructor(readonly db: any, readonly google?: GoogleDisconnector) {}

  private audit(tx: Tx, workspaceId: string, actorUserId: string, action: string, metadata: Record<string, unknown>) {
    return tx.auditEvent.create({ data: { workspaceId, actorUserId, action: 'workspace.' + action, metadata } });
  }

  /** Locks the workspace's membership changes and returns the (still) authorized actor and the target. */
  private async locked(tx: Tx, w: string, actorUserId: string, memberId: string) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'workspace-members:' + w}))`;
    const actor = await tx.membership.findUnique({ where: { workspaceId_userId: { workspaceId: w, userId: actorUserId } } });
    if (!actor || actor.status !== 'ACTIVE' || !ADMINS.includes(actor.role)) fail(403, 'Only workspace Owners and Admins can manage members.');
    const target = await tx.membership.findFirst({ where: { id: memberId, workspaceId: w }, include: { user: { select: { email: true } } } });
    if (!target) fail(404, 'Member not found');
    if (target.userId === actorUserId) fail(403, 'You cannot change your own membership. Ask another Owner.');
    if (!manageableRoles(actor.role).includes(target.role)) fail(403, 'Only an Owner can manage Owners and Admins.');
    return { actor, target };
  }

  /** Refuses a change that would leave the workspace without an ACTIVE Owner (defense in depth). */
  private async keepOwner(tx: Tx, w: string, target: any) {
    if (target.role !== 'OWNER' || target.status !== 'ACTIVE') return;
    const others = await tx.membership.count({ where: { workspaceId: w, role: 'OWNER', status: 'ACTIVE', id: { not: target.id } } });
    if (others < 1) fail(409, 'A workspace must keep at least one active Owner.');
  }

  async overview(w: string, actorRole: string, actorUserId: string) {
    const [members, invitations, grants, personal, google] = await Promise.all([
      this.db.membership.findMany({ where: { workspaceId: w }, select: { id: true, userId: true, role: true, status: true, joinedAt: true, user: { select: { email: true, displayName: true } } }, orderBy: { joinedAt: 'asc' } }),
      this.db.invitation.findMany({ where: { workspaceId: w, acceptedAt: null, expiresAt: { gt: new Date() } }, select: { id: true, email: true, role: true, expiresAt: true, createdAt: true }, orderBy: { createdAt: 'desc' }, take: 200 }),
      this.db.senderGrant.groupBy({ by: ['userId'], where: { workspaceId: w, revokedAt: null }, _count: true }),
      this.db.senderAddress.groupBy({ by: ['assignedUserId'], where: { workspaceId: w, mailboxType: 'PERSONAL', assignedUserId: { not: null } }, _count: true }),
      this.db.googleEmailConnection.groupBy({ by: ['connectedByUserId'], where: { workspaceId: w, status: { not: 'DISCONNECTED' } }, _count: true }),
    ]);
    const count = (rows: any[], key: string, userId: string) => rows.find(r => r[key] === userId)?._count ?? 0;
    const roles = manageableRoles(actorRole);
    return {
      actorRole, assignableRoles: roles,
      members: members.map((m: any) => ({ id: m.id, userId: m.userId, email: m.user.email, displayName: m.user.displayName, role: m.role, status: m.status, joinedAt: m.joinedAt, self: m.userId === actorUserId, manageable: m.userId !== actorUserId && roles.includes(m.role), activeSenderGrants: count(grants, 'userId', m.userId), personalSenders: count(personal, 'assignedUserId', m.userId), googleConnections: count(google, 'connectedByUserId', m.userId) })),
      invitations: invitations.map((i: any) => ({ ...i, revocable: roles.includes(i.role) })),
    };
  }

  async changeRole(w: string, actorUserId: string, memberId: string, raw: any) {
    const role = raw?.role;
    if (!(MEMBER_ROLES as readonly string[]).includes(role)) fail(400, 'Choose a valid role.');
    return this.db.$transaction(async (tx: Tx) => {
      const { actor, target } = await this.locked(tx, w, actorUserId, id(memberId, 'member'));
      if (!manageableRoles(actor.role).includes(role)) fail(403, 'Only an Owner can assign the Owner or Admin role.');
      if (target.role === role) fail(409, 'This member already has that role.');
      if (role !== 'OWNER') await this.keepOwner(tx, w, target);
      const changed = await tx.membership.updateMany({ where: { id: target.id, workspaceId: w, role: target.role }, data: { role } });
      if (changed.count !== 1) fail(409, 'This member changed. Refresh and try again.');
      // Leaving the sending roles ends sender access; it is not restored by a later promotion.
      const revokedGrants = SENDER_GRANT_ROLES.includes(role) ? 0 : (await tx.senderGrant.updateMany({ where: { workspaceId: w, userId: target.userId, revokedAt: null }, data: { revokedAt: new Date(), revokedByUserId: actorUserId, revokeReason: 'MEMBER_ROLE_CHANGED' } })).count;
      await this.audit(tx, w, actorUserId, 'member.role_changed', { memberId: target.id, userId: target.userId, from: target.role, to: role, revokedSenderGrants: revokedGrants });
      return { id: target.id, role, status: target.status, revokedSenderGrants: revokedGrants };
    });
  }

  async setStatus(w: string, actorUserId: string, memberId: string, status: 'ACTIVE' | 'SUSPENDED', guard?: (tx: Tx) => Promise<void>) {
    return this.db.$transaction(async (tx: Tx) => {
      const { target } = await this.locked(tx, w, actorUserId, id(memberId, 'member'));
      if (status === 'SUSPENDED' && target.status !== 'ACTIVE') fail(409, 'Only an active member can be suspended.');
      if (status === 'ACTIVE' && target.status !== 'SUSPENDED') fail(409, 'Only a suspended member can be reactivated.');
      // Billing core (PR1): a caller check (company seat limit) runs under the same member lock as invitations.
      if (guard) await guard(tx);
      if (status === 'SUSPENDED') await this.keepOwner(tx, w, target);
      const changed = await tx.membership.updateMany({ where: { id: target.id, workspaceId: w, status: target.status }, data: { status } });
      if (changed.count !== 1) fail(409, 'This member changed. Refresh and try again.');
      // Sender grants are kept but unusable while suspended (dispatch requires an ACTIVE member);
      // paused jobs stay paused on reactivation.
      await this.audit(tx, w, actorUserId, status === 'SUSPENDED' ? 'member.suspended' : 'member.reactivated', { memberId: target.id, userId: target.userId, role: target.role });
      return { id: target.id, role: target.role, status };
    });
  }

  /**
   * Removes a member. Their sender grants end (rows are deleted with the membership), pending
   * personal-mailbox confirmations bound to them are cancelled, personal mailboxes assigned to them
   * lose their owner confirmation but stay assigned (never silently transferred: an administrator
   * must reclassify them explicitly), their pending invitations to this workspace expire, and their
   * Google connections in this workspace are disconnected after the removal commits.
   *
   * `within` (Phase C, O2) runs inside the same transaction after the membership is deleted, so a caller can
   * move the member's work and write its records atomically: if it throws, the member is not removed.
   */
  async remove<T = undefined>(w: string, actorUserId: string, memberId: string, raw: any, within?: (tx: Tx, removed: { id: string; userId: string; role: string; email: string; prepared?: unknown }) => Promise<T>, txOptions?: { maxWait?: number; timeout?: number }, prepare?: (tx: Tx, target: { id: string; userId: string; role: string }) => Promise<unknown>) {
    if (raw?.confirm !== true) fail(400, 'Confirm that this member should be removed from the workspace.');
    const result = await this.db.$transaction(async (tx: Tx) => {
      const { target } = await this.locked(tx, w, actorUserId, id(memberId, 'member'));
      await this.keepOwner(tx, w, target);
      // Company D-C6: read state that the membership row's deletion would cascade away, under the members lock.
      const prepared = prepare ? await prepare(tx, { id: target.id, userId: target.userId, role: target.role }) : undefined;
      const now = new Date();
      const senderGrants = await tx.senderGrant.count({ where: { workspaceId: w, userId: target.userId, revokedAt: null } });
      const cancelledConfirmations = (await tx.senderAddress.updateMany({ where: { workspaceId: w, confirmationUserId: target.userId }, data: { confirmationHash: null, confirmationExpiresAt: null, confirmationUserId: null } })).count;
      const personalSenders = (await tx.senderAddress.updateMany({ where: { workspaceId: w, mailboxType: 'PERSONAL', assignedUserId: target.userId }, data: { ownerConfirmedByUserId: null, ownerConfirmedEmail: null, ownerConfirmedAt: null } })).count;
      const expiredInvitations = (await tx.invitation.updateMany({ where: { workspaceId: w, email: target.user.email, acceptedAt: null, expiresAt: { gt: now } }, data: { expiresAt: now } })).count;
      const connections = await tx.googleEmailConnection.findMany({ where: { workspaceId: w, connectedByUserId: target.userId, status: { not: 'DISCONNECTED' } }, select: { id: true } });
      const deleted = await tx.membership.deleteMany({ where: { id: target.id, workspaceId: w } });
      if (deleted.count !== 1) fail(409, 'This member changed. Refresh and try again.');
      await this.audit(tx, w, actorUserId, 'member.removed', { memberId: target.id, userId: target.userId, role: target.role, endedSenderGrants: senderGrants, cancelledConfirmations, personalSendersAwaitingReassignment: personalSenders, expiredInvitations, googleConnections: connections.length });
      const extra = within ? await within(tx, { id: target.id, userId: target.userId, role: target.role, email: target.user.email, prepared }) : undefined;
      return { id: target.id, userId: target.userId, endedSenderGrants: senderGrants, cancelledConfirmations, personalSendersAwaitingReassignment: personalSenders, expiredInvitations, connectionIds: connections.map((c: any) => c.id), extra };
    }, txOptions);
    // The member can no longer dispatch through any connection: Gmail requires the connecting user as
    // the dispatching member. Disconnecting also clears the stored credentials and revokes them.
    let googleDisconnected = 0; const googleFailures: string[] = [];
    for (const connectionId of result.connectionIds) {
      try { await this.google!.disconnect(w, connectionId, actorUserId); googleDisconnected++; } catch { googleFailures.push(connectionId); }
    }
    const { connectionIds, extra, ...summary } = result;
    return { removed: true as const, ...summary, googleDisconnected, googleDisconnectFailures: googleFailures.length, extra: extra as T };
  }

  async revokeInvitation(w: string, actorUserId: string, invitationId: string) {
    const invitation = id(invitationId, 'invitation');
    return this.db.$transaction(async (tx: Tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'workspace-members:' + w}))`;
      const actor = await tx.membership.findUnique({ where: { workspaceId_userId: { workspaceId: w, userId: actorUserId } } });
      if (!actor || actor.status !== 'ACTIVE' || !ADMINS.includes(actor.role)) fail(403, 'Only workspace Owners and Admins can manage invitations.');
      const current = await tx.invitation.findFirst({ where: { id: invitation, workspaceId: w }, select: { id: true, role: true, acceptedAt: true, expiresAt: true } });
      if (!current) fail(404, 'Invitation not found');
      if (!manageableRoles(actor.role).includes(current.role)) fail(403, 'Only an Owner can revoke an Admin invitation.');
      const now = new Date();
      // Revocation expires the invitation in place: the existing acceptance check refuses it.
      const changed = await tx.invitation.updateMany({ where: { id: invitation, workspaceId: w, acceptedAt: null, expiresAt: { gt: now } }, data: { expiresAt: now } });
      if (changed.count !== 1) fail(409, 'This invitation was already accepted, revoked or expired.');
      await this.audit(tx, w, actorUserId, 'invitation.revoked', { invitationId: invitation, role: current.role });
      return { id: invitation, revoked: true };
    });
  }
}
