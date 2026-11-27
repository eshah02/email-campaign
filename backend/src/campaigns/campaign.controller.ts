import { Body, Controller, Delete, Get, HttpException, Param, Patch, Post, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { Database } from '../database';
import { protectOrigin, session } from '../saas.controller';
import { CampaignService } from './campaign.service';
import { invalid, record, renderEmail, allowedTokens } from './email-document';
import { SendingService } from '../sending/sending.service';
const writers = ['OWNER', 'ADMIN', 'CAMPAIGN_MANAGER', 'EDITOR'];
const managers = ['OWNER', 'ADMIN', 'CAMPAIGN_MANAGER'];
@Controller('workspaces/:workspaceId')
export class CampaignController {
    constructor(private readonly db: Database, private readonly campaigns: CampaignService, private readonly sending: SendingService) { }
    private async access(req: Request, workspaceId: string, roles?: string[], write = false) { if (write)
        protectOrigin(req); const actor = session(req); req.res?.setHeader('Cache-Control', 'private, no-store'); const m = await this.db.membership.findUnique({ where: { workspaceId_userId: { workspaceId, userId: actor.sub } } }); if (!m || m.status !== 'ACTIVE' || roles && !roles.includes(m.role))
        throw new HttpException({ message: 'Campaign access denied' }, 403); return m; }
    @Get('campaigns')
    async list(
    @Req()
    r: Request, 
    @Param('workspaceId')
    w: string, 
    @Query()
    q: Record<string, string>) { await this.access(r, w); return this.campaigns.list(w, q); }
    @Post('campaigns')
    async create(
    @Req()
    r: Request, 
    @Param('workspaceId')
    w: string, 
    @Body()
    b: unknown) { const m = await this.access(r, w, writers, true); return this.campaigns.create(w, m.userId, b); }
    @Get('campaigns/settings')
    async settings(
    @Req()
    r: Request, 
    @Param('workspaceId')
    w: string) { await this.access(r, w); return {...await this.db.workspace.findUniqueOrThrow({ where: { id: w }, select: { campaignSeparationOfDuties: true } }),personalizationTokens:allowedTokens()}; }
    @Patch('campaigns/settings')
    async policy(
    @Req()
    r: Request, 
    @Param('workspaceId')
    w: string, 
    @Body()
    raw: unknown) { const m = await this.access(r, w, ['OWNER', 'ADMIN'], true); const b = record(raw); if (Object.keys(b).length !== 1 || typeof b.campaignSeparationOfDuties !== 'boolean')
        invalid('Supply campaignSeparationOfDuties boolean'); return this.db.$transaction(async (tx) => { const result = await tx.workspace.update({ where: { id: w }, data: { campaignSeparationOfDuties: b.campaignSeparationOfDuties }, select: { campaignSeparationOfDuties: true } }); await tx.auditEvent.create({ data: { workspaceId: w, actorUserId: m.userId, action: 'campaign.policy', metadata: result } }); return result; }); }
    @Get('campaigns/senders')
    async senders(
    @Req()
    r: Request, 
    @Param('workspaceId')
    w: string) { await this.access(r, w); return { items: (await this.db.senderAddress.findMany({ where: { workspaceId: w }, include: { sendingDomain: true,relay:{select:{id:true,label:true,mode:true,googleConnection:{select:{email:true,status:true,perDay:true,perMinute:true}}}} }, orderBy: { email: 'asc' } })).map(({confirmationHash,classificationNote,confirmationUserId,...safe})=>safe), configurationAvailable: true, message: 'Manage verified domains, mailbox confirmation, and relay associations in Sending infrastructure.' }; }
    @Get('campaigns/:id')
    async get(
    @Req()
    r: Request, 
    @Param('workspaceId')
    w: string, 
    @Param('id')
    id: string) { await this.access(r, w); return this.campaigns.get(w, id); }
    @Patch('campaigns/:id')
    async patch(
    @Req()
    r: Request, 
    @Param('workspaceId')
    w: string, 
    @Param('id')
    id: string, 
    @Body()
    b: unknown) { const m = await this.access(r, w, writers, true); return this.campaigns.patch(w, id, m.userId, b); }
    @Delete('campaigns/:id')
    async remove(
    @Req()
    r: Request, 
    @Param('workspaceId')
    w: string, 
    @Param('id')
    id: string, 
    @Body()
    b: unknown) { const m = await this.access(r, w, managers, true); return this.campaigns.remove(w, id, m.userId, b); }
    @Post('campaigns/:id/duplicate')
    async duplicate(
    @Req()
    r: Request, 
    @Param('workspaceId')
    w: string, 
    @Param('id')
    id: string) { const m = await this.access(r, w, writers, true); return this.campaigns.duplicate(w, id, m.userId); }
    @Get('campaigns/:id/revisions')
    async revisions(
    @Req()
    r: Request, 
    @Param('workspaceId')
    w: string, 
    @Param('id')
    id: string, 
    @Query()
    q: Record<string, string>) { await this.access(r, w); return this.campaigns.revisions(w, id, q); }
    @Post('campaigns/:id/restore')
    async restore(
    @Req()
    r: Request, 
    @Param('workspaceId')
    w: string, 
    @Param('id')
    id: string, 
    @Body()
    b: unknown) { const m = await this.access(r, w, writers, true); return this.campaigns.restore(w, id, m.userId, b); }
    @Get('campaigns/:id/history')
    async history(
    @Req()
    r: Request, 
    @Param('workspaceId')
    w: string, 
    @Param('id')
    id: string) { await this.access(r, w); return this.campaigns.history(w, id); }
    @Post('campaigns/:id/preview')
    async preview(
    @Req()
    r: Request, 
    @Param('workspaceId')
    w: string, 
    @Param('id')
    id: string, 
    @Body()
    b: unknown) { await this.access(r, w, undefined, true); return this.campaigns.preview(w, id, b); }
    @Post('campaigns/:id/validate')
    async validate(
    @Req()
    r: Request, 
    @Param('workspaceId')
    w: string, 
    @Param('id')
    id: string) { await this.access(r, w, undefined, true); return this.campaigns.readiness(w, await this.campaigns.get(w, id)); }
    @Get('campaigns/:id/audience')
    async audience(
    @Req()
    r: Request, 
    @Param('workspaceId')
    w: string, 
    @Param('id')
    id: string) { await this.access(r, w); return this.campaigns.audience(w, await this.campaigns.get(w, id)); }
    @Post('campaigns/:id/captures')
    async capture(
    @Req()
    r: Request, 
    @Param('workspaceId')
    w: string, 
    @Param('id')
    id: string, 
    @Body()
    b: unknown) { const m = await this.access(r, w, writers, true); return this.campaigns.capture(w, id, m.userId, b); }
    @Post('campaigns/:id/:action')
    async transition(
    @Req()
    r: Request, 
    @Param('workspaceId')
    w: string, 
    @Param('id')
    id: string, 
    @Param('action')
    action: string, 
    @Body()
    b: unknown) { if (!['request-approval', 'approve', 'reject', 'schedule', 'unschedule', 'cancel','send','pause','resume'].includes(action))
        throw new HttpException({ message: 'Action not found' }, 404); const m = await this.access(r, w, action === 'request-approval' ? writers : managers, true);
        if(action==='send')return this.sending.start(w,id,m.userId,b);
        if(['pause','resume'].includes(action)||action==='cancel'&&await this.db.campaignSendJob.count({where:{workspaceId:w,campaignId:id,state:{in:['PREPARING','QUEUED','RUNNING','PAUSED']}}}))return this.sending.control(w,id,m.userId,action);
        return this.campaigns.transition(w, id, m.userId, action, b); }
    @Get('templates')
    async templates(
    @Req()
    r: Request, 
    @Param('workspaceId')
    w: string, 
    @Query()
    q: Record<string, string>) { await this.access(r, w); return this.campaigns.templates(w, q); }
    @Post('templates/preview')
    async templatePreview(
    @Req()
    r: Request, 
    @Param('workspaceId')
    w: string, 
    @Body()
    b: unknown) { await this.access(r, w, undefined, true); const raw = record(b); if (Object.keys(raw).length !== 1 || !raw.document)
        invalid('Supply a template document'); return renderEmail(raw.document); }
    @Post('templates')
    async templateCreate(
    @Req()
    r: Request, 
    @Param('workspaceId')
    w: string, 
    @Body()
    b: unknown) { const m = await this.access(r, w, writers, true); return this.campaigns.templateSave(w, m.userId, m.role, null, b); }
    @Patch('templates/:id')
    async templatePatch(
    @Req()
    r: Request, 
    @Param('workspaceId')
    w: string, 
    @Param('id')
    id: string, 
    @Body()
    b: unknown) { const m = await this.access(r, w, writers, true); return this.campaigns.templateSave(w, m.userId, m.role, id, b); }
    @Delete('templates/:id')
    async templateDelete(
    @Req()
    r: Request, 
    @Param('workspaceId')
    w: string, 
    @Param('id')
    id: string, 
    @Body()
    b: unknown) { const m = await this.access(r, w, writers, true); return this.campaigns.templateDelete(w, m.userId, m.role, id, b); }
}
