import { Injectable } from '@nestjs/common';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { Database } from '../database';
import { clean, decryptCredentials, encryptCredentials, fail, hash, integer, mailbox, object, publicBase, sendingConfigured } from '../sending/security';
import { numberSetting } from '../verification/smtp';
import { GoogleApi, GoogleFailure, googleConfig, googleLiveEnabled, GOOGLE_SCOPES, GOOGLE_SEND_SCOPE } from './google-api';
type Tx = Prisma.TransactionClient;
export const googleMessages: Record<string, string> = { GOOGLE_SETUP_REQUIRED: 'Google connection setup is not available yet. Ask your workspace administrator to configure the integration.', GOOGLE_REAUTH_REQUIRED: 'Google authorization expired or was revoked. Reconnect this account.', GOOGLE_ORGANIZATION_RESTRICTED: 'Your Google Workspace administrator has restricted this app. Ask them to review access.', GOOGLE_SCOPE_REQUIRED: 'Sending permission was not granted. Reconnect and explicitly allow email sending.', GOOGLE_OFFLINE_REQUIRED: 'Google did not grant offline access. Reconnect to authorize scheduled sending.', GOOGLE_ACCOUNT_MISMATCH: 'Choose the same Google account when reconnecting. Use Connect with Google to add a different account.', GOOGLE_INVALID_STATE: 'This authorization link is invalid, expired, or belongs to a different browser session. Start Connect with Google again.', GOOGLE_AUTHORIZATION_DENIED: 'Google authorization was cancelled. No account was connected.', GOOGLE_NETWORK_FAILURE: 'Google could not be reached. Try connecting again.', GOOGLE_API_DISABLED: 'The Gmail API is disabled for the app project. Ask your administrator to enable it.', GOOGLE_QUOTA_EXHAUSTED: 'This account has reached its sending allowance. Wait for the limit to reset or use an authorized bulk email provider for a larger audience.', GOOGLE_RATE_LIMITED: 'Google is limiting requests. Sending is paused until the retry time.', GOOGLE_ACCOUNT_POLICY: 'Google has restricted sending for this account. Review the account or organization policy before reconnecting.', GOOGLE_REQUEST_FAILED: 'The Google request could not be completed. Try again or ask an administrator.' };
export function googleMessage(code: string) { return googleMessages[code] || googleMessages.GOOGLE_REQUEST_FAILED; }
export function browserCookie(state: string) { return 'campaignos_google_' + hash(state).slice(0, 16); }
export function cookie(req: any, name: string) { try {
    return decodeURIComponent((req.headers.cookie || '').split(';').map((v: string) => v.trim()).find((v: string) => v.startsWith(name + '='))?.slice(name.length + 1) || '');
}
catch {
    return '';
} }
export function googleLimits() { return { perDay: numberSetting('GOOGLE_GMAIL_ACCOUNT_DAILY_LIMIT', 50, 1, 1000), perMinute: numberSetting('GOOGLE_GMAIL_PER_MINUTE', 6, 1, 30), maxCampaign: numberSetting('GOOGLE_GMAIL_MAX_CAMPAIGN', 50, 1, 200) }; }
@Injectable()
export class GoogleService {
    constructor(readonly db: Database, readonly api: GoogleApi) { }
    configuration() { const c = googleConfig(); return { configured: c.configured, callbackUri: c.redirectUri || null, sendingEnabled: googleLiveEnabled() && sendingConfigured(), testMode: process.env.GOOGLE_GMAIL_TEST_MODE !== 'false', scope: GOOGLE_SEND_SCOPE, limits: googleLimits(), liveOAuthVerified: false, observability: 'Gmail API acceptance is not delivery. Bounce and complaint tracking are unavailable with send-only access.' }; }
    async audit(w: string, actor: string, action: string, metadata: Prisma.InputJsonValue) { await this.db.auditEvent.create({ data: { workspaceId: w, actorUserId: actor, action: 'google.' + action, metadata } }); }
    async begin(w: string, userId: string, req: any, connectionId?: string) {
        const c = googleConfig();
        if (!c.configured)
            throw new GoogleFailure('GOOGLE_SETUP_REQUIRED', 503);
        if (connectionId && !await this.db.googleEmailConnection.findFirst({ where: { id: connectionId, workspaceId: w } }))
            fail('Google account not found', 404);
        const state = randomBytes(32).toString('base64url'), browser = randomBytes(32).toString('base64url'), nonce = randomBytes(32).toString('base64url'), verifier = randomBytes(48).toString('base64url'), id = randomUUID();
        await this.db.googleOAuthState.create({ data: { id, workspaceId: w, userId, connectionId, stateHash: hash(state), browserHash: hash(browser), sessionHash: hash(cookie(req, 'saas_session')), nonceHash: hash(nonce), encryptedVerifier: encryptCredentials(w, 'google-state:' + id, { verifier }), redirectUri: c.redirectUri, expiresAt: new Date(Date.now() + 600000) } });
        const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
        for (const [key, value] of Object.entries({ client_id: c.clientId, redirect_uri: c.redirectUri, response_type: 'code', scope: GOOGLE_SCOPES.join(' '), access_type: 'offline', prompt: 'consent select_account', include_granted_scopes: 'false', state, nonce, code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256' }))
            url.searchParams.set(key, value);
        await this.audit(w, userId, 'authorization-started', { connectionId: connectionId ?? null });
        return { authorizationUrl: url.toString(), state, browser, expiresIn: 600 };
    }
    async callback(req: any, q: Record<string, string>, userId: string) {
        const c = googleConfig();
        if (!c.configured)
            throw new GoogleFailure('GOOGLE_SETUP_REQUIRED', 503);
        if (typeof q.state !== 'string' || q.state.length !== 43)
            throw new GoogleFailure('GOOGLE_INVALID_STATE');
        const state = await this.db.googleOAuthState.findUnique({ where: { stateHash: hash(q.state) } });
        if (!state || state.usedAt || state.expiresAt <= new Date() || state.userId !== userId || state.redirectUri !== c.redirectUri || state.sessionHash !== hash(cookie(req, 'saas_session')) || state.browserHash !== hash(cookie(req, browserCookie(q.state))))
            throw new GoogleFailure('GOOGLE_INVALID_STATE');
        const member = await this.db.membership.findUnique({ where: { workspaceId_userId: { workspaceId: state.workspaceId, userId } } });
        if (!member || member.status !== 'ACTIVE' || !['OWNER', 'ADMIN'].includes(member.role))
            throw new GoogleFailure('GOOGLE_INVALID_STATE');
        const consumed = await this.db.googleOAuthState.updateMany({ where: { id: state.id, usedAt: null, expiresAt: { gt: new Date() } }, data: { usedAt: new Date() } });
        if (!consumed.count)
            throw new GoogleFailure('GOOGLE_INVALID_STATE');
        if (q.error)
            throw new GoogleFailure(q.error === 'admin_policy_enforced' ? 'GOOGLE_ORGANIZATION_RESTRICTED' : 'GOOGLE_AUTHORIZATION_DENIED');
        if (typeof q.code !== 'string' || !q.code || q.code.length > 4096)
            throw new GoogleFailure('GOOGLE_INVALID_STATE');
        const verifier = decryptCredentials(state.workspaceId, 'google-state:' + state.id, state.encryptedVerifier).verifier, tokens = await this.api.exchange(q.code, verifier, state.redirectUri);
        if (typeof tokens.id_token !== 'string')
            throw new GoogleFailure('GOOGLE_IDENTITY_INVALID');
        const p = await this.api.identity(tokens.id_token);
        if (!p.nonce || hash(p.nonce) !== state.nonceHash)
            throw new GoogleFailure('GOOGLE_IDENTITY_INVALID');
        const email = mailbox(p.email), scopes = String(tokens.scope || '').split(/\s+/).filter(Boolean);
        if (!scopes.includes(GOOGLE_SEND_SCOPE))
            throw new GoogleFailure('GOOGLE_SCOPE_REQUIRED');
        const accountKey = hash('google:' + p.sub);
        let outcome: any;
        await this.db.$transaction(async (tx) => {
            await tx.$executeRaw `SELECT pg_advisory_xact_lock(hashtext(${accountKey}))`;
            const currentMember = await tx.membership.findUnique({ where: { workspaceId_userId: { workspaceId: state.workspaceId, userId } } });
            if (!currentMember || currentMember.status !== 'ACTIVE' || !['OWNER', 'ADMIN'].includes(currentMember.role))
                throw new GoogleFailure('GOOGLE_INVALID_STATE');
            let old = await tx.googleEmailConnection.findUnique({ where: { workspaceId_googleSubject: { workspaceId: state.workspaceId, googleSubject: p.sub } } });
            if (state.connectionId && old?.id !== state.connectionId)
                throw new GoogleFailure('GOOGLE_ACCOUNT_MISMATCH');
            if (old) {
                await tx.$executeRaw `SELECT pg_advisory_xact_lock(hashtext(${'google-refresh:' + old.id}))`;
                old = await tx.googleEmailConnection.findUnique({ where: { id: old.id } });
                if (old?.disconnectedAt && old.disconnectedAt > state.createdAt)
                    throw new GoogleFailure('GOOGLE_INVALID_STATE');
            }
            const id = old?.id ?? randomUUID(), relayId = old?.relayId ?? randomUUID();
            let previous: Record<string, string> = {};
            if (old?.encryptedTokens && old.status !== 'DISCONNECTED')
                try {
                    previous = decryptCredentials(state.workspaceId, 'google:' + id, old.encryptedTokens);
                }
                catch { }
            const refreshToken = typeof tokens.refresh_token === 'string' ? tokens.refresh_token : previous.refreshToken;
            const status = refreshToken ? 'CONNECTED' : 'REAUTH_REQUIRED', expiry = new Date(Date.now() + Math.min(Number(tokens.expires_in), 86400) * 1000), limits = googleLimits();
            if (!old)
                await tx.smtpRelayConnection.create({ data: { id: relayId, workspaceId: state.workspaceId, label: 'Google · ' + email, host: 'gmail.googleapis.com', port: 443, tlsMode: 'HTTPS', mode: 'GMAIL', status, testedVersion: status === 'CONNECTED' ? 1 : null, perMinute: limits.perMinute, perDay: limits.perDay, maxConnections: 1 } });
            else {
                await tx.smtpRelayConnection.update({ where: { id: relayId }, data: { label: 'Google · ' + email, enabled: true, status, testedVersion: status === 'CONNECTED' ? old.version + 1 : null, version: { increment: 1 } } });
                await this.invalidate(tx, state.workspaceId, relayId, 'GOOGLE_RECONNECTED');
            }
            outcome = await tx.googleEmailConnection.upsert({ where: { workspaceId_googleSubject: { workspaceId: state.workspaceId, googleSubject: p.sub } }, create: { id, workspaceId: state.workspaceId, connectedByUserId: userId, relayId, googleSubject: p.sub, accountKey, email, displayName: String(p.name || email.split('@')[0]).replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 200), hostedDomain: p.hd ?? null, encryptedTokens: encryptCredentials(state.workspaceId, 'google:' + id, { accessToken: tokens.access_token, ...(refreshToken ? { refreshToken } : {}) }), grantedScopes: scopes, tokenExpiresAt: expiry, status, perMinute: limits.perMinute, perDay: limits.perDay, maxCampaignSize: limits.maxCampaign, lastFailureCode: refreshToken ? null : 'GOOGLE_OFFLINE_REQUIRED' }, update: { email, displayName: String(p.name || email.split('@')[0]).replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 200), hostedDomain: p.hd ?? null, connectedByUserId: userId, encryptedTokens: encryptCredentials(state.workspaceId, 'google:' + id, { accessToken: tokens.access_token, ...(refreshToken ? { refreshToken } : {}) }), grantedScopes: scopes, tokenExpiresAt: expiry, status, version: { increment: 1 }, disconnectedAt: null, lastConnectedAt: new Date(), lastFailureCode: refreshToken ? null : 'GOOGLE_OFFLINE_REQUIRED' } });
            const identity = await tx.senderAddress.findFirst({ where: { workspaceId: state.workspaceId, relayId } });
            if (identity)
                await tx.senderAddress.update({ where: { id: identity.id }, data: { email, sendingDomainId: null, verifiedAt: new Date(), verificationStatus: 'GOOGLE_AUTHORIZED', disabledAt: null, version: { increment: 1 } } });
            else {
                const conflict = await tx.senderAddress.findUnique({ where: { workspaceId_email: { workspaceId: state.workspaceId, email } } });
                if (conflict)
                    fail('This address already has an SMTP sender. Keep it or choose a different Google account; existing sender configuration was preserved.', 409);
                await tx.senderAddress.create({ data: { workspaceId: state.workspaceId, sendingDomainId: null, relayId, email, displayName: outcome.displayName, replyTo: email, postalAddress: '', verifiedAt: new Date(), verificationStatus: 'GOOGLE_AUTHORIZED' } });
            }
            await tx.workspaceOnboarding.upsert({ where: { workspaceId: state.workspaceId }, create: { workspaceId: state.workspaceId, currentStep: 2, completedSteps: ['welcome', 'connect'] }, update: { currentStep: 2, paused: false } });
            await tx.auditEvent.create({ data: { workspaceId: state.workspaceId, actorUserId: userId, action: 'google.authorized', metadata: { connectionId: id, status, scope: GOOGLE_SEND_SCOPE } } });
        }, { timeout: 20000 });
        return { workspaceId: state.workspaceId, connectionId: outcome.id, status: outcome.status };
    }
    async invalidate(tx: Tx, w: string, relayId: string, reason: string) {
        const ids = (await tx.campaignSendJob.findMany({ where: { workspaceId: w, relayId, state: { in: ['PREPARING', 'QUEUED', 'RUNNING', 'PAUSED'] } }, select: { id: true, campaignId: true } }));
        await tx.campaignSendJob.updateMany({ where: { id: { in: ids.map(j => j.id) } }, data: { state: 'PAUSED', reason } });
        await tx.campaign.updateMany({ where: { id: { in: ids.map(j => j.campaignId) } }, data: { status: 'PAUSED' } });
        const unarmed = await tx.campaign.findMany({ where: { workspaceId: w, senderAddress: { relayId }, status: { in: ['APPROVED', 'SCHEDULED', 'IN_REVIEW'] } }, select: { id: true } });
        if (unarmed.length) {
            const campaignIds = unarmed.map(c => c.id);
            await tx.campaign.updateMany({ where: { id: { in: campaignIds } }, data: { status: 'DRAFT', approvedAt: null, approvedBy: null, scheduledAt: null } });
            await tx.campaignApproval.updateMany({ where: { campaignId: { in: campaignIds }, status: { in: ['REQUESTED', 'APPROVED'] } }, data: { status: 'INVALIDATED' } });
            await tx.campaignSchedule.updateMany({ where: { campaignId: { in: campaignIds }, status: 'SCHEDULED' }, data: { status: 'CANCELLED', cancelledAt: new Date() } });
        }
    }
    async connection(w: string, id: string, tx: Tx = this.db) { const c = await tx.googleEmailConnection.findFirst({ where: { workspaceId: w, id } }); if (!c)
        fail('Google account not found', 404); return c; }
    async usage(c: any, tx: Tx = this.db) { const now = Date.now(), limits = googleLimits(); const [day, minute, workspaceDay, control, oldest] = await Promise.all([tx.googleSendReservation.count({ where: { accountKey: c.accountKey, reservedAt: { gt: new Date(now - 86400000) } } }), tx.googleSendReservation.count({ where: { accountKey: c.accountKey, reservedAt: { gt: new Date(now - 60000) } } }), tx.googleSendReservation.count({ where: { workspaceId: c.workspaceId, reservedAt: { gt: new Date(now - 86400000) } } }), tx.googleAccountControl.findUnique({ where: { accountKey: c.accountKey } }), tx.googleSendReservation.findFirst({ where: { accountKey: c.accountKey, reservedAt: { gt: new Date(now - 86400000) } }, orderBy: { reservedAt: 'asc' }, select: { reservedAt: true } })]); return { usedLast24Hours: day, usedLastMinute: minute, workspaceUsedLast24Hours: workspaceDay, remaining: Math.max(0, Math.min(c.perDay, limits.perDay) - day), perMinute: Math.min(c.perMinute, limits.perMinute), maxCampaignSize: Math.min(c.maxCampaignSize, limits.maxCampaign), blockedUntil: control?.blockedUntil && control.blockedUntil > new Date() ? control.blockedUntil : null, blockReason: control?.blockedUntil && control.blockedUntil > new Date() ? control.reason : null, nextAllowanceAt: oldest ? new Date(oldest.reservedAt.getTime() + 86400000) : null }; }
    async list(w: string) { const rows = await this.db.googleEmailConnection.findMany({ where: { workspaceId: w }, orderBy: [{ lastConnectedAt: 'desc' }, { createdAt: 'desc' }], take: 100 }); return Promise.all(rows.map(async (c) => { const { encryptedTokens, googleSubject, accountKey, ...safe } = c; return { ...safe, hasOfflineAccess: !!encryptedTokens && c.status === 'CONNECTED', sender: await this.db.senderAddress.findFirst({ where: { workspaceId: w, relayId: c.relayId }, select: { id: true, email: true, displayName: true, replyTo: true, postalAddress: true, version: true, verificationStatus: true } }), usage: await this.usage(c), capabilities: { send: c.status === 'CONNECTED' && c.grantedScopes.includes(GOOGLE_SEND_SCOPE), liveSending: googleLiveEnabled() && sendingConfigured(), mailboxRead: false, aliases: false, confirmedDelivery: false, bounces: false, complaints: false, primaryAddressOnly: true } }; })); }
    async authorizedReplyTo(w: string, value: string, tx: Tx = this.db) { const found = await tx.senderAddress.findFirst({ where: { workspaceId: w, email: value, disabledAt: null, verifiedAt: { not: null }, OR: [{ verificationStatus: 'MAILBOX_CONFIRMED' }, { verificationStatus: 'GOOGLE_AUTHORIZED', relay: { googleConnection: { status: 'CONNECTED' } } }] } }); return !!found; }
    async save(w: string, id: string, actor: string, raw: unknown) { const b = object(raw, ['version', 'displayName', 'replyTo', 'postalAddress', 'perDay', 'perMinute', 'maxCampaignSize']); const c = await this.connection(w, id); if (b.version !== c.version)
        fail('Google account changed. Reload before saving.', 409); const limits = googleLimits(), replyTo = mailbox(b.replyTo ?? c.email); if (!await this.authorizedReplyTo(w, replyTo))
        fail('Reply-to must be an authorized sender in this workspace'); return this.db.$transaction(async (tx) => { await tx.$executeRaw `SELECT pg_advisory_xact_lock(hashtext(${'google-refresh:' + id}))`; const changed = await tx.googleEmailConnection.updateMany({ where: { id, workspaceId: w, version: c.version }, data: { version: { increment: 1 }, displayName: clean(b.displayName ?? c.displayName, 'sender name', 200, true), perDay: integer(b.perDay, c.perDay, 1, limits.perDay), perMinute: integer(b.perMinute, c.perMinute, 1, limits.perMinute), maxCampaignSize: integer(b.maxCampaignSize, c.maxCampaignSize, 1, limits.maxCampaign) } }); if (!changed.count)
        fail('Google account changed', 409); await tx.smtpRelayConnection.update({ where: { id: c.relayId }, data: { version: { increment: 1 }, testedVersion: c.status === 'CONNECTED' ? c.version + 1 : null, perDay: integer(b.perDay, c.perDay, 1, limits.perDay), perMinute: integer(b.perMinute, c.perMinute, 1, limits.perMinute) } }); await tx.senderAddress.updateMany({ where: { workspaceId: w, relayId: c.relayId }, data: { displayName: clean(b.displayName ?? c.displayName, 'sender name', 200, true), replyTo, postalAddress: clean(b.postalAddress, 'marketing postal address', 500, true), version: { increment: 1 } } }); await this.invalidate(tx, w, c.relayId, 'GOOGLE_SETTINGS_CHANGED'); await tx.auditEvent.create({ data: { workspaceId: w, actorUserId: actor, action: 'google.settings-updated', metadata: { connectionId: id } } }); return { saved: true }; }); }
    async disconnect(w: string, id: string, actor: string) { const c = await this.connection(w, id); let refreshToken = ''; await this.db.$transaction(async (tx) => { await tx.$executeRaw `SELECT pg_advisory_xact_lock(hashtext(${'google-refresh:' + id}))`; const current = await this.connection(w, id, tx); if (current.encryptedTokens)
        try {
            const tokens = decryptCredentials(w, 'google:' + id, current.encryptedTokens);
            refreshToken = tokens.refreshToken || tokens.accessToken || '';
        }
        catch { } await tx.googleEmailConnection.update({ where: { id }, data: { encryptedTokens: null, tokenExpiresAt: null, status: 'DISCONNECTED', disconnectedAt: new Date(), version: { increment: 1 } } }); await tx.smtpRelayConnection.update({ where: { id: c.relayId }, data: { enabled: false, status: 'DISCONNECTED', testedVersion: null, version: { increment: 1 } } }); await tx.senderAddress.updateMany({ where: { workspaceId: w, relayId: c.relayId }, data: { verifiedAt: null, verificationStatus: 'DISCONNECTED', version: { increment: 1 } } }); await tx.googleOAuthState.updateMany({ where: { workspaceId: w, usedAt: null }, data: { usedAt: new Date() } }); await this.invalidate(tx, w, c.relayId, 'GOOGLE_DISCONNECTED'); }); const revoked = refreshToken ? await this.api.revoke(refreshToken) : true; await this.audit(w, actor, 'disconnected', { connectionId: id, remoteRevocationConfirmed: revoked }); return { disconnected: true, remoteRevocationConfirmed: revoked, message: revoked ? 'Google connection removed.' : 'Local credentials were cleared. Google revocation could not be confirmed; remove Campaign Genz access in your Google Account permissions.' }; }
    async accessToken(w: string, relayId: string) {
        let failed = '';
        const token = await this.db.$transaction(async (tx) => {
            const initial = await tx.googleEmailConnection.findFirst({ where: { workspaceId: w, relayId } });
            if (!initial)
                throw new GoogleFailure('GOOGLE_REAUTH_REQUIRED');
            await tx.$executeRaw `SELECT pg_advisory_xact_lock(hashtext(${'google-refresh:' + initial.id}))`;
            const c = await this.connection(w, initial.id, tx);
            if (c.status !== 'CONNECTED' || !c.encryptedTokens)
                throw new GoogleFailure('GOOGLE_REAUTH_REQUIRED');
            let stored: Record<string, string>;
            try {
                stored = decryptCredentials(w, 'google:' + c.id, c.encryptedTokens);
            }
            catch {
                throw new GoogleFailure('GOOGLE_SETUP_REQUIRED');
            }
            if (c.tokenExpiresAt && c.tokenExpiresAt.getTime() > Date.now() + 60000 && stored.accessToken)
                return stored.accessToken;
            if (!stored.refreshToken)
                throw new GoogleFailure('GOOGLE_OFFLINE_REQUIRED');
            try {
                const fresh = await this.api.refresh(stored.refreshToken);
                if (fresh.scope && !String(fresh.scope).split(/\s+/).includes(GOOGLE_SEND_SCOPE))
                    throw new GoogleFailure('GOOGLE_SCOPE_REQUIRED');
                await tx.googleEmailConnection.update({ where: { id: c.id }, data: { encryptedTokens: encryptCredentials(w, 'google:' + c.id, { accessToken: fresh.access_token, refreshToken: fresh.refresh_token || stored.refreshToken }), tokenExpiresAt: new Date(Date.now() + Math.min(Number(fresh.expires_in), 86400) * 1000), lastFailureCode: null } });
                return fresh.access_token as string;
            }
            catch (e) {
                const code = e instanceof GoogleFailure ? e.code : 'GOOGLE_REQUEST_FAILED';
                if (['GOOGLE_REAUTH_REQUIRED', 'GOOGLE_ORGANIZATION_RESTRICTED', 'GOOGLE_SCOPE_REQUIRED'].includes(code)) {
                    await tx.googleEmailConnection.update({ where: { id: c.id }, data: { status: 'REAUTH_REQUIRED', encryptedTokens: null, tokenExpiresAt: null, lastFailureCode: code } });
                    await tx.smtpRelayConnection.update({ where: { id: relayId }, data: { status: 'REAUTH_REQUIRED', testedVersion: null } });
                    await this.invalidate(tx, w, relayId, code);
                    failed = code;
                    return '';
                }
                throw e;
            }
        }, { timeout: 25000 });
        if (failed)
            throw new GoogleFailure(failed);
        return token;
    }
    async problems(job: any, tx: Tx, setting: any, quota = true) { const errors: string[] = [], c = await tx.googleEmailConnection.findFirst({ where: { workspaceId: job.workspaceId, relayId: job.relayId } }); if (!c || c.status !== 'CONNECTED')
        return ['GOOGLE_REAUTH_REQUIRED']; if (!c.grantedScopes.includes(GOOGLE_SEND_SCOPE))
        errors.push('GOOGLE_SCOPE_REQUIRED'); if (!googleLiveEnabled() || !googleConfig().configured || !sendingConfigured() || !setting.smtpEnabled)
        errors.push('GOOGLE_SENDING_DISABLED'); if (job.sender.email !== c.email || job.sender.verificationStatus !== 'GOOGLE_AUTHORIZED')
        errors.push('GOOGLE_SENDER_NOT_AUTHORIZED'); const reply = job.snapshot?.sender?.replyTo; if (reply && !await this.authorizedReplyTo(job.workspaceId, reply, tx))
        errors.push('GOOGLE_REPLY_TO_NOT_AUTHORIZED'); const usage = await this.usage(c, tx); if (usage.blockedUntil)
        errors.push(usage.blockReason || 'GOOGLE_RATE_LIMITED'); if (quota && (!usage.remaining || usage.workspaceUsedLast24Hours >= setting.perDay))
        errors.push('GOOGLE_QUOTA_EXHAUSTED'); if (quota) {
        const bucket = await tx.sendRateBucket.findUnique({ where: { key: 'delivery:workspace-day:' + job.workspaceId } });
        if (bucket && bucket.resetAt > new Date() && bucket.count >= setting.perDay)
            errors.push('DAILY_SUBMISSION_LIMIT_REACHED');
    } try {
        publicBase('SMTP');
    }
    catch {
        errors.push('PUBLIC_HTTPS_UNSUBSCRIBE_ORIGIN_REQUIRED');
    } return errors; }
    async checkAudience(tx: Tx, job: any, total: number) { const c = await tx.googleEmailConnection.findFirstOrThrow({ where: { workspaceId: job.workspaceId, relayId: job.relayId } }), u = await this.usage(c, tx), setting = await tx.workspaceSendingSetting.findUniqueOrThrow({ where: { workspaceId: job.workspaceId } }), bucket = await tx.sendRateBucket.findUnique({ where: { key: 'delivery:workspace-day:' + job.workspaceId } }); const available = Math.min(u.remaining, setting.perDay - u.workspaceUsedLast24Hours, setting.perDay - (bucket && bucket.resetAt > new Date() ? bucket.count : 0)); if (total > u.maxCampaignSize || total > available)
        fail('Gmail audience exceeds the available sending allowance. Choose a smaller consented segment or an authorized dedicated bulk email provider.'); }
    async reserve(tx: Tx, job: any, r: any, setting: any) { const c = await tx.googleEmailConnection.findFirstOrThrow({ where: { workspaceId: job.workspaceId, relayId: job.relayId } }), u = await this.usage(c, tx); if (!u.remaining || u.workspaceUsedLast24Hours >= setting.perDay || u.blockedUntil) {
        await tx.campaignSendJob.update({ where: { id: job.id }, data: { state: 'PAUSED', reason: u.blockReason || 'GOOGLE_QUOTA_EXHAUSTED' } });
        await tx.campaign.update({ where: { id: job.campaignId }, data: { status: 'PAUSED' } });
        return false;
    } if (u.usedLastMinute >= u.perMinute)
        return false; if (await tx.campaignRecipient.count({ where: { state: 'SENDING', leaseUntil: { gt: new Date() }, job: { relay: { googleConnection: { accountKey: c.accountKey } } } } }))
        return false; await tx.googleSendReservation.create({ data: { id: r.id + ':' + (r.attemptCount + 1), workspaceId: job.workspaceId, connectionId: c.id, recipientId: r.id, accountKey: c.accountKey } }); return true; }
    async applyResult(tx: Tx, job: any, result: any) {
        const c = await tx.googleEmailConnection.findFirstOrThrow({ where: { workspaceId: job.workspaceId, relayId: job.relayId } });
        if (result.state === 'ACCEPTED_BY_PROVIDER') {
            await tx.googleEmailConnection.update({ where: { id: c.id }, data: { lastSuccessfulApiAt: new Date(), lastFailureCode: null } });
            return;
        }
        if (result.errorCode)
            await tx.googleEmailConnection.update({ where: { id: c.id }, data: { lastFailureCode: result.errorCode } });
        if (['GOOGLE_RATE_LIMITED', 'GOOGLE_QUOTA_EXHAUSTED'].includes(result.errorCode)) {
            await tx.googleAccountControl.upsert({ where: { accountKey: c.accountKey }, create: { accountKey: c.accountKey, blockedUntil: new Date(Date.now() + result.retryAfterMs), reason: result.errorCode }, update: { blockedUntil: new Date(Date.now() + result.retryAfterMs), reason: result.errorCode } });
        }
        else if (result.policy) {
            await tx.googleEmailConnection.update({ where: { id: c.id }, data: { status: result.errorCode === 'GOOGLE_REAUTH_REQUIRED' ? 'REAUTH_REQUIRED' : 'ERROR' } });
            await tx.smtpRelayConnection.update({ where: { id: c.relayId }, data: { status: result.errorCode, testedVersion: null } });
        }
    }
}
