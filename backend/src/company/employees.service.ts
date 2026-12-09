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
import { PREVIEW_LIMITS } from './entitlement';
import { PERSON_CONTACT_CAP, reassignMember } from './contact-lists';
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
      limits, maxPeople: c.entitlement.maxEmployees ?? PREVIEW_LIMITS.maxEmployees,
      seatsUsed: members.length + invitations.length,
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
      canSend: flag(b.canSend, policy?.defaultCanSend ?? false),
      requiresApproval: flag(b.requiresApproval, policy?.defaultRequiresApproval ?? true),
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
      const seats = await tx.membership.count({ where: { workspaceId: c.workspaceId } }) + await tx.invitation.count({ where: { workspaceId: c.workspaceId, acceptedAt: null, expiresAt: { gt: now } } });
      if (seats >= (c.entitlement.maxEmployees ?? PREVIEW_LIMITS.maxEmployees)) bad(companyCopy.peopleLimitReached, 409, 'PEOPLE_LIMIT_REACHED');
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
      canSend: flag(b.canSend, current?.canSend ?? false),
      requiresApproval: flag(b.requiresApproval, current?.requiresApproval ?? true),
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
      await this.db.companyMemberSettings.create({ data: { workspaceId: c.workspaceId, userId: target.userId, canSend: policy?.defaultCanSend ?? false, requiresApproval: policy?.defaultRequiresApproval ?? true, canSchedule: policy?.defaultCanSchedule ?? true, canImportRecipients: policy?.defaultCanImport ?? true, dailyQuota: policy?.defaultDailyQuota ?? null, monthlyQuota: policy?.defaultMonthlyQuota ?? null, updatedBy: c.userId } });
    }
    // Phase B: only admins may share lists, so a demoted admin's shared lists become private.
    const unshared = role !== 'ADMIN' ? (await this.db.segment.updateMany({ where: { workspaceId: c.workspaceId, ownerUserId: target.userId, visibility: 'COMPANY' }, data: { visibility: 'PRIVATE' } })).count : 0;
    await this.company.audit(this.db, c.workspaceId, c.userId, 'employee.role_changed', { userId: target.userId, from: companyRole(target.role), to: role, ...(unshared ? { listsMadePrivate: unshared } : {}) });
    return (await this.list(c)).people.find((p: any) => p.userId === target.userId);
  }

  async setStatus(c: CompanyContext, userId: unknown, status: 'ACTIVE' | 'SUSPENDED') {
    requireAdmin(c);
    const target = await this.target(c, userId);
    this.manageable(c, target);
    await this.translate(() => this.members.setStatus(c.workspaceId, c.userId, target.id, status));
    await this.company.audit(this.db, c.workspaceId, c.userId, status === 'SUSPENDED' ? 'employee.suspended' : 'employee.reactivated', { userId: target.userId });
    return (await this.list(c)).people.find((p: any) => p.userId === target.userId);
  }

  /** Removes a person after moving their campaigns and recipient lists to another active member. */
  async remove(c: CompanyContext, userId: unknown, input: unknown) {
    requireAdmin(c);
    const target = await this.target(c, userId);
    this.manageable(c, target);
    const b = body(input, ['confirm', 'reassignTo']);
    if (b.confirm !== true) bad(companyCopy.removeConfirmRequired);
    const reassignTo = b.reassignTo === undefined ? c.userId : uuid(b.reassignTo, companyCopy.reassignInvalid, 400);
    const heir = await this.db.membership.findUnique({ where: { workspaceId_userId: { workspaceId: c.workspaceId, userId: reassignTo } } });
    if (!heir || heir.status !== 'ACTIVE' || reassignTo === target.userId) bad(companyCopy.reassignInvalid);
    // Phase C (O2): removing the membership, moving the person's work and writing the records happen in ONE
    // transaction. If any step fails, nothing changes and the admin can simply try again.
    const fromName = target.user?.displayName || target.user?.email?.split('@')[0] || 'former member';
    const result: any = await this.translate(() => this.members.remove(c.workspaceId, c.userId, target.id, { confirm: true }, async (tx: any) => {
      // Checked again under the members lock: the person taking over may have been removed or suspended meanwhile.
      const heirNow = await tx.membership.findUnique({ where: { workspaceId_userId: { workspaceId: c.workspaceId, userId: reassignTo } } });
      if (!heirNow || heirNow.status !== 'ACTIVE') bad(companyCopy.reassignInvalid, 409);
      const moved = await reassignMember(tx, c.workspaceId, target.userId, reassignTo, fromName);
      await this.company.audit(tx, c.workspaceId, c.userId, 'employee.removed', { userId: target.userId, role: companyRole(target.role), reassignedTo: reassignTo, contacts: moved.contacts, campaigns: moved.campaigns, lists: moved.lists, renamedLists: moved.renamed.length, approvalsCancelled: moved.cancelled.length });
      // Phase B (O1): one audit record per campaign whose approval was cancelled, so the history explains it.
      for (const x of moved.cancelled) await this.company.audit(tx, c.workspaceId, c.userId, 'campaign.approval_cancelled', { campaignId: x.campaignId, campaignName: x.name, reason: 'contacts_reassigned', fromUserId: target.userId, toUserId: reassignTo, previousStatus: x.status });
      return moved;
    }, { maxWait: 15000, timeout: 60000 }));
    const moved = result.extra;
    return { ok: true, reassignedTo: reassignTo, contacts: moved.contacts, campaigns: moved.campaigns, lists: moved.lists, renamedLists: moved.renamed, approvalsCancelled: moved.cancelled.length, removed: true };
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
      canSend: terms?.canSend ?? policy?.defaultCanSend ?? false,
      requiresApproval: terms?.requiresApproval ?? policy?.defaultRequiresApproval ?? true,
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
