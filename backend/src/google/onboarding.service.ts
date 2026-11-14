import { Injectable } from '@nestjs/common';
import { Database } from '../database';
import { GoogleService } from './google.service';
import { CampaignService } from '../campaigns/campaign.service';
import { SendingService } from '../sending/sending.service';
import { object, integer, clean, fail } from '../sending/security';
import { systemTemplates } from '../campaigns/email-document';
export const onboardingSteps = ['welcome', 'connect', 'sender', 'contacts', 'campaign', 'readiness'];
@Injectable()
export class OnboardingService {
    constructor(readonly db: Database, readonly google: GoogleService, readonly campaigns: CampaignService, readonly sending: SendingService) { }
    async get(w: string, role: string, actor: string) {
        const [progress, workspace, accounts, contacts, consented] = await Promise.all([this.db.workspaceOnboarding.upsert({ where: { workspaceId: w }, create: { workspaceId: w }, update: {} }), this.db.workspace.findUniqueOrThrow({ where: { id: w }, select: { name: true } }), this.google.list(w), this.db.contact.count({ where: { workspaceId: w } }), this.db.contact.count({ where: { workspaceId: w, status: 'SUBSCRIBED', consentAt: { not: null }, consentEvents: { some: { status: 'SUBSCRIBED', source: { not: '' } } } } })]);
        const campaign = progress.campaignId ? await this.db.campaign.findFirst({ where: { workspaceId: w, id: progress.campaignId, deletedAt: null }, select: { id: true, name: true, status: true, version: true, subject: true, senderAddressId: true, segmentId: true } }) : null;
        const [content, delivery] = campaign ? await Promise.all([this.campaigns.readiness(w, await this.campaigns.get(w, campaign.id)), this.sending.delivery(w, campaign.id, {}, role, actor)]) : [null, null];
        return { workspace, progress, accounts, configuration: this.google.configuration(), contacts, consentedContacts: consented, campaign, readiness: content ? { accountConnected: !!accounts.some(a => a.status === 'CONNECTED'), senderAuthorized: !content.errors.some(e => e.code === 'SENDER_UNVERIFIED'), eligibleAudience: content.audience.eligible, contentValid: content.contentReady, unsubscribeConfigured: !content.errors.some(e => e.code === 'UNSUBSCRIBE_REQUIRED'), approved: !content.errors.some(e => e.code === 'APPROVAL_REQUIRED'), sendingAllowed: !!delivery?.actions.start, blockers: delivery?.blockers ?? [] } : null, templates: systemTemplates.map(t => ({ id: t.id, name: t.name, description: t.description, category: t.category })) };
    }
    async update(w: string, actor: string, raw: unknown) {
        const b = object(raw, ['currentStep', 'complete', 'skip', 'paused', 'campaignId']);
        const data: any = {};
        if (b.currentStep !== undefined)
            data.currentStep = integer(b.currentStep, 0, 0, 5);
        if (b.paused !== undefined) {
            if (typeof b.paused !== 'boolean')
                fail('Invalid onboarding pause');
            data.paused = b.paused;
        }
        if (b.campaignId !== undefined) {
            const id = clean(b.campaignId, 'campaign', 100, true);
            await this.campaigns.get(w, id);
            data.campaignId = id;
        }
        for (const key of ['complete', 'skip'])
            if (b[key] !== undefined && !onboardingSteps.includes(b[key]))
                fail('Invalid onboarding step');
        return this.db.$transaction(async (tx) => { await tx.$executeRaw `SELECT pg_advisory_xact_lock(hashtext(${'onboarding:' + w}))`; const current = await tx.workspaceOnboarding.upsert({ where: { workspaceId: w }, create: { workspaceId: w }, update: {} }); if (b.complete)
            data.completedSteps = [...new Set([...current.completedSteps, b.complete])]; if (b.skip)
            data.skippedSteps = [...new Set([...current.skippedSteps, b.skip])]; return tx.workspaceOnboarding.update({ where: { workspaceId: w }, data }); });
    }
    async createCampaign(w: string, actor: string, raw: unknown) { const b = object(raw, ['name', 'templateId']); const template = systemTemplates.find(t => t.id === b.templateId); if (!template)
        fail('Choose an available original template'); const sender = await this.db.senderAddress.findFirst({ where: { workspaceId: w, disabledAt: null, verificationStatus: 'GOOGLE_AUTHORIZED', relay: { googleConnection: { status: 'CONNECTED' } } }, orderBy: { updatedAt: 'desc' } }); const campaign = await this.campaigns.create(w, actor, { ...(sender ? { senderAddressId: sender.id, senderName: sender.displayName, replyTo: sender.replyTo } : {}), name: clean(b.name, 'campaign name', 200, true), subject: '', systemTemplateKey: template.id, document: template.document }); await this.db.workspaceOnboarding.upsert({ where: { workspaceId: w }, create: { workspaceId: w, currentStep: 5, campaignId: campaign.id, completedSteps: ['campaign'] }, update: { currentStep: 5, campaignId: campaign.id, completedSteps: { push: 'campaign' } } }); return campaign; }
}
