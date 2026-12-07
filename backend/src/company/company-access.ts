import { HttpException } from '@nestjs/common';
import { companyCopy } from './copy';
import { companyModuleEnabled, resolveEntitlement, requireFeature, type CompanyFeature, type Entitlement } from './entitlement';

// Company roles map onto the existing workspace roles so the existing engines keep working:
// Owner = OWNER, Admin = ADMIN, Employee = EDITOR. Other roles are never created in a company.
export const COMPANY_ADMIN_ROLES = ['OWNER', 'ADMIN'] as const;
export type CompanyRole = 'OWNER' | 'ADMIN' | 'EMPLOYEE';

export type CompanyContext = {
  workspaceId: string;
  userId: string;
  role: CompanyRole;
  workspaceRole: string;
  isAdmin: boolean;
  isOwner: boolean;
  entitlement: Entitlement;
};

export function companyRole(workspaceRole: string): CompanyRole { return workspaceRole === 'OWNER' ? 'OWNER' : workspaceRole === 'ADMIN' ? 'ADMIN' : 'EMPLOYEE'; }

export function requireModule() { if (!companyModuleEnabled()) throw new HttpException({ message: companyCopy.moduleDisabled, code: 'COMPANY_MODULE_DISABLED' }, 503); }

/** Loads the caller's active membership in a COMPANY workspace. Anything else looks like "not found",
 *  so the API never reveals whether a company exists to non-members. */
export async function companyContext(db: any, workspaceId: unknown, userId: string): Promise<CompanyContext> {
  requireModule();
  if (typeof workspaceId !== 'string' || !/^[0-9a-f-]{36}$/i.test(workspaceId)) throw new HttpException({ message: companyCopy.companyNotFound }, 404);
  const membership = await db.membership.findUnique({ where: { workspaceId_userId: { workspaceId, userId } }, include: { workspace: { select: { kind: true } } } });
  if (!membership || membership.status !== 'ACTIVE' || membership.workspace?.kind !== 'COMPANY') throw new HttpException({ message: companyCopy.companyNotFound }, 404);
  const role = companyRole(membership.role);
  return { workspaceId, userId, role, workspaceRole: membership.role, isAdmin: role !== 'EMPLOYEE', isOwner: role === 'OWNER', entitlement: await resolveEntitlement(db, workspaceId) };
}

export function requireAdmin(c: CompanyContext) { if (!c.isAdmin) throw new HttpException({ message: companyCopy.adminOnly, code: 'COMPANY_ADMIN_REQUIRED' }, 403); }
export function requireOwner(c: CompanyContext) { if (!c.isOwner) throw new HttpException({ message: companyCopy.ownerOnly, code: 'COMPANY_OWNER_REQUIRED' }, 403); }
export function requireCompanyFeature(c: CompanyContext, feature: CompanyFeature) { requireFeature(c.entitlement, feature); }

// Visibility helpers. Every employee-facing query must go through one of these.
/** Campaigns: admins see all; employees see their own and those assigned to them. */
export function campaignVisibility(c: CompanyContext) {
  if (c.isAdmin) return { workspaceId: c.workspaceId };
  return { workspaceId: c.workspaceId, OR: [{ ownerUserId: c.userId }, { assignments: { some: { userId: c.userId, removedAt: null } } }] };
}
/** Recipient lists: everyone sees their own lists and lists shared with the company. R-14: admins also see the
 *  private lists of members who explicitly share their contacts (`sharedOwners`), never anyone else's. */
export function listVisibility(c: CompanyContext, sharedOwners: string[] = []) {
  const base = [{ ownerUserId: c.userId }, { visibility: 'COMPANY', ownerUserId: { not: null } }];
  if (c.isAdmin && sharedOwners.length) base.push({ ownerUserId: { in: sharedOwners } } as any);
  return { workspaceId: c.workspaceId, OR: base };
}
/** Sender addresses: admins see all; employees see only addresses granted to them. */
export function identityVisibility(c: CompanyContext) {
  if (c.isAdmin) return { workspaceId: c.workspaceId };
  return { workspaceId: c.workspaceId, grants: { some: { userId: c.userId, revokedAt: null } } };
}
