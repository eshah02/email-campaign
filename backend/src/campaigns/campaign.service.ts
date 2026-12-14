import { trackingConfigured } from '../analytics/tracking.service';
import { HttpException, Injectable } from '@nestjs/common';
import { CampaignStatus, Prisma } from '@prisma/client';
import { Temporal } from '@js-temporal/polyfill';
import { Database } from '../database';
import { deliveryState } from '../sending/delivery-state';
import { buildSegmentWhere } from '../saas.controller';
import { contactValues, invalid, personalize, record, renderEmail, starterDocument, systemTemplates, text, validateTokens } from './email-document';
type Tx = Prisma.TransactionClient;
const include = { content: true, senderAddress: { select: { id:true,email:true,verifiedAt:true,version:true,relayId:true,verificationStatus:true,disabledAt:true,sendingDomain:true,relay:{select:{mode:true,googleConnection:{select:{status:true,email:true}}}} } }, segment: true } as const;
const metadataKeys = ['name', 'subject', 'preheader', 'senderName', 'replyTo', 'senderAddressId', 'segmentId', 'templateId', 'systemTemplateKey', 'verificationFilter'];
const editableStates = ['DRAFT', 'IN_REVIEW', 'PENDING_APPROVAL', 'CHANGES_REQUESTED', 'APPROVED', 'SCHEDULED', 'READY_TO_SEND'];
export function scheduleInstant(localDateTime: unknown, timezone: unknown) {
    const local = text(localDateTime, 'Local date and time', 30, false), zone = text(timezone, 'Timezone', 100, false);
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(local) || (!zone.includes('/') && zone !== 'UTC'))
        invalid('Use a local date/time and an IANA timezone');
    try {
        const date = Temporal.PlainDateTime.from(local, { overflow: 'reject' }).toZonedDateTime(zone, { disambiguation: 'reject' });
        const instant = new Date(Number(date.epochMilliseconds));
        if (instant.getTime() <= Date.now())
            invalid('Schedule must be in the future');
        return { scheduledAt: instant, timezone: zone, localDateTime: local };
    }
    catch (e) {
        if (e instanceof HttpException)
            throw e;
        invalid('Invalid timezone/date or ambiguous/nonexistent daylight-saving time. Choose another time or use UTC.');
    }
}
function version(raw: unknown) { if (!Number.isSafeInteger(raw) || Number(raw) < 1)
    invalid('A positive integer version is required'); return Number(raw); }
function conflict(message = 'Campaign changed. Reload the latest version before saving.'): never { throw new HttpException({ message, code: 'VERSION_CONFLICT' }, 409); }
function dto(body: unknown, allowed: string[]) { const b = record(body, 'request'); if (Object.keys(b).some(k => !allowed.includes(k)))
    invalid('Unsupported request property'); return b; }
function email(s: string) { if (s && (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s) || /[\r\n]/.test(s)))
    invalid('Invalid reply-to address'); return s; }
@Injectable()
export class CampaignService {
    constructor(private readonly db: Database) { }
    async get(workspaceId: string, id: string, tx: Tx = this.db) { const c = await tx.campaign.findFirst({ where: { id, workspaceId, deletedAt: null }, include }); if (!c)
        throw new HttpException({ message: 'Campaign not found' }, 404); return c; }
    private async lock(tx: Tx, workspaceId: string, id: string, expected: unknown) { await tx.$queryRaw `SELECT id FROM "Campaign" WHERE id=${id} AND "workspaceId"=${workspaceId} FOR UPDATE`; const c = await this.get(workspaceId, id, tx); if (c.version !== version(expected))
        conflict(); return c; }
    private snapshot(c: any, document: unknown): Prisma.InputJsonObject { const s: Record<string, any> = {}; for (const key of metadataKeys)
        s[key] = c[key] ?? null; return { ...s, document: document as Prisma.InputJsonValue }; }
    private async revisionSnapshot(tx:Tx,c:any,document:unknown){const segment=c.segmentId?await tx.segment.findFirst({where:{workspaceId:c.workspaceId,id:c.segmentId}}):null;const sender=c.senderAddressId?await tx.senderAddress.findFirst({where:{workspaceId:c.workspaceId,id:c.senderAddressId},select:{version:true}}):null;const tracking=await tx.analyticsSetting.findUnique({where:{workspaceId:c.workspaceId}});return {...this.snapshot(c,document),audienceFilter:segment?(segment.filterJson??{logic:"AND",conditions:[{field:"staticSegment",operator:"member",value:segment.id}]}):null,senderVersion:sender?.version??null,tracking:tracking&&trackingConfigured()&&tracking.privacyAcknowledged?{version:tracking.version,openTracking:tracking.openTracking,clickTracking:tracking.clickTracking,trackingHosts:tracking.trackingHosts,retentionDays:tracking.retentionDays}:{openTracking:false,clickTracking:false}};}
    private async audit(tx: Tx, workspaceId: string, actorUserId: string, action: string, metadata: Prisma.InputJsonValue) { await tx.auditEvent.create({ data: { workspaceId, actorUserId, action: 'campaign.' + action, metadata } }); }
    private async metadata(tx: Tx, workspaceId: string, body: Record<string, any>, existing?: any) {
        const result: any = {};
        for (const key of metadataKeys) {
            if (body[key] === undefined)
                continue;
            const value = body[key];
            if (['senderAddressId', 'segmentId', 'templateId', 'systemTemplateKey'].includes(key)) {
                result[key] = value === null || value === '' ? null : text(value, key, 150, false);
            }
            else
                result[key] = text(value, key, key === 'subject' ? 300 : key === 'preheader' ? 500 : 200, key !== 'name');
        }
        for (const key of ['subject', 'preheader'])
            if (result[key] !== undefined) {
                if (/[\r\n]/.test(result[key]))
                    invalid(`${key} cannot contain line breaks`);
                validateTokens(result[key]);
            }
        if (result.replyTo !== undefined)
            email(result.replyTo);
        if (result.senderName && /[\r\n]/.test(result.senderName))
            invalid('Sender name cannot contain line breaks');
        if (result.verificationFilter !== undefined && !['', 'VALID', 'RISKY', 'UNKNOWN', 'PENDING', 'INVALID', 'ERROR'].includes(result.verificationFilter))
            invalid('Invalid verification filter');
        for (const [key, model] of [['senderAddressId', 'senderAddress'], ['segmentId', 'segment'], ['templateId', 'emailTemplate']] as const) {
            if (result[key]) {
                const found = await (tx[model] as any).findFirst({ where: { id: result[key], workspaceId, ...(key === 'templateId' ? { deletedAt: null } : {}) } });
                if (!found)
                    throw new HttpException({ message: `${key} not found in this workspace` }, 404);
            }
        }
        if (result.systemTemplateKey && !systemTemplates.some(t => t.id === result.systemTemplateKey))
            invalid('Unknown system template');
        if ((result.templateId ?? existing?.templateId) && (result.systemTemplateKey ?? existing?.systemTemplateKey))
            invalid('Select one template source');
        return result;
    }
    async list(workspaceId: string, q: Record<string, string>) {
        const page = Math.max(1, Number(q.page) || 1), pageSize = Math.min(50, Math.max(1, Number(q.pageSize) || 10));
        if (!Number.isSafeInteger(page) || !Number.isSafeInteger(pageSize))
            invalid('Invalid pagination');
        const where: Prisma.CampaignWhereInput = { workspaceId, deletedAt: null, ...(q.search ? { OR: [{ name: { contains: text(q.search, 'Search', 200), mode: 'insensitive' } }, { subject: { contains: q.search, mode: 'insensitive' } }] } : {}) };
        if (q.status) {
            if (!Object.values(CampaignStatus).includes(q.status as CampaignStatus))
                invalid('Invalid campaign status');
            where.status = q.status as CampaignStatus;
        }
        const sort = ['name', 'updatedAt', 'createdAt', 'scheduledAt'].includes(q.sort) ? q.sort : 'updatedAt';
        const order = q.direction === 'asc' ? 'asc' : 'desc';
        const [items, total, groups] = await Promise.all([this.db.campaign.findMany({ where, orderBy: [{ [sort]: order }, { id: 'asc' }], skip: (page - 1) * pageSize, take: pageSize, select: { id: true, name: true, subject: true, status: true, version: true, createdAt: true, updatedAt: true, scheduledAt: true, senderName: true, sendJobs: { where: { dispatchScope: 'CAMPAIGN' }, orderBy: { createdAt: 'desc' }, take: 1, select: { state: true, dueAt: true } } } }), this.db.campaign.count({ where }), this.db.campaign.groupBy({ by: ['status'], where: { workspaceId, deletedAt: null }, _count: true })]);
        // The list shows the real dispatch state, never a static label: a saved schedule alone does not send.
        return { items: items.map(({ sendJobs, ...c }) => ({ ...c, delivery: deliveryState({ status: c.status, scheduledAt: c.scheduledAt, job: sendJobs[0] ?? null }) })), total, page, pageSize, counts: Object.fromEntries(groups.map(g => [g.status, g._count])) };
    }
    /** `company` (Phase C, O2): the company module's owner, visibility and audit record, written in the same transaction. */
    async create(workspaceId: string, actor: string, raw: unknown, company?: { ownerUserId: string; visibility: 'PRIVATE' | 'COMPANY'; within?: (tx: Tx, campaignId: string) => Promise<unknown> }) { const body = dto(raw, [...metadataKeys, 'document']); return this.db.$transaction(async (tx) => { const meta = await this.metadata(tx, workspaceId, body); const rendered = renderEmail(body.document ?? starterDocument(), {}, meta.preheader ?? ''); const c = await tx.campaign.create({ data: { workspaceId, name: 'Untitled campaign', subject: '', createdBy: actor, updatedBy: actor, ...meta, htmlBody: rendered.html, ...(company ? { ownerUserId: company.ownerUserId, visibility: company.visibility } : {}) } }); await tx.campaignContent.create({ data: { campaignId: c.id, workspaceId, document: rendered.document as any, html: rendered.html, plainText: rendered.plainText, version: 1 } }); await tx.campaignRevision.create({ data: { campaignId: c.id, workspaceId, version: 1, actorUserId: actor, snapshot: await this.revisionSnapshot(tx,c, rendered.document) } }); await this.audit(tx, workspaceId, actor, 'created', { campaignId: c.id, version: 1 }); if (company?.within) await company.within(tx, c.id); return this.get(workspaceId, c.id, tx); }); }
    private async save(tx: Tx, workspaceId: string, actor: string, c: any, body: Record<string, any>) { if(await tx.campaignSendJob.count({where:{workspaceId,campaignId:c.id,state:{in:["PREPARING","QUEUED","RUNNING","PAUSED"]}}}))conflict("Cancel the active dispatch job before editing this campaign."); if (!editableStates.includes(c.status))
        conflict('Restore this cancelled campaign before editing. Sending and historical campaigns are read-only.'); const meta = await this.metadata(tx, workspaceId, body, c); const rendered = renderEmail(body.document ?? c.content?.document ?? starterDocument(), {}, meta.preheader ?? c.preheader); const updated = await tx.campaign.update({ where: { id: c.id }, data: { ...meta, updatedBy: actor, version: { increment: 1 }, status: 'DRAFT', scheduledAt: null, approvedAt: null, approvedBy: null, htmlBody: rendered.html } }); await tx.campaignContent.upsert({ where: { campaignId: c.id }, create: { campaignId: c.id, workspaceId, document: rendered.document as any, html: rendered.html, plainText: rendered.plainText, version: updated.version }, update: { document: rendered.document as any, html: rendered.html, plainText: rendered.plainText, version: updated.version } }); await tx.campaignApproval.updateMany({ where: { campaignId: c.id, workspaceId, status: { in: ['REQUESTED', 'APPROVED'] } }, data: { status: 'INVALIDATED' } }); await tx.campaignSchedule.updateMany({ where: { campaignId: c.id, workspaceId, status: 'SCHEDULED' }, data: { status: 'CANCELLED', cancelledAt: new Date() } }); await tx.campaignRevision.create({ data: { workspaceId, campaignId: c.id, version: updated.version, snapshot: await this.revisionSnapshot(tx,updated, rendered.document), actorUserId: actor } }); await this.audit(tx, workspaceId, actor, 'saved', { campaignId: c.id, version: updated.version }); return this.get(workspaceId, c.id, tx); }
    async patch(workspaceId: string, id: string, actor: string, raw: unknown) { const b = dto(raw, [...metadataKeys, 'document', 'version']); return this.db.$transaction(async (tx) => this.save(tx, workspaceId, actor, await this.lock(tx, workspaceId, id, b.version), b)); }
    async revisions(workspaceId: string, id: string, q: Record<string, string>) { await this.get(workspaceId, id); const page = Math.max(1, Number(q.page) || 1); if (!Number.isSafeInteger(page))
        invalid('Invalid page'); return { items: await this.db.campaignRevision.findMany({ where: { workspaceId, campaignId: id }, orderBy: { version: 'desc' }, take: 20, skip: (page - 1) * 20, include: { actor: { select: { displayName: true, email: true } } } }), total: await this.db.campaignRevision.count({ where: { workspaceId, campaignId: id } }), page }; }
    async restore(workspaceId: string, id: string, actor: string, raw: unknown) { const b = dto(raw, ['version', 'revisionId']); return this.db.$transaction(async (tx) => { let c = await this.lock(tx, workspaceId, id, b.version); const r = await tx.campaignRevision.findFirst({ where: { workspaceId, campaignId: id, id: text(b.revisionId, 'Revision ID', 150, false) } }); if (!r)
        throw new HttpException({ message: 'Revision not found' }, 404); if (['CANCELLED', 'CANCELED'].includes(c.status))
        c = await tx.campaign.update({ where: { id }, data: { status: 'DRAFT' }, include }); return this.save(tx, workspaceId, actor, c, record(r.snapshot)); }); }
    async duplicate(workspaceId: string, id: string, actor: string) { const c = await this.get(workspaceId, id); return this.create(workspaceId, actor, { ...this.snapshot(c, c.content?.document ?? starterDocument()), name: (c.name + ' (copy)').slice(0, 200) }); }
    async remove(workspaceId: string, id: string, actor: string, raw: unknown) { const b = dto(raw, ['version']); return this.db.$transaction(async (tx) => { const c = await this.lock(tx, workspaceId, id, b.version); if(await tx.campaignSendJob.count({where:{workspaceId,campaignId:id,state:{in:['PREPARING','QUEUED','RUNNING','PAUSED']}}}))conflict('Cancel the active dispatch job before archiving.'); if (!editableStates.includes(c.status) && !['CANCELLED', 'CANCELED'].includes(c.status))
        conflict('Historical or sending campaigns cannot be archived'); await tx.campaign.update({ where: { id }, data: { deletedAt: new Date(), status: 'CANCELLED', scheduledAt: null, approvedAt: null, approvedBy: null } }); await tx.campaignApproval.updateMany({ where: { campaignId: id, workspaceId, status: { in: ['REQUESTED', 'APPROVED'] } }, data: { status: 'INVALIDATED' } }); await tx.campaignSchedule.updateMany({ where: { campaignId: id, workspaceId, status: 'SCHEDULED' }, data: { status: 'CANCELLED', cancelledAt: new Date() } }); await this.audit(tx, workspaceId, actor, 'archived', { campaignId: id }); return { archived: true }; }); }
    async audience(workspaceId: string, c: any, tx: Tx = this.db) {
        if (!c.segmentId)
            return { matched: 0, eligible: 0, risky: 0, unknown: 0, sample: [], policy: 'Subscribed + recorded consent + non-suppressed', estimate: true };
        const segment = await tx.segment.findFirst({ where: { workspaceId, id: c.segmentId } });
        if (!segment)
            throw new HttpException({ message: 'Audience segment not found' }, 404);
        const base = segment.filterJson ? buildSegmentWhere(segment.filterJson, workspaceId) : { workspaceId };
        const matched = await tx.contact.count({ where: base });
        const where: Prisma.ContactWhereInput = { AND: [base, { status: 'SUBSCRIBED', consentAt: { not: null, lte: new Date() }, consentSource: { not: null }, consentEvents: { some: { status: 'SUBSCRIBED', source: { not: '' }, occurredAt: { lte: new Date() } } }, ...(c.verificationFilter ? { verificationStatus: c.verificationFilter } : {}) }] };
        let cursor: string | undefined, eligible = 0, risky = 0, unknown = 0;
        const sample: any[] = [];
        while (true) {
            const contacts = await tx.contact.findMany({ where, orderBy: { id: 'asc' }, ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}), take: 500, select: { id: true, email: true, normalizedEmail: true, firstName: true, lastName: true, company: true, verificationStatus: true, consentSource: true } });
            if (!contacts.length)
                break;
            const suppressed = await tx.suppression.findMany({ where: { workspaceId, normalizedEmail: { in: contacts.map(c => c.normalizedEmail) } }, select: { normalizedEmail: true } });
            const excluded = new Set(suppressed.map(s => s.normalizedEmail));
            for (const contact of contacts) {
                if (excluded.has(contact.normalizedEmail) || !contact.consentSource?.trim())
                    continue;
                eligible++;
                if (contact.verificationStatus === 'RISKY')
                    risky++;
                if (['UNKNOWN', 'PENDING', 'ERROR'].includes(contact.verificationStatus))
                    unknown++;
                if (sample.length < 10)
                    sample.push(contact);
            }
            cursor = contacts.at(-1)!.id;
            if (contacts.length < 500)
                break;
        }
        return { matched, eligible, risky, unknown, sample, policy: 'Subscribed + recorded consent + non-suppressed', estimate: true };
    }
    async readiness(workspaceId: string, c: any, tx: Tx = this.db) {
        const errors: {
            code: string;
            message: string;
        }[] = [], warnings: string[] = [];
        const add = (code: string, message: string) => errors.push({ code, message });
        let rendered;
        try {
            rendered = renderEmail(c.content?.document ?? starterDocument(), {}, c.preheader);
        }
        catch (e) {
            add('CONTENT_INVALID', e instanceof Error ? e.message : 'Invalid content');
        }
        if (!c.subject.trim())
            add('SUBJECT_REQUIRED', 'Add an email subject');
        if (!c.content || !rendered?.document.blocks.length)
            add('CONTENT_REQUIRED', 'Add email content');
        if (!rendered?.unsubscribe)
            add('UNSUBSCRIBE_REQUIRED', 'Add an unsubscribe block');
        if (c.subject.length > 70)
            warnings.push('Long subjects may be truncated in inboxes');
        if (c.preheader.length > 140)
            warnings.push('Long preview text may be truncated');
        if (rendered?.missing.length)
            warnings.push('Fallbacks used for: ' + rendered.missing.join(', '));
        warnings.push('Preview unsubscribe links are placeholders; the delivery worker resolves signed recipient-specific links.');
        const contentReady = errors.length === 0;
        const sender = c.senderAddress;
        const googleAuthorized=sender?.relay?.mode==='GMAIL'&&sender.verificationStatus==='GOOGLE_AUTHORIZED'&&sender.relay.googleConnection?.status==='CONNECTED'&&sender.email===sender.relay.googleConnection.email&&!sender.disabledAt;
        if (!googleAuthorized&&(!sender || !sender.verifiedAt || sender.sendingDomain?.status !== 'VERIFIED' || !sender.sendingDomain?.dnsVerifiedAt || sender.email.split('@')[1]?.toLowerCase() !== sender.sendingDomain?.domain.toLowerCase()))
            add('SENDER_UNVERIFIED', 'Select an address on a verified sending domain');
        if (!c.senderName.trim())
            add('SENDER_NAME_REQUIRED', 'Add a sender display name');
        const audience = await this.audience(workspaceId, c, tx);
        if (!c.segmentId)
            add('AUDIENCE_REQUIRED', 'Select a workspace audience segment');
        else if (audience.eligible === 0)
            add('AUDIENCE_EMPTY', 'No eligible, consented recipients in this audience');
        if (audience.risky || audience.unknown)
            warnings.push(`${audience.risky} risky and ${audience.unknown} unknown/pending/error verification results in the estimate; verification does not grant consent.`);
        const revision = await tx.campaignRevision.findUnique({ where: { campaignId_version: { campaignId: c.id, version: c.version } } });
        const approval = revision ? await tx.campaignApproval.findFirst({ where: { workspaceId, campaignId: c.id, revisionId: revision.id, status: 'APPROVED' } }) : null;
        const policy = await tx.workspace.findUniqueOrThrow({ where: { id: workspaceId }, select: { campaignSeparationOfDuties: true } });
        if (!approval || !c.approvedAt || !['APPROVED', 'SCHEDULED', 'READY_TO_SEND'].includes(c.status) || policy.campaignSeparationOfDuties && (approval.reviewedBy === approval.requestedBy || approval.reviewedBy === revision?.actorUserId))
            add('APPROVAL_REQUIRED', 'The current revision needs a valid approval');
        if (c.status === 'CANCELLED' || c.status === 'CANCELED')
            add('CANCELLED', 'Restore a revision before review');
        if (c.scheduledAt && c.scheduledAt <= new Date())
            add('SCHEDULE_PAST', 'Scheduled time has passed; review and reschedule');
        return { contentReady, preparationReady: errors.length === 0, sendingReady: false, deliveryEngineEnabled: process.env.ENABLE_CAMPAIGN_SENDING === 'true', dispatchAvailable:true, tracking:(revision?.snapshot as any)?.tracking??{openTracking:false,clickTracking:false}, errors, warnings, audience, revisionId: revision?.id ?? null, revalidateBeforeDelivery: true };
    }
    async transition(workspaceId: string, id: string, actor: string, action: string, raw: unknown) {
        const b = dto(raw, ['version', 'comments', 'localDateTime', 'timezone']);
        return this.db.$transaction(async (tx) => {
            const c = await this.lock(tx, workspaceId, id, b.version);
            if(await tx.campaignSendJob.count({where:{workspaceId,campaignId:id,state:{in:["PREPARING","QUEUED","RUNNING","PAUSED"]}}}))conflict("Use the active dispatch job controls before changing campaign state or schedule."); const revision = await tx.campaignRevision.findUnique({ where: { campaignId_version: { campaignId: id, version: c.version } } });
            if (!revision)
                conflict('Save this legacy campaign before requesting approval');
            const comments = text(b.comments ?? '', 'Comments', 2000);
            const now = new Date();
            if (action === 'request-approval') {
                if (!['DRAFT', 'CHANGES_REQUESTED'].includes(c.status))
                    conflict('Only a draft or a campaign needing changes can enter review');
                const r = await this.readiness(workspaceId, c, tx);
                if (!r.contentReady)
                    invalid(r.errors.filter(e => ['SUBJECT_REQUIRED', 'CONTENT_REQUIRED', 'CONTENT_INVALID', 'UNSUBSCRIBE_REQUIRED'].includes(e.code)).map(e => e.message).join('; '));
                await tx.campaignApproval.create({ data: { workspaceId, campaignId: id, revisionId: revision.id, requestedBy: actor, comments } });
                await tx.campaign.update({ where: { id }, data: { status: 'IN_REVIEW' } });
            }
            else if (action === 'approve' || action === 'reject') {
                if (!['IN_REVIEW', 'PENDING_APPROVAL'].includes(c.status))
                    conflict('Campaign is not awaiting review');
                const approval = await tx.campaignApproval.findFirst({ where: { workspaceId, campaignId: id, revisionId: revision.id, status: 'REQUESTED' }, orderBy: { createdAt: 'desc' } });
                if (!approval)
                    conflict('No pending review for this revision');
                const policy = await tx.workspace.findUniqueOrThrow({ where: { id: workspaceId } });
                if (action === 'approve' && policy.campaignSeparationOfDuties && (approval.requestedBy === actor || revision.actorUserId === actor))
                    throw new HttpException({ message: 'Separation of duties requires a different reviewer' }, 403);
                if (action === 'reject' && !comments.trim())
                    invalid('Explain the requested changes');
                await tx.campaignApproval.update({ where: { id: approval.id }, data: { status: action === 'approve' ? 'APPROVED' : 'REJECTED', reviewedBy: actor, reviewedAt: now, comments } });
                await tx.campaign.update({ where: { id }, data: { status: action === 'approve' ? 'APPROVED' : 'CHANGES_REQUESTED', approvedAt: action === 'approve' ? now : null, approvedBy: action === 'approve' ? actor : null } });
            }
            else if (action === 'schedule') {
                if (!['APPROVED', 'SCHEDULED'].includes(c.status))
                    conflict('Approve the current revision before scheduling');
                const time = scheduleInstant(b.localDateTime, b.timezone);
                const ready = await this.readiness(workspaceId, { ...c, scheduledAt: time.scheduledAt }, tx);
                if (!ready.preparationReady)
                    throw new HttpException({ message: 'Campaign is not ready to schedule', errors: ready.errors }, 400);
                await tx.campaignSchedule.updateMany({ where: { workspaceId, campaignId: id, status: 'SCHEDULED' }, data: { status: 'CANCELLED', cancelledAt: now } });
                await tx.campaignSchedule.create({ data: { workspaceId, campaignId: id, revisionId: revision.id, scheduledBy: actor, ...time, snapshot: { revision: revision.snapshot, html: c.content!.html, plainText: c.content!.plainText, sender: { email: c.senderAddress!.email, domain: c.senderAddress!.email.split('@')[1] }, segmentFilter: c.segment?.filterJson ?? null, estimatedRecipients: ready.audience.eligible, deliveryEngineEnabled: false } } });
                await tx.campaign.update({ where: { id }, data: { status: 'SCHEDULED', scheduledAt: time.scheduledAt } });
            }
            else if (action === 'unschedule') {
                if (c.status !== 'SCHEDULED')
                    conflict('Campaign has no active schedule');
                await tx.campaignSchedule.updateMany({ where: { workspaceId, campaignId: id, status: 'SCHEDULED' }, data: { status: 'CANCELLED', cancelledAt: now } });
                await tx.campaign.update({ where: { id }, data: { status: 'APPROVED', scheduledAt: null } });
            }
            else if (action === 'cancel') {
                if (!editableStates.includes(c.status))
                    conflict('Campaign cannot be cancelled from this state');
                await tx.campaignSchedule.updateMany({ where: { workspaceId, campaignId: id, status: 'SCHEDULED' }, data: { status: 'CANCELLED', cancelledAt: now } });
                await tx.campaignApproval.updateMany({ where: { workspaceId, campaignId: id, status: { in: ['REQUESTED', 'APPROVED'] } }, data: { status: 'INVALIDATED' } });
                await tx.campaign.update({ where: { id }, data: { status: 'CANCELLED', scheduledAt: null, approvedAt: null, approvedBy: null } });
            }
            else
                invalid('Unsupported transition');
            await this.audit(tx, workspaceId, actor, action, { campaignId: id, revisionId: revision.id, version: c.version, comments });
            return this.get(workspaceId, id, tx);
        }, { timeout: 30000 });
    }
    async preview(workspaceId: string, id: string, raw: unknown) { const b = dto(raw, ['contactId']); const c = await this.get(workspaceId, id); let contact: any = null; if (b.contactId) {
        contact = await this.db.contact.findFirst({ where: { workspaceId, id: text(b.contactId, 'Contact ID', 150, false) } });
        if (!contact)
            throw new HttpException({ message: 'Sample contact not found' }, 404);
    } const workspace = await this.db.workspace.findUniqueOrThrow({ where: { id: workspaceId } }); const values = contactValues(contact,workspace.name); const r = renderEmail(c.content?.document ?? starterDocument(), values, c.preheader); const subject = personalize(c.subject, r.document, values), preheader = personalize(c.preheader, r.document, values); return { ...r, subject: subject.text, preheader: preheader.text, senderName: c.senderName, senderEmail: c.senderAddress?.email ?? '', missing: [...new Set([...r.missing, ...subject.missing, ...preheader.missing])], locallyPrepared: true, externallySent: false }; }
    async capture(workspaceId: string, id: string, actor: string, raw: unknown) { const b = dto(raw, ['version', 'contactId', 'recipient']); const recipient = email(text(b.recipient, 'Preview recipient', 254, false)); return this.db.$transaction(async (tx) => { const c = await this.lock(tx, workspaceId, id, b.version); const revision = await tx.campaignRevision.findUniqueOrThrow({ where: { campaignId_version: { campaignId: id, version: c.version } } }); const rendered = await this.preview(workspaceId, id, { contactId: b.contactId }); const validation = await this.readiness(workspaceId, c, tx); const capture = await tx.campaignTestCapture.create({ data: { workspaceId, campaignId: id, revisionId: revision.id, actorUserId: actor, recipient, subject: rendered.subject, html: rendered.html, plainText: rendered.plainText, validation: validation as any } }); await this.audit(tx, workspaceId, actor, 'local-capture', { campaignId: id, captureId: capture.id }); return { ...capture, externallySent: false, label: 'Prepared locally — not sent' }; }, { timeout: 30000 }); }
    async history(workspaceId: string, id: string) { await this.get(workspaceId, id); const [approvals, schedules, captures] = await Promise.all([this.db.campaignApproval.findMany({ where: { workspaceId, campaignId: id }, orderBy: { createdAt: 'desc' }, take: 50, include: { requester: { select: { email: true, displayName: true } }, reviewer: { select: { email: true, displayName: true } } } }), this.db.campaignSchedule.findMany({ where: { workspaceId, campaignId: id }, orderBy: { createdAt: 'desc' }, take: 50 }), this.db.campaignTestCapture.findMany({ where: { workspaceId, campaignId: id }, orderBy: { createdAt: 'desc' }, take: 20 })]); return { approvals, schedules, captures }; }
    async templates(workspaceId: string, q: Record<string, string>) { const search = text(q.search ?? '', 'Search', 200), category = q.category; const where: Prisma.EmailTemplateWhereInput = { workspaceId, deletedAt: null, ...(search ? { name: { contains: search, mode: 'insensitive' } } : {}), ...(category ? { category } : {}) }; const page = Math.max(1, Number(q.page) || 1); if (!Number.isSafeInteger(page))
        invalid('Invalid page'); return { system: systemTemplates.filter(t => (!search || t.name.toLowerCase().includes(search.toLowerCase())) && (!category || t.category === category)), items: await this.db.emailTemplate.findMany({ where, orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }], take: 20, skip: (page - 1) * 20 }), total: await this.db.emailTemplate.count({ where }), page }; }
    async templateSave(workspaceId: string, actor: string, role: string, id: string | null, raw: unknown) { const b = dto(raw, ['name', 'description', 'category', 'document', 'version']); const existing = id ? await this.db.emailTemplate.findFirst({ where: { workspaceId, id, deletedAt: null } }) : null; if (id && !existing)
        throw new HttpException({ message: 'Template not found' }, 404); if (role === 'EDITOR' && existing?.createdBy !== actor && existing)
        throw new HttpException({ message: 'Editors may manage only their own templates' }, 403); const r = renderEmail(b.document ?? existing?.document ?? starterDocument()); const data = { name: text(b.name ?? existing?.name, 'Template name', 200, false), description: text(b.description ?? existing?.description ?? '', 'Description', 500), category: text(b.category ?? existing?.category ?? 'Custom', 'Category', 100, false), document: r.document as any, html: r.html, plainText: r.plainText }; if (!existing)
        return this.db.emailTemplate.create({ data: { workspaceId, createdBy: actor, ...data } }); const result = await this.db.emailTemplate.updateMany({ where: { workspaceId, id: existing.id, version: version(b.version), deletedAt: null }, data: { ...data, version: { increment: 1 } } }); if (!result.count)
        conflict('Template changed. Reload before saving.'); return this.db.emailTemplate.findUniqueOrThrow({ where: { id: existing.id } }); }
    async templateDelete(workspaceId: string, actor: string, role: string, id: string, raw: unknown) { const b = dto(raw, ['version']); const template = await this.db.emailTemplate.findFirst({ where: { workspaceId, id, deletedAt: null } }); if (!template)
        throw new HttpException({ message: 'Template not found' }, 404); if (role === 'EDITOR' && template.createdBy !== actor)
        throw new HttpException({ message: 'Editors may delete only their own templates' }, 403); const result = await this.db.emailTemplate.updateMany({ where: { workspaceId, id, version: version(b.version), deletedAt: null }, data: { deletedAt: new Date(), version: { increment: 1 } } }); if (!result.count)
        conflict(); return { archived: true }; }
}
