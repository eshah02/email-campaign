import { consentWhere } from '../audience/audience.service';
import { Injectable } from '@nestjs/common';
import { Database } from '../database';
import { SendingSetupService } from '../sending/sending-setup.service';
import { DAY_MS } from '../sending/company-rules';
import { simpleStatus, usableStatus } from './domain-catalogue';
import { ACTIVITY_TEXT, describe } from './activity';
import { addressStatus } from './addresses.service';
import { SETTINGS_ROLES, can, requireAdmin, requireCapability, requireCompanyFeature, type CompanyContext } from './company-access';
import { CAMPAIGN_STATUS_TEXT } from './campaigns.service';
import { bad } from './validate';
import { companyCopy } from './copy';

const SENT_STATES = ['SENDING', 'COMPLETED', 'PAUSED', 'CANCELLED', 'FAILED'];
const min = (...v: (number | null | undefined)[]) => { const n = v.filter((x): x is number => typeof x === 'number'); return n.length ? Math.min(...n) : null; };

/** Plain names for technical (engine) audit actions in the full audit log. */
export function technicalText(action: string) {
  const words = action.replace(/^company\./, '').replace(/[._-]+/g, ' ').trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) + '.' : 'System event.';
}

// Admin overview, reports and the audit viewer (A6). Admin only; reports need company.reports.
@Injectable()
export class CompanyInsightsService {
  constructor(private readonly db: Database, private readonly setup: SendingSetupService) {}

  private async usage(workspaceId: string, key: string) {
    const row = await this.db.sendRateBucket.findUnique({ where: { key: 'delivery:' + key } });
    return row && row.resetAt > new Date() ? { used: row.count, resetsAt: row.resetAt } : { used: 0, resetsAt: null };
  }

  async overview(c: CompanyContext) {
    requireAdmin(c);
    const w = c.workspaceId;
    const [members, invitations, domains, senders, campaigns, waiting, policy, settings] = await Promise.all([
      this.db.membership.findMany({ where: { workspaceId: w }, include: { user: { select: { email: true, displayName: true } }, companySettings: true } }),
      this.db.invitation.count({ where: { workspaceId: w, acceptedAt: null, expiresAt: { gt: new Date() } } }),
      this.setup.domains(w),
      this.db.senderAddress.findMany({ where: { workspaceId: w } }),
      this.db.campaign.groupBy({ by: ['status'], where: { workspaceId: w, deletedAt: null }, _count: { _all: true } }),
      this.db.campaign.count({ where: { workspaceId: w, deletedAt: null, status: { in: ['IN_REVIEW', 'PENDING_APPROVAL'] } } }),
      this.db.companySendingPolicy.findUnique({ where: { workspaceId: w } }),
      this.setup.settings(w),
    ]);
    // D-C6: only contacts that belong to current members count; locked contacts of removed members never do.
    const [contactTotal, doNotEmail] = await Promise.all([this.db.contact.count({ where: { workspaceId: w, ownerKey: { in: members.map((m: any) => m.userId) } } }), this.db.suppression.count({ where: { workspaceId: w } })]);
    const connected = domains.filter((d: any) => usableStatus(simpleStatus({ disabled: !!d.disabledAt, stage: d.setup?.stage || 'NEEDS_ACTION', domainAuthenticated: !!d.setup?.domainAuthenticated, lastCheckedAt: d.lastCheckedAt }))).length;
    const ready = senders.filter((s: any) => addressStatus(s) === 'READY').length;
    // People with per-person sending settings (Campaign Managers); everyone else is counted in `people`.
    const employees = members.filter((m: any) => (SETTINGS_ROLES as readonly string[]).includes(m.role));
    const [day, month] = await Promise.all([this.usage(w, 'company-day:' + w), this.usage(w, 'company-month:' + w)]);
    const people = await Promise.all(employees.map(async (m: any) => {
      const [d, mo] = await Promise.all([this.usage(w, `company-member-day:${w}:${m.userId}`), this.usage(w, `company-member-month:${w}:${m.userId}`)]);
      return { userId: m.userId, name: m.user.displayName || m.user.email, status: m.status, canSend: !!m.companySettings?.canSend, today: d.used, dailyLimit: m.companySettings?.dailyQuota ?? null, period: mo.used, monthlyLimit: m.companySettings?.monthlyQuota ?? null };
    }));
    const checklist = [
      { key: 'company', done: true },
      { key: 'domain', done: connected > 0 },
      { key: 'allowed', done: !!settings.smtpEnabled },
      { key: 'approved', done: !!settings.platformApproved },
      { key: 'address', done: ready > 0 },
      { key: 'people', done: members.length > 1 || invitations > 0 },
    ];
    return {
      checklist,
      counts: { contacts: contactTotal, doNotEmail, people: members.length, active: members.filter((m: any) => m.status === 'ACTIVE').length, suspended: members.filter((m: any) => m.status === 'SUSPENDED').length, invitations, domains: domains.filter((d: any) => !d.disabledAt).length, connectedDomains: connected, addresses: senders.filter((s: any) => !s.disabledAt).length, readyAddresses: ready, waitingApprovals: waiting },
      campaigns: campaigns.map((g: any) => ({ status: g.status, statusText: CAMPAIGN_STATUS_TEXT[g.status] || g.status, count: g._count._all })),
      sending: {
        paused: !!(settings.platformSuspended || settings.suspended),
        today: { used: day.used, limit: min(policy?.companyDailyLimit, c.entitlement.dailySendLimit), resetsAt: day.resetsAt },
        period: { used: month.used, limit: min(policy?.companyMonthlyLimit, c.entitlement.monthlySendLimit), resetsAt: month.resetsAt },
        people,
      },
    };
  }

  /** The employee dashboard (any member): own permissions, addresses, campaigns and usage. */
  async me(c: CompanyContext) {
    const w = c.workspaceId;
    const [settings, grants, campaigns, policy] = await Promise.all([
      this.db.companyMemberSettings.findUnique({ where: { workspaceId_userId: { workspaceId: w, userId: c.userId } } }),
      this.db.senderAddress.findMany({ where: { workspaceId: w, disabledAt: null, grants: { some: { userId: c.userId, revokedAt: null } } } }),
      this.db.campaign.findMany({ where: { workspaceId: w, deletedAt: null, OR: [{ ownerUserId: c.userId }, { assignments: { some: { userId: c.userId, removedAt: null } } }] }, orderBy: { updatedAt: 'desc' }, take: 50, select: { id: true, name: true, status: true, updatedAt: true, ownerUserId: true } }),
      this.db.companySendingPolicy.findUnique({ where: { workspaceId: w } }),
    ]);
    const [day, month] = await Promise.all([this.usage(w, `company-member-day:${w}:${c.userId}`), this.usage(w, `company-member-month:${w}:${c.userId}`)]);
    const [contactTotal, contactsReachable] = await Promise.all([this.db.contact.count({ where: { workspaceId: w, ownerKey: c.userId } }), this.db.contact.count({ where: { ...consentWhere(w), ownerKey: c.userId } })]);
    // Editors and Analysts never send or add contacts, whatever is stored.
    const permissions = !can(c, 'campaigns.send') ? { canSend: false, requiresApproval: true, canSchedule: false, canImportRecipients: false, dailyQuota: null, monthlyQuota: null } : c.isAdmin ? { canSend: true, requiresApproval: false, canSchedule: true, canImportRecipients: true, dailyQuota: null, monthlyQuota: null } : settings ? { canSend: settings.canSend, requiresApproval: settings.requiresApproval, canSchedule: settings.canSchedule, canImportRecipients: settings.canImportRecipients, dailyQuota: settings.dailyQuota, monthlyQuota: settings.monthlyQuota } : { canSend: false, requiresApproval: true, canSchedule: false, canImportRecipients: false, dailyQuota: null, monthlyQuota: null };
    const pick = (statuses: string[]) => campaigns.filter((x: any) => statuses.includes(x.status)).map((x: any) => ({ id: x.id, name: x.name, status: x.status, statusText: CAMPAIGN_STATUS_TEXT[x.status] || x.status, mine: x.ownerUserId === c.userId }));
    return {
      role: c.role, permissions,
      contacts: { total: contactTotal, canReceive: contactsReachable },
      addresses: { total: grants.length, ready: grants.filter((s: any) => addressStatus(s) === 'READY').length },
      campaigns: { drafts: pick(['DRAFT']), changesRequested: pick(['CHANGES_REQUESTED']), waiting: pick(['IN_REVIEW', 'PENDING_APPROVAL']), approved: pick(['APPROVED', 'SCHEDULED']), total: campaigns.length },
      usage: { today: day.used, dailyLimit: permissions.dailyQuota, period: month.used, monthlyLimit: permissions.monthlyQuota, companyDailyLimit: min(policy?.companyDailyLimit, c.entitlement.dailySendLimit) },
      sendingIncluded: c.entitlement.active && c.entitlement.features.includes('company.sending'),
    };
  }

  /**
   * Delivery reports. Owners, Administrators and Analysts see every campaign in the company; Campaign Managers
   * and Editors see the campaigns they own or were added to (Phase C). Numbers only, never contacts.
   */
  async reports(c: CompanyContext, q: Record<string, string> = {}) {
    requireCapability(c, 'reports.own'); requireCompanyFeature(c, 'company.reports');
    const days = q.days === '7' ? 7 : q.days === '90' ? 90 : 30;
    const since = new Date(Date.now() - days * DAY_MS);
    const scope = can(c, 'reports.company') ? {} : { campaign: { OR: [{ ownerUserId: c.userId }, { assignments: { some: { userId: c.userId, removedAt: null } } }] } };
    const jobs = await this.db.campaignSendJob.findMany({ where: { workspaceId: c.workspaceId, dispatchScope: 'CAMPAIGN', createdAt: { gte: since }, state: { in: [...SENT_STATES, 'QUEUED', 'RUNNING'] }, ...scope }, include: { campaign: { select: { id: true, name: true, ownerUserId: true } } }, orderBy: { createdAt: 'desc' }, take: 200 });
    const ids = jobs.map((j: any) => j.id);
    const count = (extra: any) => this.db.campaignRecipient.groupBy({ by: ['jobId'], where: { workspaceId: c.workspaceId, jobId: { in: ids }, ...extra }, _count: { _all: true } });
    const [total, accepted, delivered, bounced, unsubscribed] = await Promise.all([count({}), count({ acceptedAt: { not: null } }), count({ deliveredAt: { not: null } }), count({ bouncedAt: { not: null } }), count({ unsubscribedAt: { not: null } })]);
    const n = (rows: any[], id: string) => rows.find(r => r.jobId === id)?._count._all || 0;
    const userIds = [...new Set(jobs.flatMap((j: any) => [j.actorUserId, j.campaign.ownerUserId]).filter(Boolean))] as string[];
    const users = await this.db.user.findMany({ where: { id: { in: userIds } }, select: { id: true, email: true, displayName: true } });
    const name = (id: string | null) => { const u = users.find((x: any) => x.id === id); return u ? (u.displayName || u.email) : 'A former member'; };
    const campaigns = jobs.map((j: any) => ({ campaignId: j.campaign.id, name: j.campaign.name, sentBy: name(j.actorUserId), owner: name(j.campaign.ownerUserId), startedAt: j.createdAt, state: j.state, recipients: n(total, j.id), accepted: n(accepted, j.id), delivered: n(delivered, j.id), bounced: n(bounced, j.id), unsubscribed: n(unsubscribed, j.id) }));
    const byPerson = new Map<string, any>();
    for (const r of campaigns) { const p = byPerson.get(r.sentBy) || { name: r.sentBy, campaigns: 0, recipients: 0, delivered: 0, bounced: 0, unsubscribed: 0 }; p.campaigns++; for (const k of ['recipients', 'delivered', 'bounced', 'unsubscribed'] as const) p[k] += r[k]; byPerson.set(r.sentBy, p); }
    const totals = campaigns.reduce((t: any, r: any) => { for (const k of ['recipients', 'accepted', 'delivered', 'bounced', 'unsubscribed'] as const) t[k] += r[k]; return t; }, { campaigns: campaigns.length, recipients: 0, accepted: 0, delivered: 0, bounced: 0, unsubscribed: 0 });
    return { days, scope: can(c, 'reports.company') ? 'company' : 'mine', totals, campaigns, people: [...byPerson.values()].sort((a, b) => b.recipients - a.recipients) };
  }

  /** Full audit log for admins: company events in plain sentences, engine events with a readable name. */
  async audit(c: CompanyContext, q: Record<string, string> = {}) {
    requireAdmin(c);
    const page = Math.max(1, Math.min(1000, Number(q.page) || 1));
    if (!Number.isSafeInteger(page)) bad(companyCopy.invalidRequest);
    const where: any = { workspaceId: c.workspaceId };
    if (q.person) { if (!/^[0-9a-f-]{36}$/i.test(q.person)) bad(companyCopy.invalidRequest); where.actorUserId = q.person; }
    if (q.kind === 'company') where.action = { in: Object.keys(ACTIVITY_TEXT) };
    // Date range: exact instants from the screen (the start of the person's local days), from inclusive, to exclusive.
    const instant = (v: unknown) => {
      if (v === undefined || v === '') return null;
      if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/.test(v) || Number.isNaN(Date.parse(v))) bad(companyCopy.auditDateInvalid);
      return new Date(v as string);
    };
    const from = instant(q.from), to = instant(q.to);
    if (from && to && from >= to) bad(companyCopy.auditDateOrder);
    if (from || to) where.createdAt = { ...(from ? { gte: from } : {}), ...(to ? { lt: to } : {}) };
    const [events, total] = await Promise.all([this.db.auditEvent.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], skip: (page - 1) * 50, take: 50 }), this.db.auditEvent.count({ where })]);
    const ids = [...new Set(events.flatMap((e: any) => [e.actorUserId, e.metadata?.userId, e.metadata?.reassignedTo]).filter((x: unknown) => typeof x === 'string'))] as string[];
    const senderIds = [...new Set(events.map((e: any) => e.metadata?.senderId).filter((x: unknown) => typeof x === 'string'))] as string[];
    const [users, senders] = await Promise.all([this.db.user.findMany({ where: { id: { in: ids } }, select: { id: true, email: true, displayName: true } }), this.db.senderAddress.findMany({ where: { workspaceId: c.workspaceId, id: { in: senderIds } }, select: { id: true, email: true } })]);
    const names = { person: (id: unknown) => { const u = users.find((x: any) => x.id === id); return u ? (u.displayName || u.email) : 'A former member'; }, address: (id: unknown) => senders.find((x: any) => x.id === id)?.email || 'a removed address' };
    return {
      page, pageSize: 50, total,
      items: events.map((e: any) => ({ id: e.id, at: e.createdAt, actor: e.actorUserId && !e.metadata?.platformAdministrator ? names.person(e.actorUserId) : 'EmailGenZ', text: describe(e, names) ?? technicalText(e.action), technical: !ACTIVITY_TEXT[e.action], action: e.action })),
    };
  }
}

