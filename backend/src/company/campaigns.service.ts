import { HttpException, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Database } from '../database';
import { AudienceService } from '../audience/audience.service';
import { CampaignService } from '../campaigns/campaign.service';
import { makeBlock, starterDocument } from '../campaigns/email-document';
import { SendingService } from '../sending/sending.service';
import { addressStatus } from './addresses.service';
import { companyListAccess, companyListAllowed, contactUseGranted, sharedContactOwners } from '../sending/company-rules';
import { compileRules } from '../audience/rules';
import { consentWhere } from '../audience/audience.service';
import { campaignVisibility, can, listVisibility, requireAdmin, requireCapability, requireCompanyFeature, type CompanyContext } from './company-access';
import { LIST_TAG_PREFIX, SUCCESSOR_ROLES, activeMemberOrGone, lockListNames, manualListTag, ownerListNameTaken, sharedListNameTaken } from './contact-lists';
import { CompanyService } from './company.service';
import { companyCopy, dispatchText } from './copy';
import { bad, body, uuid, version } from './validate';

type Visibility = 'PRIVATE' | 'COMPANY';
const ACTIONS = ['request-approval', 'approve', 'reject', 'schedule', 'unschedule', 'send', 'pause', 'resume', 'cancel', 'delete'] as const;
type Action = typeof ACTIONS[number];
const ACTIVE_JOBS = ['PREPARING', 'QUEUED', 'RUNNING', 'PAUSED'];

/** Plain-language status for company campaign screens. */
export const CAMPAIGN_STATUS_TEXT: Record<string, string> = {
  DRAFT: 'Draft', IN_REVIEW: 'Waiting for approval', PENDING_APPROVAL: 'Waiting for approval', CHANGES_REQUESTED: 'Changes requested',
  APPROVED: 'Approved, ready to send', SCHEDULED: 'Scheduled', READY_TO_SEND: 'Ready to send', SENDING: 'Sending', PAUSED: 'Paused',
  COMPLETED: 'Sent', CANCELLED: 'Cancelled', CANCELED: 'Cancelled', FAILED: 'Could not be sent',
};

/** The simple company editor: a heading and a message on top of the standard, validated email layout. */
export function companyDocument(heading: string, message: string) {
  const d = starterDocument(heading || 'A message from us');
  d.blocks = d.blocks.filter(b => b.id !== 'logo' && b.id !== 'cta');
  const intro = d.blocks.find(b => b.id === 'intro');
  if (intro) intro.text = message || ' ';
  else d.blocks.splice(1, 0, { ...makeBlock('paragraph', 'intro'), text: message || ' ' });
  return d;
}
function readDocument(doc: any) {
  const blocks: any[] = doc?.blocks || [];
  return { heading: blocks.find(b => b.id === 'title')?.text ?? '', message: blocks.find(b => b.id === 'intro')?.text?.trim() ?? '' };
}

/** Turns engine refusals into plain company language. */
function translate(e: unknown): never {
  if (e instanceof HttpException) {
    const r: any = e.getResponse(), m = String(r?.message || '');
    if (r?.code === 'DISPATCH_BLOCKED' && Array.isArray(r.errors)) {
      const reasons = [...new Set<string>(r.errors.map((x: any) => dispatchText(x.code)))];
      throw new HttpException({ message: `${companyCopy.sendBlocked} ${reasons.join(' ')}`, code: 'SEND_BLOCKED', reasons: r.errors.map((x: any) => ({ code: x.code, text: dispatchText(x.code) })) }, e.getStatus());
    }
    if (typeof r?.code === 'string' && /LIMIT_REACHED$/.test(r.code)) bad(companyCopy.allowanceExceeded, 409, r.code);
    const known: [RegExp, string, number?][] = [
      [/No consented, subscribed audience/, companyCopy.noAudience], [/Approve the current revision|valid approval for this revision/, companyCopy.needsApprovalFirst],
      [/Select a sender/, companyCopy.chooseSender], [/freeze audience rules/, companyCopy.chooseList], [/Sender identification, postal address/, companyCopy.senderDetailsMissing],
      [/dispatch job already exists|already has a dispatch job/, companyCopy.alreadySending], [/before archiving|cannot be archived/, companyCopy.cannotDeleteSent, 409], [/Campaign changed|changed\. Reload|Campaign version/i, companyCopy.campaignChanged, 409],
    ];
    for (const [re, text, status] of known) if (re.test(m)) bad(text, status ?? e.getStatus());
  }
  throw e;
}
async function engine<T>(fn: () => Promise<T>): Promise<T> { try { return await fn(); } catch (e) { translate(e); } }

// Company campaigns and recipient lists (A5). Every query goes through the company visibility helpers;
// the existing campaign, audience and sending engines do the work, so their safety rules all apply.
@Injectable()
export class CompanyCampaignsService {
  constructor(private readonly db: Database, private readonly campaigns: CampaignService, private readonly sending: SendingService, private readonly audience: AudienceService, private readonly company: CompanyService) {}

  private settings(c: CompanyContext) { return this.db.companyMemberSettings.findUnique({ where: { workspaceId_userId: { workspaceId: c.workspaceId, userId: c.userId } } }); }

  private viewWhere(c: CompanyContext): any {
    const own = campaignVisibility(c) as any;
    if (c.isAdmin) return { ...own, deletedAt: null };
    return { workspaceId: c.workspaceId, deletedAt: null, OR: [...own.OR, { visibility: 'COMPANY', ownerUserId: { not: null } }] };
  }

  private async find(c: CompanyContext, id: unknown) {
    const campaignId = uuid(id, companyCopy.campaignNotFound);
    const row = await this.db.campaign.findFirst({ where: { id: campaignId, ...this.viewWhere(c) }, include: { assignments: { where: { removedAt: null } } } });
    if (!row) bad(companyCopy.campaignNotFound, 404);
    return row;
  }

  /**
   * What this person may do with one campaign (Phase C roles). Owners and Administrators: every campaign.
   * Campaign Managers: their own and those they were added to, sending within their per-person settings.
   * Editors: the content of their own and assigned campaigns, never recipients, sender or sending.
   * Analysts: read only.
   */
  /** Whether the campaign's owner keeps private contacts (Owner, Admin, Campaign Manager), or is no longer here. */
  private async ownerHoldsContacts(c: CompanyContext, row: any) {
    if (!row.ownerUserId) return true;
    const m = await this.db.membership.findUnique({ where: { workspaceId_userId: { workspaceId: c.workspaceId, userId: row.ownerUserId } }, select: { role: true } });
    return !m || SUCCESSOR_ROLES.includes(m.role);
  }

  private rights(c: CompanyContext, row: any, settings: any, ownerHoldsContacts = true) {
    const mine = row.ownerUserId === c.userId;
    const collaborator = row.assignments?.some((a: any) => a.userId === c.userId);
    const works = c.isAdmin || ((mine || !!collaborator) && can(c, 'campaigns.create'));
    const managerSend = c.role === 'CAMPAIGN_MANAGER' && !!settings?.canSend;
    const canManage = c.isAdmin || (mine && can(c, 'campaigns.create'));
    return {
      canEdit: works, canManage, canDelete: canManage,
      canChooseAudience: works && can(c, 'campaigns.audience'),
      canChangeSender: works && can(c, 'campaigns.audience') && (mine || !ownerHoldsContacts),
      canRequestApproval: works && can(c, 'campaigns.send'),
      canApprove: c.isAdmin || (mine && managerSend && !settings?.requiresApproval),
      canSend: works && (c.isAdmin || managerSend),
      canSchedule: works && (c.isAdmin || (managerSend && !!settings?.canSchedule)),
      needsAdminApproval: can(c, 'campaigns.send') && !c.isAdmin && (!managerSend || !!settings?.requiresApproval),
    };
  }

  private async names(ids: (string | null)[]) {
    const users = await this.db.user.findMany({ where: { id: { in: ids.filter((x): x is string => !!x) } }, select: { id: true, email: true, displayName: true } });
    return (id: string | null) => { const u = users.find((x: any) => x.id === id); return u ? { userId: u.id, name: u.displayName || u.email } : null; };
  }

  async list(c: CompanyContext, q: Record<string, string> = {}) {
    const where = this.viewWhere(c);
    if (q.filter === 'mine') where.ownerUserId = c.userId;
    if (q.filter === 'waiting') where.status = { in: ['IN_REVIEW', 'PENDING_APPROVAL'] };
    const rows = await this.db.campaign.findMany({ where, orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }], take: 100, include: { assignments: { where: { removedAt: null } } } });
    const name = await this.names(rows.map((r: any) => r.ownerUserId));
    const settings = await this.settings(c);
    return { campaigns: rows.map((r: any) => ({ id: r.id, name: r.name, subject: r.subject, status: r.status, statusText: CAMPAIGN_STATUS_TEXT[r.status] || r.status, visibility: r.visibility, owner: name(r.ownerUserId), mine: r.ownerUserId === c.userId, updatedAt: r.updatedAt, scheduledAt: r.scheduledAt, canEdit: this.rights(c, r, settings).canEdit })) };
  }

  async create(c: CompanyContext, input: unknown) {
    requireCompanyFeature(c, 'company.access');
    requireCapability(c, 'campaigns.create');
    const b = body(input, ['name', 'visibility']);
    const visibility: Visibility = b.visibility === undefined ? (c.isAdmin ? 'COMPANY' : 'PRIVATE') : b.visibility;
    if (visibility !== 'PRIVATE' && visibility !== 'COMPANY') bad(companyCopy.visibilityInvalid);
    const profile = await this.db.companyProfile.findUnique({ where: { workspaceId: c.workspaceId } });
    // Phase C (O2): campaign, owner, visibility and the company record are written in one transaction, so a
    // failure never leaves an ownerless draft behind.
    const created: any = await engine(() => this.campaigns.create(c.workspaceId, c.userId, { name: typeof b.name === 'string' && b.name.trim() ? b.name.trim().slice(0, 200) : 'Untitled campaign', senderName: profile?.legalName || '', document: companyDocument('', '') },
      { ownerUserId: c.userId, visibility, within: (tx, campaignId) => this.company.audit(tx, c.workspaceId, c.userId, 'campaign.created', { campaignId, visibility }) }));
    return this.detail(c, created.id);
  }

  /**
   * Rendered preview for anyone who can see the campaign (same visibility rule as detail). It is rendered
   * with no contact, so no contact's data is ever shown here; personal fields such as {{first_name}} come
   * back blank (or with the campaign's fallback) and are listed in personalFields so the screen can say so.
   */
  async preview(c: CompanyContext, id: unknown) {
    const row = await this.find(c, id);
    const p: any = await engine(() => this.campaigns.preview(c.workspaceId, row.id, {}));
    return { subject: p.subject, preheader: p.preheader, senderName: p.senderName, senderEmail: p.senderEmail, html: p.html, plainText: p.plainText, personalFields: (p.missing as string[]).filter(f => f !== 'workspace_name') };
  }

  async detail(c: CompanyContext, id: unknown) {
    const row = await this.find(c, id);
    const full: any = await this.campaigns.get(c.workspaceId, row.id);
    const settings = await this.settings(c);
    const name = await this.names([row.ownerUserId, ...row.assignments.map((a: any) => a.userId)]);
    const [approvals, job, control, workspaceSending] = await Promise.all([
      this.db.campaignApproval.findMany({ where: { workspaceId: c.workspaceId, campaignId: row.id }, orderBy: { createdAt: 'desc' }, take: 10 }),
      this.db.campaignSendJob.findFirst({ where: { workspaceId: c.workspaceId, campaignId: row.id, dispatchScope: 'CAMPAIGN' }, orderBy: { createdAt: 'desc' }, select: { state: true, reason: true, total: true, dueAt: true } }),
      this.db.platformSendingControl.findUnique({ where: { id: 'global' }, select: { suspended: true } }),
      this.db.workspaceSendingSetting.findUnique({ where: { workspaceId: c.workspaceId }, select: { suspended: true } }),
    ]);
    // Staging readiness: while sending is suspended a schedule can be saved but not armed. The editor
    // says so instead of failing, and offers to confirm (arm) the saved schedule once sending resumes.
    // R-14: someone other than the list owner may send to a private list only while the owner shares their contacts.
    const seg = full.segmentId ? await this.db.segment.findFirst({ where: { id: full.segmentId, workspaceId: c.workspaceId }, select: { ownerUserId: true } }) : null;
    const listBlocked = !!seg?.ownerUserId && seg.ownerUserId !== c.userId && await companyListAccess(this.db, c.workspaceId, full.segmentId, seg.ownerUserId, row.ownerUserId, c.userId) === 'NOT_SHARED';
    const sendingPaused = process.env.CAMPAIGN_SENDING_SUSPENDED === 'true' || !!control?.suspended || !!workspaceSending?.suspended;
    const scheduleArmed = full.status === 'SCHEDULED' && !!job && ACTIVE_JOBS.includes(job.state);
    const scheduleOverdue = full.status === 'SCHEDULED' && !scheduleArmed && !!full.scheduledAt && new Date(full.scheduledAt) <= new Date();
    const people = await this.names(approvals.flatMap((a: any) => [a.requestedBy, a.reviewedBy]));
    // Phase B (O1): explain an approval cancelled because contacts were moved to the list owner.
    // D-C6-C: a campaign stopped because its list was locked says why, until someone chooses another list.
    const cancelledEvent = ['DRAFT', 'CANCELLED'].includes(full.status) ? await this.db.auditEvent.findFirst({ where: { workspaceId: c.workspaceId, action: 'company.campaign.approval_cancelled', metadata: { path: ['campaignId'], equals: row.id } }, orderBy: { createdAt: 'desc' }, select: { createdAt: true, metadata: true } }) : null;
    const lockedList = (cancelledEvent?.metadata as any)?.reason === 'contacts_locked';
    const notice = !cancelledEvent ? null
      : lockedList ? (full.segmentId ? null : companyCopy.listLockedNotice)
      : full.status === 'DRAFT' && !approvals.some((a: any) => a.createdAt > cancelledEvent.createdAt) ? companyCopy.approvalCancelledReassigned : null;
    return {
      notice,
      id: row.id, name: full.name, subject: full.subject, preheader: full.preheader, senderName: full.senderName, replyTo: full.replyTo,
      senderAddressId: full.senderAddressId, segmentId: full.segmentId, status: full.status, statusText: CAMPAIGN_STATUS_TEXT[full.status] || full.status,
      version: full.version, scheduledAt: full.scheduledAt, visibility: row.visibility, owner: name(row.ownerUserId), mine: row.ownerUserId === c.userId,
      ...readDocument(full.content?.document),
      collaborators: row.assignments.map((a: any) => name(a.userId)).filter(Boolean),
      approvals: approvals.map((a: any) => ({ status: a.status, requestedBy: people(a.requestedBy), reviewedBy: people(a.reviewedBy), comments: a.comments, createdAt: a.createdAt, reviewedAt: a.reviewedAt })),
      delivery: job ? { state: job.state, total: job.total } : null,
      sendingPaused, listBlocked, schedule: full.status === 'SCHEDULED' ? { armed: scheduleArmed, overdue: scheduleOverdue } : null,
      rights: this.rights(c, row, settings, await this.ownerHoldsContacts(c, row)),
    };
  }

  /** R-14: admins see other members' private lists only while those members share their contacts. */
  private async visibleLists(c: CompanyContext) { return listVisibility(c, c.isAdmin ? await sharedContactOwners(this.db, c.workspaceId) : []); }

  /** The addresses and lists this person can choose in the editor. */
  async options(c: CompanyContext) {
    // Editors and Analysts never choose recipients or a sender address.
    if (!can(c, 'campaigns.audience')) {
      const people = can(c, 'campaigns.create') ? await this.db.membership.findMany({ where: { workspaceId: c.workspaceId, status: 'ACTIVE', userId: { not: c.userId } }, include: { user: { select: { email: true, displayName: true } } } }) : [];
      return { addresses: [], lists: [], people: people.map((m: any) => ({ userId: m.userId, name: m.user.displayName || m.user.email })) };
    }
    const visible = await this.visibleLists(c);
    const [senders, lists, members] = await Promise.all([
      this.db.senderAddress.findMany({ where: c.isAdmin ? { workspaceId: c.workspaceId, disabledAt: null } : { workspaceId: c.workspaceId, disabledAt: null, grants: { some: { userId: c.userId, revokedAt: null } } }, orderBy: { email: 'asc' } }),
      this.db.segment.findMany({ where: visible as any, orderBy: { name: 'asc' } }),
      this.db.membership.findMany({ where: { workspaceId: c.workspaceId, status: 'ACTIVE' }, include: { user: { select: { email: true, displayName: true } } } }),
    ]);
    const myGrants = new Set((await this.db.senderGrant.findMany({ where: { workspaceId: c.workspaceId, userId: c.userId, revokedAt: null }, select: { senderAddressId: true } })).map((g: any) => g.senderAddressId));
    return {
      addresses: senders.filter((s: any) => addressStatus(s) === 'READY').map((s: any) => ({ id: s.id, email: s.email, displayName: s.displayName, mine: myGrants.has(s.id) })),
      // Only lists a campaign can use: your own, and lists an active admin shares with the company.
      lists: lists.filter((l: any) => l.ownerUserId === c.userId || (l.visibility === 'COMPANY' && members.some((m: any) => m.userId === l.ownerUserId && (m.role === 'OWNER' || m.role === 'ADMIN')))).map((l: any) => { const m = members.find((x: any) => x.userId === l.ownerUserId); return { id: l.id, name: l.name, mine: l.ownerUserId === c.userId, visibility: l.visibility, ownerName: m ? (m.user.displayName || m.user.email) : null }; }),
      people: members.filter((m: any) => m.userId !== c.userId).map((m: any) => ({ userId: m.userId, name: m.user.displayName || m.user.email })),
    };
  }

  async update(c: CompanyContext, id: unknown, input: unknown) {
    const row = await this.find(c, id);
    const settings = await this.settings(c);
    if (!this.rights(c, row, settings).canEdit) bad(companyCopy.campaignReadOnly, 403, 'CAMPAIGN_READ_ONLY');
    const b = body(input, ['name', 'subject', 'preheader', 'senderName', 'replyTo', 'senderAddressId', 'segmentId', 'heading', 'message', 'version']);
    // Phase C: Editors prepare the message only. Sending an unchanged value back is fine; changing it is not.
    const changes = (value: unknown, current: unknown) => value !== undefined && ((value || null) !== (current || null));
    // Security review M3: the sender name and reply-to address decide who the email appears to come from and where
    // replies go, so they count as sender settings too.
    if (!this.rights(c, row, settings).canChooseAudience && (changes(b.segmentId, row.segmentId) || changes(b.senderAddressId, row.senderAddressId) || changes(b.senderName, row.senderName) || changes(b.replyTo, row.replyTo))) bad(companyCopy.editorContentOnly, 403, 'COMPANY_ROLE_NOT_ALLOWED');
    // Security audit F1/F2 (2026-12-13): only the campaign's owner decides who it appears to come from and where
    // replies go. Otherwise the Owner, an Admin or a collaborator could set their own reply-to (or a sender
    // mailbox they read) on a member's campaign and receive the replies of the member's private contacts,
    // whoever presses Send later. Sending an unchanged value back is fine. An Editor's campaign is the exception:
    // Editors hold no contacts, so it can only go to lists an Administrator shared with the company, and the
    // Phase C workflow (an Administrator or Campaign Manager finishes it) stays.
    if (row.ownerUserId !== c.userId && await this.ownerHoldsContacts(c, row) && (changes(b.senderAddressId, row.senderAddressId) || changes(b.senderName, row.senderName) || changes(b.replyTo, row.replyTo))) bad(companyCopy.senderOwnerOnly, 403, 'COMPANY_SENDER_OWNER_ONLY');
    // Activation review D2: which settings changed (names only, never values), for the company audit log.
    const changed: string[] = (['name', 'subject', 'preheader', 'senderName', 'replyTo', 'senderAddressId', 'segmentId'] as const).filter(k => changes(b[k], (row as any)[k]));
    const patch: Record<string, unknown> = { version: version(b.version) };
    for (const k of ['name', 'subject', 'preheader', 'senderName', 'replyTo'] as const) if (b[k] !== undefined) patch[k] = b[k];
    if (b.senderAddressId !== undefined && b.senderAddressId !== null && b.senderAddressId !== '') {
      const sid = uuid(b.senderAddressId, companyCopy.senderNotYours, 400);
      const ok = await this.db.senderAddress.findFirst({ where: c.isAdmin ? { id: sid, workspaceId: c.workspaceId } : { id: sid, workspaceId: c.workspaceId, grants: { some: { userId: c.userId, revokedAt: null } } } });
      if (!ok) bad(companyCopy.senderNotYours, 403, 'SENDER_NOT_YOURS');
      patch.senderAddressId = sid;
    } else if (b.senderAddressId !== undefined) patch.senderAddressId = null;
    if (b.segmentId !== undefined && b.segmentId !== null && b.segmentId !== '') {
      const lid = uuid(b.segmentId, companyCopy.listNotVisible, 400);
      // Phase B: a campaign may use its owner's own lists or lists an active admin shares (same rule as the engine).
      // An unchanged list is kept so an admin can edit someone else's campaign without re-picking it.
      if (lid !== row.segmentId) {
        const seg = await this.db.segment.findFirst({ where: { id: lid, ...(await this.visibleLists(c) as any) } });
        if (!seg || !seg.ownerUserId || !await companyListAllowed(this.db, c.workspaceId, lid, seg.ownerUserId, row.ownerUserId, c.userId)) bad(companyCopy.listNotVisible, 403, 'LIST_NOT_VISIBLE');
      }
      patch.segmentId = lid;
    } else if (b.segmentId !== undefined) patch.segmentId = null;
    if (b.heading !== undefined || b.message !== undefined) {
      const current = readDocument((await this.campaigns.get(c.workspaceId, row.id) as any).content?.document);
      const heading = b.heading === undefined ? current.heading : String(b.heading ?? '');
      const message = b.message === undefined ? current.message : String(b.message ?? '');
      if (heading.length > 200) bad(companyCopy.headingTooLong);
      if (message.length > 20000) bad(companyCopy.messageTooLong);
      patch.document = companyDocument(heading, message);
      if (heading !== current.heading || message !== current.message) changed.push('content');
    }
    await engine(() => this.campaigns.patch(c.workspaceId, row.id, c.userId, patch));
    if (changed.length) await this.company.audit(this.db, c.workspaceId, c.userId, 'campaign.updated', { campaignId: row.id, campaignName: typeof b.name === 'string' && b.name ? b.name : row.name, fields: changed, ...(row.ownerUserId && row.ownerUserId !== c.userId ? { ownerUserId: row.ownerUserId } : {}) });
    return this.detail(c, row.id);
  }

  async setVisibility(c: CompanyContext, id: unknown, input: unknown) {
    const row = await this.find(c, id);
    if (!this.rights(c, row, null).canManage) bad(companyCopy.campaignOwnerOrAdmin, 403);
    const b = body(input, ['visibility']);
    if (b.visibility !== 'PRIVATE' && b.visibility !== 'COMPANY') bad(companyCopy.visibilityInvalid);
    await this.db.campaign.update({ where: { id: row.id }, data: { visibility: b.visibility } });
    await this.company.audit(this.db, c.workspaceId, c.userId, 'campaign.visibility_changed', { campaignId: row.id, visibility: b.visibility });
    return this.detail(c, row.id);
  }

  async assign(c: CompanyContext, id: unknown, input: unknown, add: boolean) {
    const row = await this.find(c, id);
    if (!this.rights(c, row, null).canManage) bad(companyCopy.campaignOwnerOrAdmin, 403);
    const b = body(input, ['userId']);
    const userId = uuid(b.userId, companyCopy.assignInvalid, 400);
    const m = await this.db.membership.findUnique({ where: { workspaceId_userId: { workspaceId: c.workspaceId, userId } } });
    if (!m || (add && m.status !== 'ACTIVE') || userId === row.ownerUserId) bad(companyCopy.assignInvalid);
    if (add) {
      if (!row.assignments.some((a: any) => a.userId === userId)) await this.db.campaignAssignment.create({ data: { workspaceId: c.workspaceId, campaignId: row.id, userId, assignedBy: c.userId } });
    } else {
      const changed = await this.db.campaignAssignment.updateMany({ where: { workspaceId: c.workspaceId, campaignId: row.id, userId, removedAt: null }, data: { removedAt: new Date() } });
      if (!changed.count) bad(companyCopy.assignInvalid, 404);
    }
    await this.company.audit(this.db, c.workspaceId, c.userId, add ? 'campaign.collaborator_added' : 'campaign.collaborator_removed', { campaignId: row.id, userId });
    return this.detail(c, row.id);
  }

  async action(c: CompanyContext, id: unknown, action: string, input: unknown) {
    if (!(ACTIONS as readonly string[]).includes(action)) bad(companyCopy.campaignActionInvalid, 404);
    const row = await this.find(c, id);
    const settings = await this.settings(c);
    const r = this.rights(c, row, settings);
    const b = body(input ?? {}, ['version', 'comments', 'localDateTime', 'timezone', 'idempotencyKey', 'scheduled']);
    const a = action as Action;
    if (!r.canEdit) bad(companyCopy.campaignReadOnly, 403, 'CAMPAIGN_READ_ONLY');
    if (a === 'delete') {
      // Archive (the engine keeps the history); only drafts, changes requested, cancelled or never-sent campaigns.
      if (!r.canDelete) bad(companyCopy.campaignOwnerOrAdmin, 403);
      if (!Number.isSafeInteger(b.version)) bad(companyCopy.invalidRequest, 400, 'VERSION_REQUIRED');
      await engine(() => this.campaigns.remove(c.workspaceId, row.id, c.userId, { version: b.version }));
      await this.company.audit(this.db, c.workspaceId, c.userId, 'campaign.deleted', { campaignId: row.id, campaignName: row.name, ownerUserId: row.ownerUserId });
      return { ok: true, deleted: true };
    }
    // Phase C: Editors and Analysts never ask for approval, send, schedule, pause, resume or cancel.
    requireCapability(c, 'campaigns.send');
    if (a === 'approve') {
      if (!c.isAdmin) {
        const pending = await this.db.campaignApproval.findFirst({ where: { workspaceId: c.workspaceId, campaignId: row.id, status: 'REQUESTED' }, orderBy: { createdAt: 'desc' } });
        if (row.ownerUserId !== c.userId || pending?.requestedBy !== c.userId) bad(companyCopy.approveOwnOnly, 403, 'ADMIN_APPROVAL_REQUIRED');
        if (!r.canApprove) bad(companyCopy.approvalNeeded, 403, 'ADMIN_APPROVAL_REQUIRED');
      }
    }
    if (a === 'reject' && !c.isAdmin) bad(companyCopy.rejectAdminOnly, 403, 'COMPANY_ADMIN_REQUIRED');
    if (a === 'send' || a === 'resume') { requireCompanyFeature(c, 'company.sending'); if (!r.canSend) bad(companyCopy.noSendPermission, 403, 'NO_SEND_PERMISSION'); }
    // A schedule that can never be armed would leave the campaign stuck, so scheduling needs sending too.
    if (a === 'schedule') requireCompanyFeature(c, 'company.sending');
    if (a === 'send' && !Number.isSafeInteger(b.version)) bad(companyCopy.invalidRequest, 400, 'VERSION_REQUIRED');
    if (a === 'schedule' || (a === 'send' && b.scheduled === true)) { if (!r.canSchedule) bad(companyCopy.noSchedulePermission, 403, 'NO_SCHEDULE_PERMISSION'); }
    let result: any;
    if (a === 'send') {
      result = await engine(() => this.sending.start(c.workspaceId, row.id, c.userId, { version: b.version as number, idempotencyKey: typeof b.idempotencyKey === 'string' ? b.idempotencyKey : randomUUID(), ...(b.scheduled === true ? { scheduled: true } : {}) }));
    } else if (a === 'pause' || a === 'resume' || (a === 'cancel' && await this.db.campaignSendJob.count({ where: { workspaceId: c.workspaceId, campaignId: row.id, state: { in: ACTIVE_JOBS } } }))) {
      result = await engine(() => this.sending.control(c.workspaceId, row.id, c.userId, a));
    } else {
      const pass: Record<string, unknown> = { version: b.version };
      for (const k of ['comments', 'localDateTime', 'timezone'] as const) if (b[k] !== undefined) pass[k] = b[k];
      result = await engine(() => this.campaigns.transition(c.workspaceId, row.id, c.userId, a, pass));
    }
    // F3: a send by someone other than the owner that relies on the owner's campaign-use permission is recorded with it.
    let campaignUseGrantId: string | null = null;
    if (['send', 'resume', 'schedule'].includes(a) && row.ownerUserId && row.ownerUserId !== c.userId && row.segmentId) {
      const seg = await this.db.segment.findFirst({ where: { id: row.segmentId, workspaceId: c.workspaceId }, select: { ownerUserId: true } });
      if (seg?.ownerUserId === row.ownerUserId) campaignUseGrantId = await contactUseGranted(this.db, c.workspaceId, row.ownerUserId, c.userId, row.segmentId);
    }
    await this.company.audit(this.db, c.workspaceId, c.userId, 'campaign.' + a.replace('-', '_'), { campaignId: row.id, campaignName: row.name, ownerUserId: row.ownerUserId, ...(campaignUseGrantId ? { campaignUseGrantId } : {}) });
    // D-C3: someone allowed to approve their own campaign (the Owner, an Administrator, or a Campaign Manager whose
    // settings need no approval) does not wait for anyone. Asking approves it at once, recorded as their own
    // approval. The engine still requires a valid approval of the current version before anything is sent.
    // Security review L1: with separation of duties on, nobody approves their own request; it waits for a second person.
    const separated = a === 'request-approval' && (await this.db.workspace.findUnique({ where: { id: c.workspaceId }, select: { campaignSeparationOfDuties: true } }))?.campaignSeparationOfDuties;
    if (a === 'request-approval' && !separated && row.ownerUserId === c.userId && r.canApprove && !r.needsAdminApproval) {
      const fresh: any = await this.campaigns.get(c.workspaceId, row.id);
      if (['IN_REVIEW', 'PENDING_APPROVAL'].includes(fresh.status)) {
        // A concurrent edit can win the race; the request is already saved, so the campaign simply stays waiting
        // and the person can approve it with the Approve button. Any other error is reported as usual.
        const approved = await engine(() => this.campaigns.transition(c.workspaceId, row.id, c.userId, 'approve', { version: fresh.version })).then(() => true, (e: any) => { if (e?.getStatus?.() === 409) return false; throw e; });
        if (approved) await this.company.audit(this.db, c.workspaceId, c.userId, 'campaign.approve', { campaignId: row.id, campaignName: row.name, ownerUserId: row.ownerUserId, selfApproved: true });
      }
    }
    void result;
    return this.detail(c, row.id);
  }

  /** In-app approval requests (U-5): admins see every waiting campaign; employees see their own. */
  async approvals(c: CompanyContext) {
    const where: any = { ...this.viewWhere(c), status: { in: ['IN_REVIEW', 'PENDING_APPROVAL'] } };
    if (!c.isAdmin) where.ownerUserId = c.userId;
    const rows = await this.db.campaign.findMany({ where, orderBy: { updatedAt: 'asc' }, take: 100 });
    const requests = await this.db.campaignApproval.findMany({ where: { workspaceId: c.workspaceId, campaignId: { in: rows.map((r: any) => r.id) }, status: 'REQUESTED' }, orderBy: { createdAt: 'desc' } });
    const name = await this.names([...rows.map((r: any) => r.ownerUserId), ...requests.map((a: any) => a.requestedBy)]);
    return { items: rows.map((r: any) => { const req = requests.find((a: any) => a.campaignId === r.id); return { campaignId: r.id, name: r.name, subject: r.subject, owner: name(r.ownerUserId), requestedBy: req ? name(req.requestedBy) : null, requestedAt: req?.createdAt ?? r.updatedAt, comments: req?.comments ?? '' }; }) };
  }

  // Recipient lists. Every list draws only from its owner's private contacts (rule `owner = <user id>`),
  // so an employee's contacts never reach anyone else's campaigns. Lists are private; only an admin can
  // share one of their own lists with the company (others can then send to it, but never see its contacts).
  private async listCounts(rows: any[]) {
    const out = new Map<string, number>();
    for (const r of rows) {
      try { out.set(r.id, r.filterJson ? await this.db.contact.count({ where: { AND: [compileRules(r.filterJson, r.workspaceId), consentWhere(r.workspaceId)] } }) : 0); } catch { out.set(r.id, 0); }
    }
    return out;
  }

  async lists(c: CompanyContext) {
    requireCapability(c, 'contacts.use');
    const rows = await this.db.segment.findMany({ where: await this.visibleLists(c) as any, orderBy: { name: 'asc' }, take: 200 });
    const name = await this.names(rows.map((r: any) => r.ownerUserId));
    const counts = await this.listCounts(rows);
    // D-C2 / security review M1: seeing another member's private lists (only possible while they share) is recorded.
    const sharedOwners = [...new Set(rows.filter((l: any) => l.ownerUserId && l.ownerUserId !== c.userId && l.visibility === 'PRIVATE').map((l: any) => l.ownerUserId as string))];
    for (const userId of sharedOwners) await this.company.audit(this.db, c.workspaceId, c.userId, 'contact.private_viewed', { userId, lists: true });
    return { lists: rows.map((l: any) => {
      const mine = l.ownerUserId === c.userId;
      return { id: l.id, name: l.name, description: l.description, visibility: l.visibility, kind: manualListTag(l.filterJson) ? 'MANUAL' : 'ALL',
        canReceive: counts.get(l.id) ?? 0, owner: name(l.ownerUserId), mine, canAddContacts: mine && !!manualListTag(l.filterJson),
        canShare: c.isAdmin && mine, canUnshare: c.isAdmin && (mine || c.isOwner), canManage: c.isAdmin || mine };
    }) };
  }

  async createList(c: CompanyContext, input: unknown) {
    requireCompanyFeature(c, 'company.access');
    requireCapability(c, 'contacts.use');
    const b = body(input, ['name', 'description', 'kind', 'visibility']);
    const kind = b.kind ?? 'MANUAL';
    if (kind !== 'ALL' && kind !== 'MANUAL') bad(companyCopy.listKindInvalid);
    const visibility: Visibility = b.visibility ?? 'PRIVATE';
    if (visibility !== 'PRIVATE' && visibility !== 'COMPANY') bad(companyCopy.visibilityInvalid);
    if (visibility === 'COMPANY' && !c.isAdmin) bad(companyCopy.listShareAdminOnly, 403, 'COMPANY_ADMIN_REQUIRED');
    const conditions: any[] = [{ field: 'owner', operator: 'equals', value: c.userId }, { field: 'status', operator: 'equals', value: 'SUBSCRIBED' }];
    if (kind === 'MANUAL') conditions.push({ field: 'tag', operator: 'equals', value: LIST_TAG_PREFIX + randomUUID() });
    if (typeof b.name !== 'string' || !b.name.trim() || b.name.trim().length > 100 || typeof (b.description ?? '') !== 'string' || (b.description ?? '').length > 500) bad(companyCopy.listNameInvalid);
    const name = (b.name as string).trim();
    // Phase B (O4): created in one step with its owner, so names are unique per owner, not per company.
    const segment: any = await this.db.$transaction(async (tx: any) => {
      await lockListNames(tx, c.workspaceId);
      // D-C6 review M1: no list for someone removed while this waited for the lock.
      await activeMemberOrGone(tx, c.workspaceId, c.userId);
      if (await ownerListNameTaken(tx, c.workspaceId, c.userId, name)) bad(companyCopy.listNameTaken, 409, 'LIST_NAME_TAKEN');
      if (visibility === 'COMPANY' && await sharedListNameTaken(tx, c.workspaceId, name)) bad(companyCopy.sharedListNameTaken, 409, 'SHARED_LIST_NAME_TAKEN');
      const row = await tx.segment.create({ data: { workspaceId: c.workspaceId, name, description: b.description ?? '', filterJson: { logic: 'AND', conditions }, ownerUserId: c.userId, ownerKey: c.userId, visibility } });
      await tx.auditEvent.create({ data: { workspaceId: c.workspaceId, actorUserId: c.userId, action: 'audience.segment.saved', metadata: { segmentId: row.id, filter: { logic: 'AND', conditions } } } });
      return row;
    });
    await this.company.audit(this.db, c.workspaceId, c.userId, 'list.created', { listId: segment.id, name: segment.name, visibility });
    return (await this.lists(c)).lists.find((l: any) => l.id === segment.id);
  }

  async setListVisibility(c: CompanyContext, id: unknown, input: unknown) {
    requireAdmin(c);
    const listId = uuid(id, companyCopy.listNotFound);
    const row = await this.db.segment.findFirst({ where: { id: listId, ...(await this.visibleLists(c) as any) } });
    if (!row) bad(companyCopy.listNotFound, 404);
    const b = body(input, ['visibility']);
    if (b.visibility !== 'PRIVATE' && b.visibility !== 'COMPANY') bad(companyCopy.visibilityInvalid);
    // Sharing lets other people send to the owner's contacts, so admins may share only their own lists.
    if (b.visibility === 'COMPANY' && row.ownerUserId !== c.userId) bad(companyCopy.listShareOwnOnly, 403, 'LIST_SHARE_OWN_ONLY');
    // Activation review D3 (decision): Administrators do not manage each other, so only the list's owner or the company
    // Owner may stop sharing a list. (Demoting or removing an Administrator still makes their lists private.)
    if (b.visibility === 'PRIVATE' && row.ownerUserId !== c.userId && !c.isOwner) bad(companyCopy.listUnshareOwnerOnly, 403, 'LIST_UNSHARE_OWNER_ONLY');
    await this.db.$transaction(async (tx: any) => {
      await lockListNames(tx, c.workspaceId);
      // Phase B (O4): two shared lists never have the same name, so people choosing a list can tell them apart.
      if (b.visibility === 'COMPANY' && await sharedListNameTaken(tx, c.workspaceId, row.name, row.id)) bad(companyCopy.sharedListNameTaken, 409, 'SHARED_LIST_NAME_TAKEN');
      await tx.segment.update({ where: { id: row.id }, data: { visibility: b.visibility } });
    });
    await this.company.audit(this.db, c.workspaceId, c.userId, 'list.visibility_changed', { listId: row.id, visibility: b.visibility });
    return (await this.lists(c)).lists.find((l: any) => l.id === row.id);
  }
}

