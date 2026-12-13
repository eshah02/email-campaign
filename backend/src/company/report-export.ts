import type { Response } from 'express';
import { DAY_MS } from '../sending/company-rules';
import { safeCell } from '../analytics/metrics';
import { can, requireCapability, requireCompanyFeature, type CompanyContext } from './company-access';
import { CAMPAIGN_STATUS_TEXT } from './campaigns.service';
import { companyCopy } from './copy';
import { bad, uuid } from './validate';

// D-C5: CSV report export. Same scope as the on-screen reports (company-wide for the Owner, Administrators and
// Analysts; campaigns the person owns or was added to for Campaign Managers). Editors have no export.
// Numbers only: no contact, recipient or email address is ever written, whatever the person's role.

export const EXPORT_TYPES = ['campaigns', 'people', 'campaign'] as const;
export type ExportType = typeof EXPORT_TYPES[number];
const JOB_STATES = ['SENDING', 'COMPLETED', 'PAUSED', 'CANCELLED', 'FAILED', 'QUEUED', 'RUNNING'];
const BATCH = 200;

/** One CSV field: spreadsheet formulas neutralised, always quoted, quotes doubled. Empty values stay empty. */
export function csvField(value: unknown): string {
  if (value === null || value === undefined) return '""';
  const text = value instanceof Date ? value.toISOString() : String(value);
  return '"' + safeCell(text).replaceAll('"', '""') + '"';
}
export const csvLine = (values: unknown[]) => values.map(csvField).join(',') + '\r\n';
const rate = (part: number, whole: number) => whole ? (Math.round((part / whole) * 1000) / 10).toFixed(1) : '';

type Plan = { type: ExportType; days: number; since: Date; company: boolean; campaignId: string | null; where: any; filename: string };

/** Checks everything and works out the scope before a single byte is written, so refusals are plain errors. */
export async function planExport(db: any, c: CompanyContext, q: Record<string, string>): Promise<Plan> {
  requireCapability(c, 'reports.export');
  requireCompanyFeature(c, 'company.reports');
  const type = (q.type || 'campaigns') as ExportType;
  if (!(EXPORT_TYPES as readonly string[]).includes(type)) bad(companyCopy.exportTypeInvalid, 400, 'EXPORT_TYPE_INVALID');
  const days = q.days === '7' ? 7 : q.days === '90' ? 90 : q.days === '365' ? 365 : 30;
  const since = new Date(Date.now() - days * DAY_MS);
  const company = can(c, 'reports.company');
  const mine = { OR: [{ ownerUserId: c.userId }, { assignments: { some: { userId: c.userId, removedAt: null } } }] };
  let campaignId: string | null = null;
  if (type === 'campaign') {
    campaignId = uuid(q.campaignId, companyCopy.campaignNotFound, 404);
    // The same rule as the reports screen: outside your scope (or another company) is simply "not found".
    const found = await db.campaign.findFirst({ where: { id: campaignId, workspaceId: c.workspaceId, ...(company ? {} : mine) }, select: { id: true } });
    if (!found) bad(companyCopy.campaignNotFound, 404);
  }
  const where = { workspaceId: c.workspaceId, dispatchScope: 'CAMPAIGN', state: { in: JOB_STATES }, ...(campaignId ? { campaignId } : { createdAt: { gte: since } }), ...(company ? {} : { campaign: mine }) };
  const stamp = new Date().toISOString().slice(0, 10);
  return { type, days, since, company, campaignId, where, filename: `company-report-${type}-${stamp}.csv` };
}

async function* deliveries(db: any, plan: Plan) {
  let cursor: string | undefined;
  for (;;) {
    const jobs = await db.campaignSendJob.findMany({ where: plan.where, orderBy: { id: 'asc' }, take: BATCH, ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}),
      select: { id: true, state: true, createdAt: true, actorUserId: true, campaign: { select: { id: true, name: true, status: true, ownerUserId: true } } } });
    if (!jobs.length) return;
    cursor = jobs[jobs.length - 1].id;
    const ids = jobs.map((j: any) => j.id), w = plan.where.workspaceId;
    const count = (extra: any) => db.campaignRecipient.groupBy({ by: ['jobId'], where: { workspaceId: w, jobId: { in: ids }, ...extra }, _count: { _all: true } });
    const [total, accepted, delivered, bounced, complained, unsubscribed] = await Promise.all([count({}), count({ acceptedAt: { not: null } }), count({ deliveredAt: { not: null } }), count({ bouncedAt: { not: null } }), count({ complainedAt: { not: null } }), count({ unsubscribedAt: { not: null } })]);
    // Engagement where tracking recorded it: event counts per campaign, never who opened or clicked.
    const engagement = await db.analyticsEvent.groupBy({ by: ['campaignId', 'eventType'], where: { workspaceId: w, campaignId: { in: [...new Set(jobs.map((j: any) => j.campaign.id))] }, eventType: { in: ['OPENED', 'CLICKED'] } }, _count: { _all: true } });
    const n = (rows: any[], id: string) => rows.find(r => r.jobId === id)?._count._all || 0;
    const e = (campaign: string, type: string) => engagement.find((r: any) => r.campaignId === campaign && r.eventType === type)?._count._all || 0;
    const userIds = [...new Set(jobs.flatMap((j: any) => [j.actorUserId, j.campaign.ownerUserId]).filter(Boolean))];
    const users = await db.user.findMany({ where: { id: { in: userIds } }, select: { id: true, displayName: true } });
    // Reports never contain email addresses, not even a member's own account address.
    const name = (id: string | null) => { const u = users.find((x: any) => x.id === id); return u ? (u.displayName || 'Member without a name') : 'A former member'; };
    for (const j of jobs) yield {
      campaignId: j.campaign.id, campaign: j.campaign.name, campaignStatus: CAMPAIGN_STATUS_TEXT[j.campaign.status] || j.campaign.status,
      owner: name(j.campaign.ownerUserId), sentBy: name(j.actorUserId), sentById: j.actorUserId as string, startedAt: j.createdAt, deliveryState: j.state,
      recipients: n(total, j.id), accepted: n(accepted, j.id), delivered: n(delivered, j.id), bounced: n(bounced, j.id),
      complaints: n(complained, j.id), unsubscribed: n(unsubscribed, j.id), opens: e(j.campaign.id, 'OPENED'), clicks: e(j.campaign.id, 'CLICKED'),
    };
  }
}

const CAMPAIGN_HEADER = ['Campaign', 'Campaign ID', 'Campaign status', 'Owner', 'Sent by', 'Started (UTC)', 'Delivery state', 'Recipients', 'Accepted', 'Delivered', 'Bounced', 'Complaints', 'Unsubscribed', 'Delivery rate (%)', 'Open events (where tracked)', 'Click events (where tracked)'];

/** Writes the CSV in batches. Returns the number of data rows written. */
export async function writeExport(db: any, plan: Plan, res: Response): Promise<number> {
  res.status(200);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${plan.filename}"`);
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.write('﻿');
  let rows = 0;
  if (plan.type === 'people') {
    res.write(csvLine(['Person', 'Deliveries started', 'Recipients', 'Delivered', 'Bounced', 'Complaints', 'Unsubscribed', 'Delivery rate (%)']));
    const people = new Map<string, any>();
    for await (const d of deliveries(db, plan)) {
      const p = people.get(d.sentById) || { name: d.sentBy, deliveries: 0, recipients: 0, delivered: 0, bounced: 0, complaints: 0, unsubscribed: 0 };
      p.deliveries++; for (const k of ['recipients', 'delivered', 'bounced', 'complaints', 'unsubscribed'] as const) p[k] += d[k];
      people.set(d.sentById, p);
    }
    for (const p of [...people.values()].sort((a, b) => b.recipients - a.recipients)) { res.write(csvLine([p.name, p.deliveries, p.recipients, p.delivered, p.bounced, p.complaints, p.unsubscribed, rate(p.delivered, p.recipients)])); rows++; }
  } else {
    res.write(csvLine(CAMPAIGN_HEADER));
    for await (const d of deliveries(db, plan)) {
      res.write(csvLine([d.campaign, d.campaignId, d.campaignStatus, d.owner, d.sentBy, d.startedAt, d.deliveryState, d.recipients, d.accepted, d.delivered, d.bounced, d.complaints, d.unsubscribed, rate(d.delivered, d.recipients), d.opens, d.clicks]));
      rows++;
    }
  }
  res.end();
  return rows;
}
