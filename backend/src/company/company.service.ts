import { Injectable } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { Database } from '../database';
import { isPlatformAdmin } from '../sending/sending-policy';
import { companyCopy } from './copy';
import { companyContext, companyRole, requireAdmin, requireModule, type CompanyContext } from './company-access';
import { COMPANY_FEATURES, PREVIEW_LIMITS, companyModuleEnabledFor, entitlementSummary, resolveEntitlement } from './entitlement';
import { bad, body, optionalEmail, text, uuid, version, website, whole } from './validate';

const MAX_OWNED_COMPANIES = 5;
const DAY = 24 * 60 * 60 * 1000;

@Injectable()
export class CompanyService {
  constructor(readonly db: Database) {}

  audit(tx: any, workspaceId: string, actorUserId: string, action: string, metadata: Record<string, unknown> = {}) {
    return tx.auditEvent.create({ data: { workspaceId, actorUserId, action: 'company.' + action, metadata: metadata as any } });
  }

  context(workspaceId: unknown, userId: string): Promise<CompanyContext> { return companyContext(this.db, workspaceId, userId); }

  /** What the Company Campaign Sending tab shows: availability, the caller's companies and their access state. */
  async overview(userId: string) {
    const staff = isPlatformAdmin(userId);
    if (!companyModuleEnabledFor(userId)) return { enabled: false, isPlatformStaff: staff, companies: [] };
    const memberships = await this.db.membership.findMany({ where: { userId, status: 'ACTIVE', workspace: { kind: 'COMPANY' } }, select: { role: true, workspace: { select: { id: true, name: true, createdAt: true } } }, orderBy: { joinedAt: 'asc' } });
    const companies = await Promise.all(memberships.map(async (m: any) => {
      const role = companyRole(m.role);
      return { id: m.workspace.id, name: m.workspace.name, role, isAdmin: role === 'OWNER' || role === 'ADMIN', createdAt: m.workspace.createdAt, access: entitlementSummary(await resolveEntitlement(this.db, m.workspace.id)) };
    }));
    return { enabled: true, isPlatformStaff: staff, companies };
  }

  async create(userId: string, input: unknown) {
    requireModule(userId);
    const b = body(input, ['name', 'legalName', 'website', 'postalAddress', 'defaultReplyTo']);
    const name = text(b.name, companyCopy.companyNameRequired, 80, { required: true });
    const legalName = text(b.legalName, companyCopy.legalNameInvalid, 120, { fallback: name }) || name;
    const site = website(b.website);
    const postalAddress = text(b.postalAddress, companyCopy.invalidPostalAddress, 300);
    const defaultReplyTo = optionalEmail(b.defaultReplyTo, companyCopy.invalidReplyTo);
    return this.db.$transaction(async (tx: any) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'company-create:' + userId}))`;
      const owned = await tx.membership.count({ where: { userId, role: 'OWNER', workspace: { kind: 'COMPANY' } } });
      if (owned >= MAX_OWNED_COMPANIES) bad(companyCopy.tooManyCompanies, 409, 'COMPANY_LIMIT_REACHED');
      const workspace = await tx.workspace.create({
        data: {
          name, slug: 'co-' + randomBytes(9).toString('hex'), kind: 'COMPANY',
          members: { create: { userId, role: 'OWNER' } },
          companyProfile: { create: { legalName, website: site, postalAddress, defaultReplyTo } },
          // D-C3 (final): Campaign Managers send on their own by default; admins can still require approval.
          companyPolicy: { create: { updatedBy: userId, defaultCanSend: true, defaultRequiresApproval: false } },
        },
        select: { id: true, name: true },
      });
      await this.audit(tx, workspace.id, userId, 'created', { name });
      return { company: { id: workspace.id, name: workspace.name, role: 'OWNER', isAdmin: true, access: entitlementSummary(await resolveEntitlement(tx, workspace.id)) } };
    });
  }

  async detail(c: CompanyContext) {
    const [workspace, profile, employees, admins, domains] = await Promise.all([
      this.db.workspace.findUniqueOrThrow({ where: { id: c.workspaceId }, select: { id: true, name: true, createdAt: true } }),
      this.db.companyProfile.findUnique({ where: { workspaceId: c.workspaceId } }),
      this.db.membership.count({ where: { workspaceId: c.workspaceId, status: 'ACTIVE' } }),
      this.db.membership.count({ where: { workspaceId: c.workspaceId, status: 'ACTIVE', role: { in: ['OWNER', 'ADMIN'] } } }),
      this.db.sendingDomain.count({ where: { workspaceId: c.workspaceId } }),
    ]);
    return {
      company: { id: workspace.id, name: workspace.name, createdAt: workspace.createdAt },
      profile: profile && (c.isAdmin ? { legalName: profile.legalName, website: profile.website, postalAddress: profile.postalAddress, defaultReplyTo: profile.defaultReplyTo, version: profile.version } : { legalName: profile.legalName, website: profile.website }),
      me: { role: c.role, isAdmin: c.isAdmin, isOwner: c.isOwner },
      access: entitlementSummary(c.entitlement),
      // seats: what the Company plan member limit counts (everyone not suspended, plus pending invitations).
      counts: c.isAdmin ? { members: employees, admins, domains, seats: await this.db.membership.count({ where: { workspaceId: c.workspaceId, status: { not: 'SUSPENDED' } } }) + await this.db.invitation.count({ where: { workspaceId: c.workspaceId, acceptedAt: null, expiresAt: { gt: new Date() } } }) } : undefined,
    };
  }

  async updateProfile(c: CompanyContext, input: unknown) {
    requireAdmin(c);
    const b = body(input, ['name', 'legalName', 'website', 'postalAddress', 'defaultReplyTo', 'version']);
    const v = version(b.version);
    const current = await this.db.companyProfile.findUniqueOrThrow({ where: { workspaceId: c.workspaceId } });
    const name = b.name === undefined ? undefined : text(b.name, companyCopy.companyNameRequired, 80, { required: true });
    const data = {
      legalName: b.legalName === undefined ? current.legalName : text(b.legalName, companyCopy.legalNameInvalid, 120, { required: true }),
      website: b.website === undefined ? current.website : website(b.website),
      postalAddress: b.postalAddress === undefined ? current.postalAddress : text(b.postalAddress, companyCopy.invalidPostalAddress, 300),
      defaultReplyTo: b.defaultReplyTo === undefined ? current.defaultReplyTo : optionalEmail(b.defaultReplyTo, companyCopy.invalidReplyTo),
    };
    await this.db.$transaction(async (tx: any) => {
      const updated = await tx.companyProfile.updateMany({ where: { workspaceId: c.workspaceId, version: v }, data: { ...data, version: { increment: 1 } } });
      if (!updated.count) bad(companyCopy.changedElsewhere, 409, 'VERSION_CONFLICT');
      if (name !== undefined) await tx.workspace.update({ where: { id: c.workspaceId }, data: { name } });
      const changed = Object.keys(data).filter(k => (data as any)[k] !== (current as any)[k]);
      if (name !== undefined) changed.push('name');
      await this.audit(tx, c.workspaceId, c.userId, 'profile.updated', { fields: changed });
    });
    return this.detail({ ...c });
  }

  // ---- Platform staff: early-access (INTERNAL_PREVIEW) grants. Never a subscription. ----
  async listGrants(query: any) {
    const where: any = {};
    if (query?.companyId !== undefined) where.workspaceId = uuid(query.companyId, companyCopy.companyNotFound);
    const grants = await this.db.companyEntitlementGrant.findMany({ where, orderBy: { createdAt: 'desc' }, take: 200, include: { workspace: { select: { name: true, kind: true } } } });
    const now = new Date();
    return { grants: grants.map((g: any) => ({ id: g.id, companyId: g.workspaceId, companyName: g.workspace.name, source: g.source, features: g.features, maxEmployees: g.maxEmployees, maxDomains: g.maxDomains, dailySendLimit: g.dailySendLimit, monthlySendLimit: g.monthlySendLimit, reason: g.reason, grantedBy: g.grantedBy, startsAt: g.startsAt, expiresAt: g.expiresAt, revokedAt: g.revokedAt, revokedBy: g.revokedBy, revokeReason: g.revokeReason, active: !g.revokedAt && g.startsAt <= now && g.expiresAt > now })) };
  }

  async grant(actor: string, input: unknown) {
    requireModule(actor);
    const b = body(input, ['companyId', 'reason', 'days', 'features', 'maxEmployees', 'maxDomains', 'dailySendLimit', 'monthlySendLimit']);
    const workspaceId = uuid(b.companyId, companyCopy.companyNotFound);
    const reason = text(b.reason, companyCopy.grantReasonRequired, 500, { required: true });
    if (reason.length < 5) bad(companyCopy.grantReasonRequired);
    const days = whole(b.days, companyCopy.grantDaysInvalid, 1, PREVIEW_LIMITS.maxDays, 30)!;
    let features: string[] = [...COMPANY_FEATURES];
    if (b.features !== undefined) {
      if (!Array.isArray(b.features) || !b.features.length || b.features.some((f: unknown) => typeof f !== 'string' || !(COMPANY_FEATURES as readonly string[]).includes(f as string))) bad(companyCopy.grantFeaturesInvalid);
      features = [...new Set<string>(b.features)];
      if (!features.includes('company.access')) features.unshift('company.access');
    }
    const maxEmployees = whole(b.maxEmployees, companyCopy.grantLimitInvalid, 1, 250, PREVIEW_LIMITS.maxEmployees);
    const maxDomains = whole(b.maxDomains, companyCopy.grantLimitInvalid, 1, PREVIEW_LIMITS.maxDomains, PREVIEW_LIMITS.maxDomains);
    const dailySendLimit = whole(b.dailySendLimit, companyCopy.grantLimitInvalid, 1, 1_000_000, null);
    const monthlySendLimit = whole(b.monthlySendLimit, companyCopy.grantLimitInvalid, 1, 30_000_000, null);
    return this.db.$transaction(async (tx: any) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'company-grant:' + workspaceId}))`;
      const workspace = await tx.workspace.findUnique({ where: { id: workspaceId }, select: { id: true, name: true, kind: true } });
      if (!workspace) bad(companyCopy.companyNotFound, 404);
      if (workspace.kind !== 'COMPANY') bad(companyCopy.notACompany, 409, 'NOT_A_COMPANY');
      const now = new Date();
      const active = await tx.companyEntitlementGrant.findFirst({ where: { workspaceId, revokedAt: null, expiresAt: { gt: now } } });
      if (active) bad(companyCopy.grantActiveExists, 409, 'GRANT_ACTIVE');
      const grant = await tx.companyEntitlementGrant.create({ data: { workspaceId, source: 'INTERNAL_PREVIEW', features, maxEmployees, maxDomains, dailySendLimit, monthlySendLimit, grantedBy: actor, reason, startsAt: now, expiresAt: new Date(now.getTime() + days * DAY) } });
      const meta = { grantId: grant.id, days, features, maxEmployees, maxDomains, dailySendLimit, monthlySendLimit, expiresAt: grant.expiresAt.toISOString(), reason };
      await tx.auditEvent.create({ data: { workspaceId, actorUserId: actor, action: 'company.preview.granted', metadata: { ...meta, platformAdministrator: true } } });
      await tx.platformAuditEvent.create({ data: { actorUserId: actor, action: 'company.preview.granted', metadata: { ...meta, workspaceId, companyName: workspace.name } } });
      return { grant: { id: grant.id, companyId: workspaceId, features, maxEmployees, maxDomains, dailySendLimit, monthlySendLimit, startsAt: grant.startsAt, expiresAt: grant.expiresAt } };
    });
  }

  async revokeGrant(actor: string, grantId: unknown, input: unknown) {
    const id = uuid(grantId, companyCopy.grantNotFound);
    const b = body(input, ['reason']);
    const reason = text(b.reason, companyCopy.revokeReasonRequired, 500, { required: true });
    if (reason.length < 5) bad(companyCopy.revokeReasonRequired);
    return this.db.$transaction(async (tx: any) => {
      const grant = await tx.companyEntitlementGrant.findUnique({ where: { id } });
      if (!grant) bad(companyCopy.grantNotFound, 404);
      const now = new Date();
      const updated = await tx.companyEntitlementGrant.updateMany({ where: { id, revokedAt: null }, data: { revokedAt: now, revokedBy: actor, revokeReason: reason } });
      if (!updated.count) bad(companyCopy.grantAlreadyRevoked, 409, 'GRANT_REVOKED');
      const meta = { grantId: id, reason };
      await tx.auditEvent.create({ data: { workspaceId: grant.workspaceId, actorUserId: actor, action: 'company.preview.revoked', metadata: { ...meta, platformAdministrator: true } } });
      await tx.platformAuditEvent.create({ data: { actorUserId: actor, action: 'company.preview.revoked', metadata: { ...meta, workspaceId: grant.workspaceId } } });
      return { ok: true, revokedAt: now };
    });
  }
}
