import { Body, Controller, Get, Param, Patch, Post, Query, Req, Res, HttpException } from '@nestjs/common';
import type { Request, Response } from 'express';
import { Database } from '../database';
import { protectOrigin, session } from '../saas.controller';
import { GoogleFailure, googleConfig } from './google-api';
import { GoogleService, browserCookie, googleMessage } from './google.service';
import { OnboardingService } from './onboarding.service';
import { SendingSetupService } from '../sending/sending-setup.service';
import { fail, object } from '../sending/security';
@Controller()
export class GoogleController {
    constructor(readonly db: Database, readonly google: GoogleService, readonly onboarding: OnboardingService, readonly setup: SendingSetupService) { }
    private async access(r: Request, w: string, roles?: string[], write = false) { if (write)
        protectOrigin(r); const user = session(r); r.res?.setHeader('Cache-Control', 'no-store'); const m = await this.db.membership.findUnique({ where: { workspaceId_userId: { workspaceId: w, userId: user.sub } } }); if (!m || m.status !== 'ACTIVE' || roles && !roles.includes(m.role))
        fail('Workspace permission denied', 403); await this.setup.limit('google-api:' + w + ':' + m.userId + ':' + (write ? 'write' : 'read'), write ? 40 : 300, 60000); return m; }
    private async start(r: Request, res: Response, w: string, connectionId?: string) { const m = await this.access(r, w, ['OWNER', 'ADMIN'], true); await this.setup.limit('google-connect:' + w + ':' + m.userId, 5, 60000); try {
        const value = await this.google.begin(w, m.userId, r, connectionId);
        res.cookie(browserCookie(value.state), value.browser, { httpOnly: true, sameSite: 'lax', secure: googleConfig().redirectUri.startsWith('https:'), path: '/api/integrations/google/callback', maxAge: 600000 });
        return res.json({ authorizationUrl: value.authorizationUrl, expiresIn: value.expiresIn });
    }
    catch (e) {
        if (e instanceof GoogleFailure)
            throw new HttpException({ message: googleMessage(e.code), code: e.code }, e.httpStatus);
        throw e;
    } }
    @Get('workspaces/:workspaceId/integrations/google')
    async list(
    @Req()
    r: Request, 
    @Param('workspaceId')
    w: string) { await this.access(r, w); return { items: await this.google.list(w), configuration: this.google.configuration() }; }
    @Post('workspaces/:workspaceId/integrations/google/connect')
    connect(
    @Req()
    r: Request, 
    @Res()
    res: Response, 
    @Param('workspaceId')
    w: string) { return this.start(r, res, w); }
    @Post('workspaces/:workspaceId/integrations/google/:id/reconnect')
    reconnect(
    @Req()
    r: Request, 
    @Res()
    res: Response, 
    @Param('workspaceId')
    w: string, 
    @Param('id')
    id: string) { return this.start(r, res, w, id); }
    @Get('integrations/google/callback')
    async callback(
    @Req()
    r: Request, 
    @Res()
    res: Response, 
    @Query()
    q: Record<string, string>) { res.setHeader('Cache-Control', 'no-store'); res.setHeader('Referrer-Policy', 'no-referrer'); let result = 'connected', w = ''; try {
        const actor = session(r), outcome = await this.google.callback(r, q, actor.sub);
        w = outcome.workspaceId;
        result = outcome.status === 'CONNECTED' ? 'connected' : 'GOOGLE_OFFLINE_REQUIRED';
    }
    catch (e) {
        result = e instanceof GoogleFailure ? e.code : 'GOOGLE_REQUEST_FAILED';
    } if (typeof q.state === 'string')
        res.clearCookie(browserCookie(q.state), { path: '/api/integrations/google/callback' }); const url = new URL(googleConfig().appOrigin); url.searchParams.set('google_result', result); if (w)
        url.searchParams.set('google_workspace', w); url.hash = 'onboarding'; return res.redirect(303, url.toString()); }
    @Get('workspaces/:workspaceId/integrations/google/:id/status')
    async status(
    @Req()
    r: Request, 
    @Param('workspaceId')
    w: string, 
    @Param('id')
    id: string) { await this.access(r, w); const items = await this.google.list(w), item = items.find(c => c.id === id); if (!item)
        fail('Google account not found', 404); return item; }
    @Get('workspaces/:workspaceId/integrations/google/:id/capabilities')
    async capabilities(
    @Req()
    r: Request, 
    @Param('workspaceId')
    w: string, 
    @Param('id')
    id: string) { const status = await this.status(r, w, id); return { capabilities: status.capabilities, usage: status.usage, configuration: this.google.configuration() }; }
    @Patch('workspaces/:workspaceId/integrations/google/:id')
    async save(
    @Req()
    r: Request, 
    @Param('workspaceId')
    w: string, 
    @Param('id')
    id: string, 
    @Body()
    b: unknown) { const m = await this.access(r, w, ['OWNER', 'ADMIN'], true); await this.google.save(w, id, m.userId, b); return this.status(r, w, id); }
    @Post('workspaces/:workspaceId/integrations/google/:id/disconnect')
    async disconnect(
    @Req()
    r: Request, 
    @Param('workspaceId')
    w: string, 
    @Param('id')
    id: string, 
    @Body()
    raw: unknown) { const m = await this.access(r, w, ['OWNER', 'ADMIN'], true), b = object(raw, ['confirm']); if (b.confirm !== true)
        fail('Confirm that this Google account should be disconnected'); return this.google.disconnect(w, id, m.userId); }
    @Get('workspaces/:workspaceId/onboarding')
    async progress(
    @Req()
    r: Request, 
    @Param('workspaceId')
    w: string) { const m = await this.access(r, w); return this.onboarding.get(w, m.role, m.userId); }
    @Patch('workspaces/:workspaceId/onboarding')
    async update(
    @Req()
    r: Request, 
    @Param('workspaceId')
    w: string, 
    @Body()
    b: unknown) { const m = await this.access(r, w, ['OWNER', 'ADMIN', 'CAMPAIGN_MANAGER', 'EDITOR'], true); return this.onboarding.update(w, m.userId, b); }
    @Post('workspaces/:workspaceId/onboarding/campaign')
    async campaign(
    @Req()
    r: Request, 
    @Param('workspaceId')
    w: string, 
    @Body()
    b: unknown) { const m = await this.access(r, w, ['OWNER', 'ADMIN', 'CAMPAIGN_MANAGER', 'EDITOR'], true); return this.onboarding.createCampaign(w, m.userId, b); }
}
