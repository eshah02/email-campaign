// Company Campaign Sending: the sending engine's company rule (Phase A5). Called from
// SendingService.problems() and reserve() at every dispatch step, so a change in permissions,
// membership, access or limits stops the next message, not only the next campaign.
//
// Only COMPANY workspaces are affected; for every other workspace these functions return the
// neutral result after one lookup, and the existing individual-workspace rules apply unchanged.
//
// Who may dispatch: an active Owner or Admin, or an active employee (EDITOR) with `canSend`.
// Who may approve:  an active Owner or Admin, or the employee themselves when they have
//                   `canSend` and `requiresApproval = false` and approve their own request.
// Access:           the company must hold the `company.sending` feature (preview or plan).
// Privacy:          the frozen list must be limited to one member's private contacts.
// Limits:           employee daily and 30-day limits, company daily and 30-day limits
//                   (each capped by the access limit). Admins have no personal limit.
import { companyModuleEnabled, resolveEntitlement } from '../company/entitlement';

type Tx = any;
export const DAY_MS = 86_400_000;
export const MONTH_MS = 30 * DAY_MS;
export type CompanyBucket = { key: string; max: number; ms: number; code: string };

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
  if (member?.role === 'EDITOR') {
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

/** Whether a company campaign owned by `campaignOwner` may draw from list `segmentId`, frozen with the
 *  owner rule `owner = listOwner`. Used by the engine at every dispatch step and by the campaign editor. */
export async function companyListAllowed(tx: Tx, workspaceId: string, segmentId: unknown, listOwner: string, campaignOwner: string | null | undefined) {
  if (typeof segmentId !== 'string' || !segmentId) return false;
  const seg = await tx.segment.findFirst({ where: { id: segmentId, workspaceId }, select: { ownerUserId: true, visibility: true } });
  if (!seg || seg.ownerUserId !== listOwner) return false;
  if (campaignOwner && listOwner === campaignOwner) return true;
  if (seg.visibility !== 'COMPANY') return false;
  const m = await tx.membership.findUnique({ where: { workspaceId_userId: { workspaceId, userId: listOwner } } });
  return !!m && m.status === 'ACTIVE' && (m.role === 'OWNER' || m.role === 'ADMIN');
}

/** Company dispatch rule for one dispatch step. `company` is false for individual workspaces. */
export async function companyDispatchRule(tx: Tx, job: any, checkQuota = true): Promise<{ company: boolean; actorCanSend: boolean; approverAllowed: boolean; errors: string[] }> {
  if (!await isCompanyWorkspace(tx, job.workspaceId)) return { company: false, actorCanSend: false, approverAllowed: false, errors: [] };
  const w = job.workspaceId, errors: string[] = [];
  const entitlement = await resolveEntitlement(tx, w);
  if (!entitlement.active || !entitlement.features.includes('company.sending')) errors.push('COMPANY_PLAN_REQUIRED');
  // Turning the module off must stop company sending too, including jobs already armed or running.
  if (!companyModuleEnabled()) errors.push('COMPANY_MODULE_DISABLED');
  // Privacy: a company send may only draw from one member's private contacts (never the whole company).
  if (job.snapshot) {
    const listOwner = companyListOwner(job.snapshot.audienceFilter);
    if (!listOwner) errors.push('COMPANY_LIST_UNSCOPED');
    // Phase B: the list must still belong to the frozen owner, and be either the campaign owner's own
    // list or a list an active admin shares with the company. Stops an admin sending to an employee's
    // private list, a list unshared or moved after approval, and lists of a demoted or removed admin.
    else if (!await companyListAllowed(tx, w, job.snapshot.segmentId, listOwner, job.campaign?.ownerUserId)) errors.push('COMPANY_LIST_NOT_ALLOWED');
    // Phase B (O1): contacts were moved to the list owner after this campaign was approved. Until its
    // recipients are fixed (preparation finished), the campaign must be checked and approved again.
    else if (!job.preparedAt) {
      const seg = await tx.segment.findFirst({ where: { id: job.snapshot.segmentId, workspaceId: w }, select: { audienceChangedAt: true } });
      const approvedAt = job.approval?.reviewedAt ?? job.approval?.createdAt ?? null;
      if (seg?.audienceChangedAt && (!approvedAt || new Date(approvedAt) <= seg.audienceChangedAt)) errors.push('COMPANY_AUDIENCE_CHANGED');
    }
  }
  const actor = await settingsFor(tx, w, job.actorUserId);
  // Phase B: a schedule armed earlier fires only while the person who armed it may still schedule.
  if (job.campaign?.status === 'SCHEDULED' && job.actorUserId) {
    const m = await tx.membership.findUnique({ where: { workspaceId_userId: { workspaceId: w, userId: job.actorUserId } } });
    if (m?.role === 'EDITOR' && !actor?.canSchedule) errors.push('COMPANY_SCHEDULE_NOT_ALLOWED');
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
