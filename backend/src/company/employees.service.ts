import { HttpException, Injectable } from '@nestjs/common';
import { randomBytes, createHash } from 'node:crypto';
import { Database } from '../database';
import { AuthService } from '../auth/auth.service';
import { TransactionalEmail } from '../auth/transactional-email';
import { GoogleService } from '../google/google.service';
import { MemberAdmin } from '../members/member-admin';
import { SenderGrants, effectiveMailboxType } from '../sending/sender-authorization';
import { addressStatus } from './addresses.service';
import { ADMIN_MANAGED_ROLES, SETTINGS_ROLES, companyRole, requireAdmin, requireCompanyFeature, type CompanyContext, type CompanyRole } from './company-access';
import { CompanyService } from './company.service';
import { companyCopy } from './copy';
import { seatLimit } from './entitlement';
import { CAMPAIGN_USE_ROLES } from '../sending/company-rules';
import { PERSON_CONTACT_CAP, eligibleSuccessor, lockMemberContacts, moveCampaigns, reassignMember, releaseLockedContacts, resolveLockDuplicates } from './contact-lists';
import { bad, body, flag, uuid, version, whole } from './validate';

const FLAG_KEYS = ['canSend', 'requiresApproval', 'canSchedule', 'canImportRecipients'] as const;
const tokenHash = (token: string) => createHash('sha256').update(token).digest('hex');

export type Limits = { companyDaily: number | null; companyMonthly: number | null; accessDaily: number | null; accessMonthly: number | null };

/** A personal quota: null (no personal limit) or a whole number within the company and plan limits. */
export function quota(value: unknown, fallback: number | null, ceiling: number | null): number | null {
  if (value === undefined) return fallback;
  if (value === null || value === '') return null;
  if (!Number.isInteger(value) || (value as number) < 1 || (value as number) > 10_000_000) bad(companyCopy.quotaInvalid);
  if (ceiling !== null && (value as number) > ceiling) bad(companyCopy.quotaAboveCompany);
  return value as number;
}
const minLimit = (...values: (number | null | undefined)[]) => { const v = values.filter((x): x is number => typeof x === 'number'); return v.length ? Math.min(...v) : null; };

// People and permissions (A4, Phase C roles). Membership changes reuse MemberAdmin (OD-14: only the Owner manages
// Administrators; at least one active Owner; nobody changes their own access). Phase C: nobody can change,
// suspend or remove the Owner, and no company route can make anyone an Owner (ownership transfer is not offered).
// Company flags and quotas live in CompanyMemberSettings and apply to Campaign Managers only.

/** Role names the API accepts. 'EMPLOYEE' is the pre-Phase C name for a Campaign Manager and is still accepted. */
function requestedRole(value: unknown, fallback: CompanyRole): CompanyRole {
  if (value === undefined) return fallback;
  if (value === 'EMPLOYEE') return 'CAMPAIGN_MANAGER';
  if (value === 'ADMIN' || (ADMIN_MANAGED_ROLES as readonly unknown[]).includes(value)) return value as CompanyRole;
  bad(companyCopy.invalidRole);
}
const usesSettings = (role: string) => (SETTINGS_ROLES as readonly string[]).includes(role);
@Injectable()
export class CompanyEmployeesService {
  private readonly grants: SenderGrants;
  constructor(private readonly db: Database, private readonly auth: AuthService, private readonly mail: TransactionalEmail, private readonly google: GoogleService, private readonly company: CompanyService) { this.grants = new SenderGrants(db); }
  private get members() { return new MemberAdmin(this.db, this.google); }

  private async limits(c: CompanyContext): Promise<Limits> {
    const policy = await this.db.companySendingPolicy.findUnique({ where: { workspaceId: c.workspaceId } });
    return { companyDaily: policy?.companyDailyLimit ?? null, companyMonthly: policy?.companyMonthlyLimit ?? null, accessDaily: c.entitlement.dailySendLimit, accessMonthly: c.entitlement.monthlySendLimit };
  }

  private async target(c: CompanyContext, userId: unknown) {
    const id = uuid(userId, companyCopy.personNotFound);
    const m = await this.db.membership.findUnique({ where: { workspaceId_userId: { workspaceId: c.workspaceId, userId: id } }, include: { user: { select: { email: true, displayName: true } }, companySettings: true } });
    if (!m) bad(companyCopy.personNotFound, 404);
    return m;
  }

  /** Company-language pre-checks for MemberAdmin's rules, so admins see plain messages. */
  private manageable(c: CompanyContext, target: any) {
    if (target.userId === c.userId) bad(companyCopy.cannotChangeSelf, 403, 'CANNOT_CHANGE_SELF');
    if (target.role === 'OWNER') bad(companyCopy.ownerProtected, 403, 'OWNER_PROTECTED');
    if (target.role === 'ADMIN' && !c.isOwner) bad(companyCopy.ownerManagesAdmins, 403, 'OWNER_REQUIRED');
  }
  /** Whether this person may change, suspend or remove someone with `role`. */
  private canManageRole(c: CompanyContext, role: string) { return role !== 'OWNER' && (c.isOwner || (ADMIN_MANAGED_ROLES as readonly string[]).includes(role)); }

  private async translate<T>(fn: () => Promise<T>): Promise<T> {
    try { return await fn(); } catch (e) {
      if (e instanceof HttpException) {
        const m = String((e.getResponse() as any)?.message || '');
        if (/at least one active Owner/i.test(m)) bad(companyCopy.keepOneOwner, 409, 'OWNER_REQUIRED');
        if (/changed\. Refresh/i.test(m)) bad(companyCopy.changedElsewhere, 409, 'VERSION_CONFLICT');
        if (/Only an active member/i.test(m)) bad(companyCopy.notActive, 409);
        if (/Only a suspended member/i.test(m)) bad(companyCopy.notSuspended, 409);
      }
      throw e;
    }
  }

  async list(c: CompanyContext) {
    requireAdmin(c);
    const now = new Date();
    const [members, invitations, campaignCounts, grantCounts, policy, limits] = await Promise.all([
      this.db.membership.findMany({ where: { workspaceId: c.workspaceId }, include: { user: { select: { email: true, displayName: true } }, companySettings: true }, orderBy: { joinedAt: 'asc' } }),
      this.db.invitation.findMany({ where: { workspaceId: c.workspaceId, acceptedAt: null, expiresAt: { gt: now } }, include: { companyTerms: true }, orderBy: { createdAt: 'desc' } }),
      this.db.campaign.groupBy({ by: ['ownerUserId'], where: { workspaceId: c.workspaceId }, _count: { _all: true } }),
      this.db.senderGrant.groupBy({ by: ['userId'], where: { workspaceId: c.workspaceId, revokedAt: null }, _count: { _all: true } }),
      this.db.companySendingPolicy.findUnique({ where: { workspaceId: c.workspaceId } }),
      this.limits(c),
    ]);
    const people = members.map((m: any) => ({
      userId: m.userId, name: m.user.displayName || m.user.email, email: m.user.email, role: companyRole(m.role), status: m.status, joinedAt: m.joinedAt,
      permissions: usesSettings(m.role) ? (m.companySettings ? { canSend: m.companySettings.canSend, requiresApproval: m.companySettings.requiresApproval, canSchedule: m.companySettings.canSchedule, canImportRecipients: m.companySettings.canImportRecipients, dailyQuota: m.companySettings.dailyQuota, monthlyQuota: m.companySettings.monthlyQuota, version: m.companySettings.version } : null) : undefined,
      campaigns: campaignCounts.find((x: any) => x.ownerUserId === m.userId)?._count._all || 0,
      addresses: grantCounts.find((x: any) => x.userId === m.userId)?._count._all || 0,
      isMe: m.userId === c.userId,
      manageable: m.userId !== c.userId && this.canManageRole(c, m.role),
    }));
    return {
      people,
      invitations: invitations.map((i: any) => ({ id: i.id, email: i.email, role: companyRole(i.role), expiresAt: i.expiresAt, createdAt: i.createdAt, permissions: i.companyTerms ? { canSend: i.companyTerms.canSend, requiresApproval: i.companyTerms.requiresApproval, canSchedule: i.companyTerms.canSchedule, canImportRecipients: i.companyTerms.canImportRecipients, dailyQuota: i.companyTerms.dailyQuota, monthlyQuota: i.companyTerms.monthlyQuota, addresses: i.companyTerms.identityIds.length } : null, cancellable: this.canManageRole(c, i.role) })),
      policy: policy && { defaultCanSend: policy.defaultCanSend, defaultRequiresApproval: policy.defaultRequiresApproval, defaultCanSchedule: policy.defaultCanSchedule, defaultCanImport: policy.defaultCanImport, defaultDailyQuota: policy.defaultDailyQuota, defaultMonthlyQuota: policy.defaultMonthlyQuota },
      limits, maxPeople: seatLimit(c.entitlement),
      // Seat policy (PR1): the Owner, active members and pending invitations hold seats. Suspended members do not;
      // reactivating one needs a free seat.
      seatsUsed: members.filter((m: any) => m.status !== 'SUSPENDED').length + invitations.length,
      canInvite: c.entitlement.active && c.entitlement.features.includes('company.employees'),
    };
  }

  async invite(c: CompanyContext, input: unknown) {
    requireAdmin(c); requireCompanyFeature(c, 'company.employees');
    const b = body(input, ['email', 'role', ...FLAG_KEYS, 'dailyQuota', 'monthlyQuota', 'addressIds']);
    const email = typeof b.email === 'string' ? b.email.trim().toLowerCase() : '';
    if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) bad(companyCopy.inviteEmailInvalid);
    const role = requestedRole(b.role, 'CAMPAIGN_MANAGER');
    if (role === 'ADMIN' && !c.isOwner) bad(companyCopy.ownerManagesAdmins, 403, 'OWNER_REQUIRED');
    // Sending flags and an address only mean something for a Campaign Manager.
    if (!usesSettings(role) && (FLAG_KEYS.some(k => b[k] === true) || (Array.isArray(b.addressIds) && b.addressIds.length) || b.dailyQuota || b.monthlyQuota)) bad(companyCopy.settingsForCampaignManagers, 400, 'SETTINGS_ROLE_ONLY');
    const policy = await this.db.companySendingPolicy.findUnique({ where: { workspaceId: c.workspaceId } });
    const limits = await this.limits(c);
    // Editors and Analysts never send, schedule or add contacts, so their invitation records no sending rights.
    const terms = !usesSettings(role) ? { canSend: false, requiresApproval: true, canSchedule: false, canImportRecipients: false, dailyQuota: null, monthlyQuota: null } : {
      canSend: flag(b.canSend, policy?.defaultCanSend ?? true),
      requiresApproval: flag(b.requiresApproval, policy?.defaultRequiresApproval ?? false),
      canSchedule: flag(b.canSchedule, policy?.defaultCanSchedule ?? true),
      canImportRecipients: flag(b.canImportRecipients, policy?.defaultCanImport ?? true),
      dailyQuota: quota(b.dailyQuota, policy?.defaultDailyQuota ?? null, minLimit(limits.companyDaily, limits.accessDaily)),
      monthlyQuota: quota(b.monthlyQuota, policy?.defaultMonthlyQuota ?? null, minLimit(limits.companyMonthly, limits.accessMonthly)),
    };
    let identityIds: string[] = [];
    if (b.addressIds !== undefined) {
      if (!Array.isArray(b.addressIds) || b.addressIds.length > 20) bad(companyCopy.inviteAddressInvalid);
      identityIds = [...new Set<string>(b.addressIds.map((x: unknown) => uuid(x, companyCopy.inviteAddressInvalid, 400)))];
      // Only shared, confirmed (READY) company addresses can be given in an invitation; personal ones are created after joining.
      const senders = await this.db.senderAddress.findMany({ where: { workspaceId: c.workspaceId, id: { in: identityIds } } });
      if (senders.length !== identityIds.length || senders.some((s: any) => effectiveMailboxType(s) !== 'SHARED' || addressStatus(s) !== 'READY')) bad(companyCopy.inviteAddressInvalid, 409, 'ADDRESS_NOT_AVAILABLE');
    }
    const existingUser = await this.db.user.findUnique({ where: { email } });
    if (existingUser && await this.db.membership.findUnique({ where: { workspaceId_userId: { workspaceId: c.workspaceId, userId: existingUser.id } } })) bad(companyCopy.alreadyMember, 409, 'ALREADY_MEMBER');
    const development = ['development', 'test'].includes(process.env.NODE_ENV || '');
    if (!development) {
      if (this.mail.mode() === 'off') bad(companyCopy.inviteDeliveryUnavailable, 503);
      await this.auth.limit('invite:actor:' + c.userId, 5, 60000);
      await this.auth.limit('invite:workspace:' + c.workspaceId, 20, 60000);
    }
    const rawToken = randomBytes(32).toString('hex');
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    const invitation = await this.db.$transaction(async (tx: any) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'workspace-members:' + c.workspaceId}))`;
      const now = new Date();
      if (await tx.invitation.findFirst({ where: { workspaceId: c.workspaceId, email, acceptedAt: null, expiresAt: { gt: now } } })) bad(companyCopy.alreadyInvited, 409, 'ALREADY_INVITED');
      await this.requireSeat(tx, c);
      const created = await tx.invitation.create({ data: { workspaceId: c.workspaceId, email, role, tokenHash: tokenHash(rawToken), expiresAt }, select: { id: true, email: true, role: true, expiresAt: true } });
      await tx.companyInvitationTerms.create({ data: { invitationId: created.id, workspaceId: c.workspaceId, ...terms, identityIds, createdBy: c.userId } });
      await tx.auditEvent.create({ data: { workspaceId: c.workspaceId, actorUserId: c.userId, action: 'company.employee.invited', metadata: { invitationId: created.id, role, ...terms, addresses: identityIds.length } } });
      if (!development) await this.mail.enqueueInvitation(tx, c.userId, created.id, email, rawToken, expiresAt);
      return created;
    });
    const result = { id: invitation.id, email: invitation.email, role, expiresAt: invitation.expiresAt, permissions: { ...terms, addresses: identityIds.length } };
    return development ? { ...result, developmentInviteToken: rawToken } : { ...result, delivery: 'queued' };
  }

  async cancelInvitation(c: CompanyContext, id: unknown) {
    requireAdmin(c);
    const invitationId = uuid(id, companyCopy.invitationNotFound);
    const inv = await this.db.invitation.findFirst({ where: { id: invitationId, workspaceId: c.workspaceId } });
    if (!inv) bad(companyCopy.invitationNotFound, 404);
    if (!this.canManageRole(c, inv.role)) bad(companyCopy.ownerManagesAdmins, 403, 'OWNER_REQUIRED');
    try { await this.members.revokeInvitation(c.workspaceId, c.userId, invitationId); }
    catch (e) { if (e instanceof HttpException && e.getStatus() === 409) bad(companyCopy.invitationClosed, 409); throw e; }
    await this.company.audit(this.db, c.workspaceId, c.userId, 'employee.invitation_cancelled', { invitationId });
    return { ok: true };
  }

  async updatePermissions(c: CompanyContext, userId: unknown, input: unknown) {
    requireAdmin(c);
    const target = await this.target(c, userId);
    this.manageable(c, target);
    if (!usesSettings(target.role)) bad(companyCopy.employeeOnlySettings, 409, 'EMPLOYEE_ONLY');
    const b = body(input, [...FLAG_KEYS, 'dailyQuota', 'monthlyQuota', 'version']);
    const limits = await this.limits(c);
    const current = target.companySettings;
    const data = {
      canSend: flag(b.canSend, current?.canSend ?? true),
      requiresApproval: flag(b.requiresApproval, current?.requiresApproval ?? false),
      canSchedule: flag(b.canSchedule, current?.canSchedule ?? true),
      canImportRecipients: flag(b.canImportRecipients, current?.canImportRecipients ?? true),
      dailyQuota: quota(b.dailyQuota, current?.dailyQuota ?? null, minLimit(limits.companyDaily, limits.accessDaily)),
      monthlyQuota: quota(b.monthlyQuota, current?.monthlyQuota ?? null, minLimit(limits.companyMonthly, limits.accessMonthly)),
    };
    if (current) {
      const v = version(b.version);
      const changed = await this.db.companyMemberSettings.updateMany({ where: { workspaceId: c.workspaceId, userId: target.userId, version: v }, data: { ...data, version: { increment: 1 }, updatedBy: c.userId } });
      if (!changed.count) bad(companyCopy.changedElsewhere, 409, 'VERSION_CONFLICT');
    } else {
      await this.db.companyMemberSettings.create({ data: { workspaceId: c.workspaceId, userId: target.userId, ...data, updatedBy: c.userId } });
    }
    const before = current ? Object.fromEntries(Object.keys(data).map(k => [k, (current as any)[k]])) : null;
    await this.company.audit(this.db, c.workspaceId, c.userId, 'employee.permissions_changed', { userId: target.userId, before, after: data });
    return (await this.list(c)).people.find((p: any) => p.userId === target.userId);
  }

  async changeRole(c: CompanyContext, userId: unknown, input: unknown) {
    requireAdmin(c);
    const target = await this.target(c, userId);
    this.manageable(c, target);
    const b = body(input, ['role']);
    if (b.role === undefined) bad(companyCopy.invalidRole);
    const role = requestedRole(b.role, 'CAMPAIGN_MANAGER');
    // Promotion to and demotion from Administrator: Owner only (OD-14). Administrators move people between
    // Campaign Manager, Editor and Analyst.
    if (role === 'ADMIN' && !c.isOwner) bad(companyCopy.ownerManagesAdmins, 403, 'OWNER_REQUIRED');
    if (target.role === role) return (await this.list(c)).people.find((p: any) => p.userId === target.userId);
    await this.translate(() => this.members.changeRole(c.workspaceId, c.userId, target.id, { role }));
    if (usesSettings(role) && !target.companySettings) {
      const policy = await this.db.companySendingPolicy.findUnique({ where: { workspaceId: c.workspaceId } });
      await this.db.companyMemberSettings.create({ data: { workspaceId: c.workspaceId, userId: target.userId, canSend: policy?.defaultCanSend ?? true, requiresApproval: policy?.defaultRequiresApproval ?? false, canSchedule: policy?.defaultCanSchedule ?? true, canImportRecipients: policy?.defaultCanImport ?? true, dailyQuota: policy?.defaultDailyQuota ?? null, monthlyQuota: policy?.defaultMonthlyQuota ?? null, updatedBy: c.userId } });
    }
    // Phase B: only admins may share lists, so a demoted admin's shared lists become private.
    const unshared = role !== 'ADMIN' ? (await this.db.segment.updateMany({ where: { workspaceId: c.workspaceId, ownerUserId: target.userId, visibility: 'COMPANY' }, data: { visibility: 'PRIVATE' } })).count : 0;
    // Activation review D4: a person moved to a role that cannot send neither gives nor holds campaign-use
    // permissions any more. The engine also checks both roles at every dispatch step.
    const useRevoked = (CAMPAIGN_USE_ROLES as string[]).includes(role) ? 0 : (await this.db.companyContactUseGrant.updateMany({ where: { workspaceId: c.workspaceId, revokedAt: null, OR: [{ ownerUserId: target.userId }, { granteeUserId: target.userId }] }, data: { revokedAt: new Date(), revokedBy: c.userId, revokeReason: 'MEMBER_ROLE_CHANGED' } })).count;
    await this.company.audit(this.db, c.workspaceId, c.userId, 'employee.role_changed', { userId: target.userId, from: companyRole(target.role), to: role, ...(unshared ? { listsMadePrivate: unshared } : {}), ...(useRevoked ? { campaignUseRevoked: useRevoked } : {}) });
    return (await this.list(c)).people.find((p: any) => p.userId === target.userId);
  }

  /** Seats in use: the Owner and every other non-suspended member, plus pending invitations. Called under the
   *  workspace member lock. Refuses when no seat is free, so a downgrade never removes anyone but blocks new
   *  invitations and reactivations until the company is within its limit. */
  async seatsInUse(tx: any, workspaceId: string, now = new Date()) {
    return await tx.membership.count({ where: { workspaceId, status: { not: 'SUSPENDED' } } }) + await tx.invitation.count({ where: { workspaceId, acceptedAt: null, expiresAt: { gt: now } } });
  }
  private async requireSeat(tx: any, c: CompanyContext) {
    const limit = seatLimit(c.entitlement);
    if (limit !== null && await this.seatsInUse(tx, c.workspaceId) >= limit) bad(companyCopy.peopleLimitReached, 409, 'PEOPLE_LIMIT_REACHED');
  }

  async setStatus(c: CompanyContext, userId: unknown, status: 'ACTIVE' | 'SUSPENDED') {
    requireAdmin(c);
    const target = await this.target(c, userId);
    this.manageable(c, target);
    await this.translate(() => this.members.setStatus(c.workspaceId, c.userId, target.id, status, status === 'ACTIVE' ? tx => this.requireSeat(tx, c) : undefined));
    await this.company.audit(this.db, c.workspaceId, c.userId, status === 'SUSPENDED' ? 'employee.suspended' : 'employee.reactivated', { userId: target.userId });
    return (await this.list(c)).people.find((p: any) => p.userId === target.userId);
  }

  /** Removes a person. Their campaigns move to another active member. D-C6 (Option A): their contacts and
   *  recipient lists move too only if they were sharing their contacts at that moment (R-14); otherwise the
   *  contacts and lists are locked, visible to nobody, until the Owner releases them (`releaseContactLock`). */
  async remove(c: CompanyContext, userId: unknown, input: unknown) {
    requireAdmin(c);
    const target = await this.target(c, userId);
    this.manageable(c, target);
    const b = body(input, ['confirm', 'reassignTo']);
    if (b.confirm !== true) bad(companyCopy.removeConfirmRequired);
    const reassignTo = b.reassignTo === undefined ? c.userId : uuid(b.reassignTo, companyCopy.reassignInvalid, 400);
    const heir = await this.db.membership.findUnique({ where: { workspaceId_userId: { workspaceId: c.workspaceId, userId: reassignTo } } });
    if (!heir || heir.status !== 'ACTIVE' || reassignTo === target.userId) bad(companyCopy.reassignInvalid);
    // D-C6-D: only the Owner, an Admin or a Campaign Manager takes over (Editors and Analysts hold no contacts).
    if (!eligibleSuccessor(heir)) bad(companyCopy.reassignRoleInvalid, 400, 'REASSIGN_ROLE_INVALID');
    // Phase C (O2): removing the membership, moving the person's work and writing the records happen in ONE
    // transaction. If any step fails, nothing changes and the admin can simply try again.
    const fromName = target.user?.displayName || target.user?.email?.split('@')[0] || 'former member';
    const result: any = await this.translate(() => this.members.remove(c.workspaceId, c.userId, target.id, { confirm: true }, async (tx: any, removed: any) => {
      // Checked again under the members lock: the person taking over may have been removed or suspended meanwhile.
      const heirNow = await tx.membership.findUnique({ where: { workspaceId_userId: { workspaceId: c.workspaceId, userId: reassignTo } } });
      if (!heirNow || heirNow.status !== 'ACTIVE') bad(companyCopy.reassignInvalid, 409);
      // D-C6-D, again under the members lock: role changes take the same lock, so a demotion cannot slip in.
      if (!eligibleSuccessor(heirNow)) bad(companyCopy.reassignRoleInvalid, 409, 'REASSIGN_ROLE_INVALID');
      const shared = removed?.prepared === true;
      let moved: any, lock: any = null;
      if (shared) moved = await reassignMember(tx, c.workspaceId, target.userId, reassignTo, fromName);
      else {
        // D-C6: lock first (the lists stop being the member's), then hand over the campaigns only.
        const l = await lockMemberContacts(tx, c.workspaceId, target.userId, c.userId, fromName);
        lock = l.lockId ? l : null;
        moved = { contacts: 0, lists: 0, renamed: [], cancelled: l.stopped, campaigns: await moveCampaigns(tx, c.workspaceId, target.userId, reassignTo) };
      }
      // F3: campaign-use permissions the person gave or received end with the membership (they would no longer
      // work anyway: the lists change owner or are locked, and the person is no longer a member). Kept as records.
      const useRevoked = (await tx.companyContactUseGrant.updateMany({ where: { workspaceId: c.workspaceId, revokedAt: null, OR: [{ ownerUserId: target.userId }, { granteeUserId: target.userId }] }, data: { revokedAt: new Date(), revokedBy: c.userId, revokeReason: 'MEMBER_REMOVED' } })).count;
      await this.company.audit(tx, c.workspaceId, c.userId, 'employee.removed', { campaignUseRevoked: useRevoked, userId: target.userId, role: companyRole(target.role), reassignedTo: reassignTo, contactsShared: shared, contacts: moved.contacts, campaigns: moved.campaigns, lists: moved.lists, renamedLists: moved.renamed.length, approvalsCancelled: moved.cancelled.length, ...(lock ? { lockId: lock.lockId, contactsLocked: lock.contacts, listsLocked: lock.lists } : {}) });
      if (lock) await this.company.audit(tx, c.workspaceId, c.userId, 'contacts.locked', { lockId: lock.lockId, userId: target.userId, contacts: lock.contacts, lists: lock.lists, campaignsStopped: lock.stopped.length });
      // Phase B (O1): one audit record per campaign whose approval was cancelled, so the history explains it.
      for (const x of moved.cancelled) await this.company.audit(tx, c.workspaceId, c.userId, 'campaign.approval_cancelled', { campaignId: x.campaignId ?? x.id, campaignName: x.name, reason: shared ? 'contacts_reassigned' : 'contacts_locked', fromUserId: target.userId, toUserId: reassignTo, previousStatus: x.status });
      return { ...moved, lock, shared };
    }, { maxWait: 15000, timeout: 60000 }, async (tx: any, t: any) => {
      // D-C6: sharing as it stands under the members lock (sharing changes take the same lock). Only sharing
      // that is in effect counts: an active member with sharing switched on.
      const rows: any[] = await tx.$queryRaw`SELECT s."contactsShared" AS shared, m."status" AS status FROM "CompanyMemberSettings" s
        JOIN "Membership" m ON m."workspaceId" = s."workspaceId" AND m."userId" = s."userId"
        WHERE s."workspaceId" = ${c.workspaceId} AND s."userId" = ${t.userId} FOR UPDATE OF s`;
      return !!rows[0]?.shared && rows[0]?.status === 'ACTIVE';
    }));
    const moved = result.extra;
    return { ok: true, reassignedTo: reassignTo, contactsShared: moved.shared, contacts: moved.contacts, campaigns: moved.campaigns, lists: moved.lists, renamedLists: moved.renamed, approvalsCancelled: moved.cancelled.length, contactsLocked: moved.lock?.contacts ?? 0, listsLocked: moved.lock?.lists ?? 0, removed: true };
  }

  /** D-C6-C/I4: what removing this person would do, as counts only, so the dialog can say it before anything
   *  happens. Never addresses or names of contacts. */
  async removalImpact(c: CompanyContext, userId: unknown) {
    requireAdmin(c);
    const target = await this.target(c, userId);
    this.manageable(c, target);
    const w = c.workspaceId, u = target.userId;
    const shared = !!target.companySettings?.contactsShared && target.status === 'ACTIVE';
    const lists = await this.db.segment.findMany({ where: { workspaceId: w, ownerUserId: u }, select: { id: true, visibility: true } });
    const sharedListIds = lists.filter((l: any) => l.visibility === 'COMPANY').map((l: any) => l.id);
    const UNSENT: any[] = ['DRAFT', 'IN_REVIEW', 'CHANGES_REQUESTED', 'PENDING_APPROVAL', 'APPROVED', 'SCHEDULED', 'READY_TO_SEND', 'SENDING', 'PAUSED'];
    const [contacts, campaigns, othersOnShared] = await Promise.all([
      this.db.contact.count({ where: { workspaceId: w, ownerKey: u } }),
      this.db.campaign.count({ where: { workspaceId: w, ownerUserId: u } }),
      sharedListIds.length ? this.db.campaign.count({ where: { workspaceId: w, segmentId: { in: sharedListIds }, status: { in: UNSENT }, NOT: { ownerUserId: u } } }) : 0,
    ]);
    return { contactsShared: shared, contacts, lists: lists.length, sharedLists: sharedListIds.length, campaigns, othersCampaignsOnSharedLists: shared ? 0 : othersOnShared };
  }

  /** D-C6: locked contacts of removed members, as counts only (never addresses or names of contacts). */
  async contactLocks(c: CompanyContext) {
    requireAdmin(c);
    const rows = await this.db.companyContactLock.findMany({ where: { workspaceId: c.workspaceId }, orderBy: { lockedAt: 'desc' }, take: 100 });
    const ids = [...new Set(rows.flatMap((r: any) => [r.removedBy, r.releasedBy, r.releasedTo].filter(Boolean)))] as string[];
    const users = ids.length ? await this.db.user.findMany({ where: { id: { in: ids } }, select: { id: true, displayName: true, email: true } }) : [];
    const name = (id: string | null) => { if (!id) return null; const u: any = users.find((x: any) => x.id === id); return u ? (u.displayName || u.email) : 'A former member'; };
    return {
      canRelease: c.isOwner,
      locks: rows.map((r: any) => ({ id: r.id, formerName: r.formerName, removedBy: name(r.removedBy), lockedAt: r.lockedAt, contacts: r.contacts, lists: r.lists, status: r.status, releasedBy: name(r.releasedBy), releasedTo: name(r.releasedTo), releasedAt: r.releasedAt, releasedContacts: r.releasedContacts, keptContacts: r.keptContacts,
        duplicatesResolvedBy: name(r.duplicatesResolvedBy), duplicatesResolvedAt: r.duplicatesResolvedAt, resolvedContacts: r.resolvedContacts, mergedContacts: r.mergedContacts,
        canResolve: c.isOwner && r.status === 'RELEASED' && (r.keptContacts ?? 0) > 0 && !r.duplicatesResolvedAt })),
    };
  }

  /** D-C6: the Owner explicitly releases one lock to one active member who works with contacts. One
   *  transaction under the members lock and a row lock on the lock record: a second or simultaneous release
   *  finds it already released and changes nothing. */
  async releaseContactLock(c: CompanyContext, id: unknown, input: unknown) {
    if (!c.isOwner) bad(companyCopy.lockOwnerOnly, 403, 'OWNER_ONLY');
    const lockId = uuid(id, companyCopy.lockNotFound, 404);
    const b = body(input, ['toUserId', 'confirm']);
    if (b.confirm !== true) bad(companyCopy.lockConfirmRequired);
    const to = uuid(b.toUserId, companyCopy.lockRecipientInvalid, 400);
    return this.db.$transaction(async (tx: any) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'workspace-members:' + c.workspaceId}))`;
      const me = await tx.membership.findUnique({ where: { workspaceId_userId: { workspaceId: c.workspaceId, userId: c.userId } } });
      if (!me || me.status !== 'ACTIVE' || companyRole(me.role) !== 'OWNER') bad(companyCopy.lockOwnerOnly, 403, 'OWNER_ONLY');
      const rows: any[] = await tx.$queryRaw`SELECT "id", "status", "formerName", "formerUserId", "removedBy" FROM "CompanyContactLock" WHERE "id" = ${lockId} AND "workspaceId" = ${c.workspaceId} FOR UPDATE`;
      if (!rows.length) bad(companyCopy.lockNotFound, 404, 'LOCK_NOT_FOUND');
      const lock = rows[0];
      if (lock.status !== 'LOCKED') bad(companyCopy.lockAlreadyReleased, 409, 'LOCK_ALREADY_RELEASED');
      const heir = await tx.membership.findUnique({ where: { workspaceId_userId: { workspaceId: c.workspaceId, userId: to } } });
      if (!eligibleSuccessor(heir)) bad(companyCopy.lockRecipientInvalid, 400, 'LOCK_RECIPIENT_INVALID');
      const r = await releaseLockedContacts(tx, c.workspaceId, lock, to);
      const now = new Date();
      const done = await tx.companyContactLock.updateMany({ where: { id: lockId, workspaceId: c.workspaceId, status: 'LOCKED' }, data: { status: 'RELEASED', releasedBy: c.userId, releasedTo: to, releasedAt: now, releasedContacts: r.moved, keptContacts: r.kept } });
      if (done.count !== 1) bad(companyCopy.lockAlreadyReleased, 409, 'LOCK_ALREADY_RELEASED');
      await this.company.audit(tx, c.workspaceId, c.userId, 'contacts.lock_released', { lockId, userId: lock.formerUserId, removedBy: lock.removedBy, releasedTo: to, contacts: r.moved, kept: r.kept, lists: r.lists, renamedLists: r.renamed.length });
      return { ok: true, lockId, releasedTo: to, contacts: r.moved, kept: r.kept, lists: r.lists, renamedLists: r.renamed, releasedAt: now };
    }, { maxWait: 15000, timeout: 60000 });
  }

  /** D-C6-A: the Owner explicitly deals with the addresses a release kept locked because the successor already had
   *  them (see resolveLockDuplicates for what happens to each record). Same successor as the release; one
   *  transaction; a second or simultaneous request finds it done and changes nothing. */
  async resolveContactLockDuplicates(c: CompanyContext, id: unknown, input: unknown) {
    if (!c.isOwner) bad(companyCopy.lockOwnerOnly, 403, 'OWNER_ONLY');
    const lockId = uuid(id, companyCopy.lockNotFound, 404);
    const b = body(input, ['confirm']);
    if (b.confirm !== true) bad(companyCopy.lockDuplicatesConfirmRequired);
    return this.db.$transaction(async (tx: any) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'workspace-members:' + c.workspaceId}))`;
      const me = await tx.membership.findUnique({ where: { workspaceId_userId: { workspaceId: c.workspaceId, userId: c.userId } } });
      if (!me || me.status !== 'ACTIVE' || companyRole(me.role) !== 'OWNER') bad(companyCopy.lockOwnerOnly, 403, 'OWNER_ONLY');
      const rows: any[] = await tx.$queryRaw`SELECT "id", "status", "formerUserId", "releasedTo", "keptContacts", "duplicatesResolvedAt" FROM "CompanyContactLock" WHERE "id" = ${lockId} AND "workspaceId" = ${c.workspaceId} FOR UPDATE`;
      if (!rows.length) bad(companyCopy.lockNotFound, 404, 'LOCK_NOT_FOUND');
      const lock = rows[0];
      if (lock.status !== 'RELEASED' || !lock.releasedTo) bad(companyCopy.lockNotReleased, 409, 'LOCK_NOT_RELEASED');
      if (lock.duplicatesResolvedAt) bad(companyCopy.lockDuplicatesResolved, 409, 'LOCK_DUPLICATES_RESOLVED');
      if (!(lock.keptContacts > 0)) bad(companyCopy.lockDuplicatesNone, 409, 'LOCK_NO_DUPLICATES');
      const heir = await tx.membership.findUnique({ where: { workspaceId_userId: { workspaceId: c.workspaceId, userId: lock.releasedTo } } });
      if (!eligibleSuccessor(heir)) bad(companyCopy.lockResolveRecipientGone, 409, 'LOCK_RECIPIENT_INVALID');
      const r = await resolveLockDuplicates(tx, c.workspaceId, lock, lock.releasedTo);
      const now = new Date();
      const done = await tx.companyContactLock.updateMany({ where: { id: lockId, workspaceId: c.workspaceId, status: 'RELEASED', duplicatesResolvedAt: null }, data: { duplicatesResolvedBy: c.userId, duplicatesResolvedAt: now, resolvedContacts: r.moved, mergedContacts: r.merged } });
      if (done.count !== 1) bad(companyCopy.lockDuplicatesResolved, 409, 'LOCK_DUPLICATES_RESOLVED');
      await this.company.audit(tx, c.workspaceId, c.userId, 'contacts.lock_duplicates_resolved', { lockId, userId: lock.formerUserId, releasedTo: lock.releasedTo, moved: r.moved, merged: r.merged });
      return { ok: true, lockId, releasedTo: lock.releasedTo, moved: r.moved, merged: r.merged, resolvedAt: now };
    }, { maxWait: 15000, timeout: 60000 });
  }

  async getPolicy(c: CompanyContext) {
    requireAdmin(c);
    const policy = await this.db.companySendingPolicy.findUniqueOrThrow({ where: { workspaceId: c.workspaceId } });
    return { policy: { defaultCanSend: policy.defaultCanSend, defaultRequiresApproval: policy.defaultRequiresApproval, defaultCanSchedule: policy.defaultCanSchedule, defaultCanImport: policy.defaultCanImport, defaultDailyQuota: policy.defaultDailyQuota, defaultMonthlyQuota: policy.defaultMonthlyQuota, companyDailyLimit: policy.companyDailyLimit, companyMonthlyLimit: policy.companyMonthlyLimit, personContactLimit: policy.personContactLimit, version: policy.version }, access: { dailySendLimit: c.entitlement.dailySendLimit, monthlySendLimit: c.entitlement.monthlySendLimit } };
  }

  async updatePolicy(c: CompanyContext, input: unknown) {
    requireAdmin(c);
    const b = body(input, ['defaultCanSend', 'defaultRequiresApproval', 'defaultCanSchedule', 'defaultCanImport', 'defaultDailyQuota', 'defaultMonthlyQuota', 'companyDailyLimit', 'companyMonthlyLimit', 'personContactLimit', 'version']);
    const v = version(b.version);
    const current = await this.db.companySendingPolicy.findUniqueOrThrow({ where: { workspaceId: c.workspaceId } });
    const companyLimit = (value: unknown, fallback: number | null, access: number | null) => {
      if (value === undefined) return fallback;
      if (value === null || value === '') return access === null ? null : access;
      if (!Number.isInteger(value) || (value as number) < 1 || (value as number) > 30_000_000) bad(companyCopy.quotaInvalid);
      if (access !== null && (value as number) > access) bad(companyCopy.companyLimitAboveAccess);
      return value as number;
    };
    const companyDailyLimit = companyLimit(b.companyDailyLimit, current.companyDailyLimit, c.entitlement.dailySendLimit);
    const companyMonthlyLimit = companyLimit(b.companyMonthlyLimit, current.companyMonthlyLimit, c.entitlement.monthlySendLimit);
    const data = {
      defaultCanSend: flag(b.defaultCanSend, current.defaultCanSend),
      defaultRequiresApproval: flag(b.defaultRequiresApproval, current.defaultRequiresApproval),
      defaultCanSchedule: flag(b.defaultCanSchedule, current.defaultCanSchedule),
      defaultCanImport: flag(b.defaultCanImport, current.defaultCanImport),
      defaultDailyQuota: quota(b.defaultDailyQuota, current.defaultDailyQuota, minLimit(companyDailyLimit, c.entitlement.dailySendLimit)),
      defaultMonthlyQuota: quota(b.defaultMonthlyQuota, current.defaultMonthlyQuota, minLimit(companyMonthlyLimit, c.entitlement.monthlySendLimit)),
      companyDailyLimit, companyMonthlyLimit,
      personContactLimit: whole(b.personContactLimit === '' ? null : b.personContactLimit, companyCopy.contactLimitInvalid, 1, PERSON_CONTACT_CAP, current.personContactLimit),
    };
    const changed = await this.db.companySendingPolicy.updateMany({ where: { workspaceId: c.workspaceId, version: v }, data: { ...data, version: { increment: 1 }, updatedBy: c.userId } });
    if (!changed.count) bad(companyCopy.changedElsewhere, 409, 'VERSION_CONFLICT');
    await this.company.audit(this.db, c.workspaceId, c.userId, 'policy.updated', { before: Object.fromEntries(Object.keys(data).map(k => [k, (current as any)[k]])), after: data });
    return this.getPolicy(c);
  }
}

/** Applied inside the invitation-accept transaction for COMPANY workspaces (saas.controller). */
export async function applyCompanyTerms(tx: any, invite: { id: string; workspaceId: string; role: string }, userId: string) {
  const workspace = await tx.workspace.findUnique({ where: { id: invite.workspaceId }, select: { kind: true } });
  if (workspace?.kind !== 'COMPANY') return null;
  const terms = await tx.companyInvitationTerms.findUnique({ where: { invitationId: invite.id } });
  const policy = await tx.companySendingPolicy.findUnique({ where: { workspaceId: invite.workspaceId } });
  if (usesSettings(invite.role)) {
    await tx.companyMemberSettings.create({ data: {
      workspaceId: invite.workspaceId, userId,
      canSend: terms?.canSend ?? policy?.defaultCanSend ?? true,
      requiresApproval: terms?.requiresApproval ?? policy?.defaultRequiresApproval ?? false,
      canSchedule: terms?.canSchedule ?? policy?.defaultCanSchedule ?? true,
      canImportRecipients: terms?.canImportRecipients ?? policy?.defaultCanImport ?? true,
      dailyQuota: terms ? terms.dailyQuota : policy?.defaultDailyQuota ?? null,
      monthlyQuota: terms ? terms.monthlyQuota : policy?.defaultMonthlyQuota ?? null,
      updatedBy: terms?.createdBy ?? null,
    } });
  }
  await tx.auditEvent.create({ data: { workspaceId: invite.workspaceId, actorUserId: userId, action: 'company.employee.joined', metadata: { invitationId: invite.id, role: companyRole(invite.role) } } });
  return { identityIds: terms?.identityIds ?? [], grantedBy: terms?.createdBy ?? null };
}

/** After the accept transaction: gives the new person the shared addresses chosen in the invitation.
 *  Addresses that can no longer be given (turned off, unconfirmed, or the inviter lost admin rights) are skipped and recorded. */
export async function grantInvitationAddresses(db: any, workspaceId: string, userId: string, applied: { identityIds: string[]; grantedBy: string | null } | null) {
  if (!applied?.identityIds.length || !applied.grantedBy) return { granted: 0, skipped: 0 };
  const inviter = await db.membership.findUnique({ where: { workspaceId_userId: { workspaceId, userId: applied.grantedBy } } });
  const grants = new SenderGrants(db);
  let granted = 0, skipped = 0;
  for (const id of applied.identityIds) {
    try {
      if (!inviter || inviter.status !== 'ACTIVE' || !['OWNER', 'ADMIN'].includes(inviter.role)) throw new Error('inviter');
      await grants.grant(workspaceId, applied.grantedBy, id, { userId, kind: 'SHARED', confirmShared: true });
      granted++;
    } catch { skipped++; }
  }
  await db.auditEvent.create({ data: { workspaceId, actorUserId: userId, action: 'company.employee.addresses_applied', metadata: { granted, skipped } } });
  return { granted, skipped };
}
