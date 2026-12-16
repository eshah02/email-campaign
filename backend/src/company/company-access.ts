import { HttpException } from '@nestjs/common';
import { companyCopy } from './copy';
import { companyModuleEnabledFor, resolveEntitlement, requireFeature, type CompanyFeature, type Entitlement } from './entitlement';

// Company roles are the existing workspace roles, so the existing engines keep working (Phase C):
//   Owner (OWNER), Administrator (ADMIN), Campaign Manager (CAMPAIGN_MANAGER), Editor (EDITOR), Analyst (ANALYST).
// Before Phase C a company "Employee" was stored as EDITOR; migration 20261212120000 moved those people to
// CAMPAIGN_MANAGER, which keeps exactly what they could do. EDITOR and ANALYST are the new optional roles.
export const COMPANY_ADMIN_ROLES = ['OWNER', 'ADMIN'] as const;
export const COMPANY_ROLES = ['OWNER', 'ADMIN', 'CAMPAIGN_MANAGER', 'EDITOR', 'ANALYST'] as const;
export type CompanyRole = typeof COMPANY_ROLES[number];
/** Roles an Administrator may give, change, suspend or remove. Only the Owner manages Administrators. */
export const ADMIN_MANAGED_ROLES: readonly CompanyRole[] = ['CAMPAIGN_MANAGER', 'EDITOR', 'ANALYST'];
/** Roles whose sending, scheduling, contact imports and limits follow their per-person settings. */
export const SETTINGS_ROLES: readonly CompanyRole[] = ['CAMPAIGN_MANAGER'];

/**
 * The company permission matrix. Every company route checks one of these on the server; the screens only
 * mirror them. Per-person settings narrow a Campaign Manager further (can send, needs approval, can schedule,
 * can add contacts, limits). Platform safety controls (sending suspension, kill switch, domain checks) apply
 * to every role, including the Owner.
 */
export const CAPABILITIES = {
  'company.manage': ['OWNER', 'ADMIN'],            // profile, settings, sending rules, domains, addresses, people
  'company.dashboard': ['OWNER', 'ADMIN'],         // company overview with people and limits
  'audit.view': ['OWNER', 'ADMIN'],
  'reports.company': ['OWNER', 'ADMIN', 'ANALYST'], // reports for every campaign in the company
  'reports.own': ['OWNER', 'ADMIN', 'CAMPAIGN_MANAGER', 'EDITOR', 'ANALYST'], // reports for campaigns you can work on
  'campaigns.viewAll': ['OWNER', 'ADMIN'],
  'campaigns.create': ['OWNER', 'ADMIN', 'CAMPAIGN_MANAGER', 'EDITOR'],
  'campaigns.audience': ['OWNER', 'ADMIN', 'CAMPAIGN_MANAGER'], // choose recipients and sender address
  'campaigns.send': ['OWNER', 'ADMIN', 'CAMPAIGN_MANAGER'],     // ask for approval, send, schedule, pause, resume, cancel
  'campaigns.approveAny': ['OWNER', 'ADMIN'],
  'contacts.use': ['OWNER', 'ADMIN', 'CAMPAIGN_MANAGER'],       // own contacts, imports and lists
  // D-C2 (final): nobody, not even the Owner, sees another member's private contacts or lists automatically.
  // Owners and Administrators get a read-only view only while that member shares (R-14), and every look is audited.
  'contacts.viewShared': ['OWNER', 'ADMIN'],
  'reports.export': ['OWNER', 'ADMIN', 'CAMPAIGN_MANAGER', 'ANALYST'], // D-C5: CSV export, within the person's report scope
} as const satisfies Record<string, readonly CompanyRole[]>;
export type CompanyCapability = keyof typeof CAPABILITIES;

export function companyRole(workspaceRole: string): CompanyRole {
  // Unknown values get the least access, never more.
  return (COMPANY_ROLES as readonly string[]).includes(workspaceRole) ? workspaceRole as CompanyRole : 'ANALYST';
}
export function roleCan(role: CompanyRole, capability: CompanyCapability) { return (CAPABILITIES[capability] as readonly string[]).includes(role); }

export type CompanyContext = {
  workspaceId: string;
  userId: string;
  role: CompanyRole;
  workspaceRole: string;
  isAdmin: boolean;
  isOwner: boolean;
  entitlement: Entitlement;
};


/** Refuses unless the module is on for this user (globally, or as a listed pilot user). */
export function requireModule(userId: string | null | undefined) { if (!companyModuleEnabledFor(userId)) throw new HttpException({ message: companyCopy.moduleDisabled, code: 'COMPANY_MODULE_DISABLED' }, 503); }

/** Loads the caller's active membership in a COMPANY workspace. Anything else looks like "not found",
 *  so the API never reveals whether a company exists to non-members. */
export async function companyContext(db: any, workspaceId: unknown, userId: string): Promise<CompanyContext> {
  requireModule(userId);
  if (typeof workspaceId !== 'string' || !/^[0-9a-f-]{36}$/i.test(workspaceId)) throw new HttpException({ message: companyCopy.companyNotFound }, 404);
  const membership = await db.membership.findUnique({ where: { workspaceId_userId: { workspaceId, userId } }, include: { workspace: { select: { kind: true } } } });
  if (!membership || membership.status !== 'ACTIVE' || membership.workspace?.kind !== 'COMPANY') throw new HttpException({ message: companyCopy.companyNotFound }, 404);
  const role = companyRole(membership.role);
  return { workspaceId, userId, role, workspaceRole: membership.role, isAdmin: role === 'OWNER' || role === 'ADMIN', isOwner: role === 'OWNER', entitlement: await resolveEntitlement(db, workspaceId) };
}

export function can(c: CompanyContext, capability: CompanyCapability) { return roleCan(c.role, capability); }
/** Refuses with a plain message naming what the person's role does not include. */
export function requireCapability(c: CompanyContext, capability: CompanyCapability) {
  if (!can(c, capability)) throw new HttpException({ message: companyCopy.roleCannot(capability), code: 'COMPANY_ROLE_NOT_ALLOWED' }, 403);
}
export function requireAdmin(c: CompanyContext) { if (!c.isAdmin) throw new HttpException({ message: companyCopy.adminOnly, code: 'COMPANY_ADMIN_REQUIRED' }, 403); }
export function requireOwner(c: CompanyContext) { if (!c.isOwner) throw new HttpException({ message: companyCopy.ownerOnly, code: 'COMPANY_OWNER_REQUIRED' }, 403); }
export function requireCompanyFeature(c: CompanyContext, feature: CompanyFeature) { requireFeature(c.entitlement, feature); }

// Visibility helpers. Every employee-facing query must go through one of these.
/** Campaigns: admins see all; employees see their own and those assigned to them. */
export function campaignVisibility(c: CompanyContext) {
  if (can(c, 'campaigns.viewAll')) return { workspaceId: c.workspaceId };
  return { workspaceId: c.workspaceId, OR: [{ ownerUserId: c.userId }, { assignments: { some: { userId: c.userId, removedAt: null } } }] };
}
/** Recipient lists: everyone sees their own lists and lists shared with the company. R-14: admins also see the
 *  private lists of members who explicitly share their contacts (`sharedOwners`), never anyone else's. */
export function listVisibility(c: CompanyContext, sharedOwners: string[] = []) {
  const base = [{ ownerUserId: c.userId }, { visibility: 'COMPANY', ownerUserId: { not: null } }];
  if (can(c, 'contacts.viewShared') && sharedOwners.length) base.push({ ownerUserId: { in: sharedOwners } } as any);
  return { workspaceId: c.workspaceId, OR: base };
}
/** Sender addresses: admins see all; employees see only addresses granted to them. */
export function identityVisibility(c: CompanyContext) {
  if (c.isAdmin) return { workspaceId: c.workspaceId };
  return { workspaceId: c.workspaceId, grants: { some: { userId: c.userId, revokedAt: null } } };
}
