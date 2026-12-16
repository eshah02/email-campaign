// Company Campaign Sending: the sending engine's company rule (Phase A5). Called from
// SendingService.problems() and reserve() at every dispatch step, so a change in permissions,
// membership, access or limits stops the next message, not only the next campaign.
//
// Only COMPANY workspaces are affected; for every other workspace these functions return the
// neutral result after one lookup, and the existing individual-workspace rules apply unchanged.
//
// Who may dispatch: an active Owner or Admin, or an active Campaign Manager with `canSend` (Phase C).
//                   Editors and Analysts never dispatch, whatever their settings say.
// Who may approve:  an active Owner or Admin, or a Campaign Manager when they have `canSend` and
//                   `requiresApproval = false` and approve their own request.
// Access:           the company must hold the `company.sending` feature (preview or plan).
// Privacy:          the frozen list must be limited to one member's private contacts.
// Limits:           employee daily and 30-day limits, company daily and 30-day limits
//                   (each capped by the access limit). Admins have no personal limit.
import { companyModuleEnabledForWorkspace, resolveEntitlement } from '../company/entitlement';

type Tx = any;
export const DAY_MS = 86_400_000;
export const MONTH_MS = 30 * DAY_MS;
export type CompanyBucket = { key: string; max: number; ms: number; code: string };

const COMPANY_ADMIN_ROLES = ['OWNER', 'ADMIN'];
/** Phase C: whether a company member may dispatch (or approve) given their role and per-person settings.
 *  The engine's general operator list is NOT used for company workspaces: there a Campaign Manager is
 *  governed by their company settings, and Editors and Analysts never send. */
export function companyMayDispatch(role: string | null | undefined, settingsAllow: boolean) {
  return !!role && (COMPANY_ADMIN_ROLES.includes(role) || (role === 'CAMPAIGN_MANAGER' && settingsAllow));
}

const min = (...v: (number | null | undefined)[]) => { const n = v.filter((x): x is number => typeof x === 'number'); return n.length ? Math.min(...n) : null; };

export async function isCompanyWorkspace(tx: Tx, workspaceId: string) {
  return (await tx.workspace.findUnique({ where: { id: workspaceId }, select: { kind: true } }))?.kind === 'COMPANY';
}

async function settingsFor(tx: Tx, workspaceId: string, userId: string | null | undefined) {
  if (!userId) return null;
  return tx.companyMemberSettings.findUnique({ where: { workspaceId_userId: { workspaceId, userId } } });
}

/** The company limit buckets that apply to a dispatch (keys share the engine's `delivery:` bucket table). */
export async function companyBuckets(tx: Tx, job: { workspaceId: string; actorUserId: string }): Promise<CompanyBucket[]> {
  if (!await isCompanyWorkspace(tx, job.workspaceId)) return [];
  const w = job.workspaceId;
  const [entitlement, policy, member] = await Promise.all([
    resolveEntitlement(tx, w),
    tx.companySendingPolicy.findUnique({ where: { workspaceId: w } }),
    tx.membership.findUnique({ where: { workspaceId_userId: { workspaceId: w, userId: job.actorUserId } } }),
  ]);
  const buckets: CompanyBucket[] = [];
  const companyDay = min(policy?.companyDailyLimit, entitlement.dailySendLimit);
  const companyMonth = min(policy?.companyMonthlyLimit, entitlement.monthlySendLimit);
  if (companyDay !== null) buckets.push({ key: 'company-day:' + w, max: companyDay, ms: DAY_MS, code: 'COMPANY_DAILY_LIMIT_REACHED' });
  if (companyMonth !== null) buckets.push({ key: 'company-month:' + w, max: companyMonth, ms: MONTH_MS, code: 'COMPANY_MONTHLY_LIMIT_REACHED' });
  if (member?.role === 'CAMPAIGN_MANAGER') {
    const s = await settingsFor(tx, w, job.actorUserId);
    if (s?.dailyQuota) buckets.push({ key: `company-member-day:${w}:${job.actorUserId}`, max: s.dailyQuota, ms: DAY_MS, code: 'EMPLOYEE_DAILY_LIMIT_REACHED' });
    if (s?.monthlyQuota) buckets.push({ key: `company-member-month:${w}:${job.actorUserId}`, max: s.monthlyQuota, ms: MONTH_MS, code: 'EMPLOYEE_MONTHLY_LIMIT_REACHED' });
  }
  return buckets;
}

/** Messages still allowed today/this period for this dispatch, or null when no company limit applies. */
export async function companyRoom(tx: Tx, job: { workspaceId: string; actorUserId: string }, now = new Date()) {
  const buckets = await companyBuckets(tx, job);
  if (!buckets.length) return null;
  let room = Infinity, code = '';
  for (const b of buckets) {
    const row = await tx.sendRateBucket.findUnique({ where: { key: 'delivery:' + b.key } });
    const left = Math.max(0, b.max - (row && row.resetAt > now ? row.count : 0));
    if (left < room) { room = left; code = b.code; }
  }
  return { room, code };
}

/** The member whose private contacts a company list draws from, or null when the list is not limited
 *  to one member. Every company list is created as `AND [owner = <user id>, ...]`. */
export function companyListOwner(filter: any): string | null {
  const conditions = filter && typeof filter === 'object' && Array.isArray(filter.conditions) ? ((filter.logic ?? 'AND') === 'AND' ? filter.conditions : []) : [filter];
  const rule = conditions.find((c: any) => c && c.field === 'owner' && c.operator === 'equals' && typeof c.value === 'string' && c.value);
  return rule ? rule.value : null;
}

/** F3: roles that may hold a campaign-use grant (the roles that can send). */
export const CAMPAIGN_USE_ROLES: ('OWNER' | 'ADMIN' | 'CAMPAIGN_MANAGER')[] = ['OWNER', 'ADMIN', 'CAMPAIGN_MANAGER'];
/** F3 (2026-12-14): whether `actor` holds an active, explicit campaign-use grant from `listOwner` for list `segmentId`.
 *  Sharing contacts (R-14) is read-only and never counts. Both people must still be active members and both must still
 *  hold a sending role (activation review D4: a list owner demoted to Editor or Analyst no longer authorizes anyone);
 *  a revoked grant counts from the next check on. */
export async function contactUseGranted(tx: Tx, workspaceId: string, listOwner: string, actor: string, segmentId: string) {
  const g = await tx.companyContactUseGrant.findFirst({ where: { workspaceId, ownerUserId: listOwner, granteeUserId: actor, segmentId, revokedAt: null }, select: { id: true } });
  if (!g) return null;
  const ms: any[] = await tx.membership.findMany({ where: { workspaceId, userId: { in: [listOwner, actor] } }, select: { userId: true, status: true, role: true } });
  const owner = ms.find(m => m.userId === listOwner), grantee = ms.find(m => m.userId === actor);
  const sends = (m: any) => m?.status === 'ACTIVE' && (CAMPAIGN_USE_ROLES as string[]).includes(m.role);
  return sends(owner) && sends(grantee) ? g.id as string : null;
}
/** R-14: the active members of a company who currently share their private contacts. */
export async function sharedContactOwners(tx: Tx, workspaceId: string): Promise<string[]> {
  const rows = await tx.companyMemberSettings.findMany({ where: { workspaceId, contactsShared: true, membership: { status: 'ACTIVE' } }, select: { userId: true } });
  return rows.map((r: any) => r.userId);
}

/** Whether a company campaign owned by `campaignOwner`, dispatched (or edited) by `actor`, may draw from list
 *  `segmentId`, frozen with the owner rule `owner = listOwner`. Used by the engine at every dispatch step and by
 *  the campaign editor.
 *  - A list an active admin shares with the company (company-managed contacts): any campaign.
 *  - A private list: only its owner's own campaigns (PB-1), and only dispatched by the owner, unless the owner
 *    explicitly authorized that person to use that list (F3 campaign-use grant) or (Phase C) the company Owner
 *    dispatches. Sharing contacts (R-14), being an Admin or a collaborator never grants access by itself. In both
 *    exceptions the approved version must have been saved by the list owner (M1). */
export async function companyListAccess(tx: Tx, workspaceId: string, segmentId: unknown, listOwner: string, campaignOwner: string | null | undefined, actor?: string | null, revisionAuthor?: string | null): Promise<'OK' | 'NOT_ALLOWED' | 'NOT_SHARED' | 'EDITED_BY_OTHER'> {
  if (typeof segmentId !== 'string' || !segmentId) return 'NOT_ALLOWED';
  const seg = await tx.segment.findFirst({ where: { id: segmentId, workspaceId }, select: { ownerUserId: true, visibility: true } });
  if (!seg || seg.ownerUserId !== listOwner) return 'NOT_ALLOWED';
  if (seg.visibility === 'COMPANY') {
    const m = await tx.membership.findUnique({ where: { workspaceId_userId: { workspaceId, userId: listOwner } } });
    if (m && m.status === 'ACTIVE' && (m.role === 'OWNER' || m.role === 'ADMIN')) return 'OK';
  }
  if (!campaignOwner || listOwner !== campaignOwner) return 'NOT_ALLOWED';
  if (!actor || actor === listOwner) return 'OK';
  // F3: an explicit, revocable grant from the list owner for this list and this person (never sharing alone).
  if (await contactUseGranted(tx, workspaceId, listOwner, actor, segmentId)) {
    if (revisionAuthor !== undefined && revisionAuthor !== listOwner) return 'EDITED_BY_OTHER';
    return 'OK';
  }
  // Section 5 / D-C2: the Owner may send a member's own campaign to that member's own list without the member
  // sharing, but never sees the list's contacts. Still never another person's campaign (rule above).
  const a = await tx.membership.findUnique({ where: { workspaceId_userId: { workspaceId, userId: actor } } });
  if (a?.status !== 'ACTIVE' || a.role !== 'OWNER') return 'NOT_SHARED';
  // Security audit F6: only for a member who is still active (a suspended member's lists wait for them).
  const lo = await tx.membership.findUnique({ where: { workspaceId_userId: { workspaceId, userId: listOwner } } });
  if (lo?.status !== 'ACTIVE') return 'NOT_SHARED';
  // Security review M1: the Owner sends the member's campaign exactly as the member saved it. If anyone else
  // saved the approved version (for example changed the reply-to address or a link), the Owner could learn the
  // private contacts from replies or clicks, so this path is refused. Checked when the revision is known.
  if (revisionAuthor !== undefined && revisionAuthor !== listOwner) return 'EDITED_BY_OTHER';
  return 'OK';
}
export async function companyListAllowed(tx: Tx, workspaceId: string, segmentId: unknown, listOwner: string, campaignOwner: string | null | undefined, actor?: string | null) {
  return await companyListAccess(tx, workspaceId, segmentId, listOwner, campaignOwner, actor) === 'OK';
}

/** Company dispatch rule for one dispatch step. `company` is false for individual workspaces. */
export async function companyDispatchRule(tx: Tx, job: any, checkQuota = true): Promise<{ company: boolean; actorCanSend: boolean; approverAllowed: boolean; errors: string[] }> {
  if (!await isCompanyWorkspace(tx, job.workspaceId)) return { company: false, actorCanSend: false, approverAllowed: false, errors: [] };
  const w = job.workspaceId, errors: string[] = [];
  const entitlement = await resolveEntitlement(tx, w);
  if (!entitlement.active || !entitlement.features.includes('company.sending')) errors.push('COMPANY_PLAN_REQUIRED');
  // Turning the module off must stop company sending too, including jobs already armed or running.
  if (!await companyModuleEnabledForWorkspace(tx, w, job.actorUserId ?? null)) errors.push('COMPANY_MODULE_DISABLED');
  // Privacy: a company send may only draw from one member's private contacts (never the whole company).
  if (job.snapshot) {
    const listOwner = companyListOwner(job.snapshot.audienceFilter);
    if (!listOwner) errors.push('COMPANY_LIST_UNSCOPED');
    // Phase B: the list must still belong to the frozen owner, and be either the campaign owner's own
    // list or a list an active admin shares with the company. Stops an admin sending to an employee's
    // private list, a list unshared or moved after approval, and lists of a demoted or removed admin.
    else {
      const access = await companyListAccess(tx, w, job.snapshot.segmentId, listOwner, job.campaign?.ownerUserId, job.actorUserId, job.revision?.actorUserId ?? null);
      if (access === 'NOT_ALLOWED') errors.push('COMPANY_LIST_NOT_ALLOWED');
      else if (access === 'NOT_SHARED') errors.push('COMPANY_PRIVATE_CONTACTS_NOT_SHARED');
      else if (access === 'EDITED_BY_OTHER') errors.push('COMPANY_PRIVATE_SEND_EDITED');
      // Phase B (O1): contacts were moved to the list owner after this campaign was approved. Until its
      // recipients are fixed (preparation finished), the campaign must be checked and approved again.
      else if (!job.preparedAt) {
        const seg = await tx.segment.findFirst({ where: { id: job.snapshot.segmentId, workspaceId: w }, select: { audienceChangedAt: true } });
        const approvedAt = job.approval?.reviewedAt ?? job.approval?.createdAt ?? null;
        if (seg?.audienceChangedAt && (!approvedAt || new Date(approvedAt) <= seg.audienceChangedAt)) errors.push('COMPANY_AUDIENCE_CHANGED');
      }
    }
  }
  const actor = await settingsFor(tx, w, job.actorUserId);
  // Phase B: a schedule armed earlier fires only while the person who armed it may still schedule.
  if (job.campaign?.status === 'SCHEDULED' && job.actorUserId) {
    const m = await tx.membership.findUnique({ where: { workspaceId_userId: { workspaceId: w, userId: job.actorUserId } } });
    if (m && !COMPANY_ADMIN_ROLES.includes(m.role) && !(m.role === 'CAMPAIGN_MANAGER' && actor?.canSchedule)) errors.push('COMPANY_SCHEDULE_NOT_ALLOWED');
  }
  const actorCanSend = !!actor?.canSend;
  const reviewer = job.approval?.reviewedBy;
  const reviewerSettings = reviewer ? await settingsFor(tx, w, reviewer) : null;
  const approverAllowed = !!reviewerSettings && reviewerSettings.canSend && !reviewerSettings.requiresApproval && reviewer === job.approval?.requestedBy;
  if (checkQuota) {
    const now = new Date();
    for (const b of await companyBuckets(tx, job)) {
      const row = await tx.sendRateBucket.findUnique({ where: { key: 'delivery:' + b.key } });
      if (row && row.resetAt > now && row.count >= b.max && !errors.includes(b.code)) errors.push(b.code);
    }
  }
  return { company: true, actorCanSend, approverAllowed, errors };
}
