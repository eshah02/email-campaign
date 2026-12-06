import { gateStopped, isGateStop } from '../sending/dispatch-gate';
import { Injectable } from '@nestjs/common';
import nodemailer from 'nodemailer';
import type { SendMailOptions } from 'nodemailer';
import { GoogleApi, GoogleFailure, googleLiveEnabled } from './google-api';
import { GoogleService } from './google.service';
import { mailbox } from '../sending/security';
import { outboundMessage } from '../sending/outbound-headers';
import type { RelayResult } from '../sending/relay-adapter';
export function gmailFailure(status: number, body: any, retryAfterMs = 0): RelayResult {
    const reason = String(body?.error?.errors?.[0]?.reason || body?.error?.status || '');
    if (status === 429 || status === 403 && ['rateLimitExceeded', 'userRateLimitExceeded', 'quotaExceeded', 'dailyLimitExceeded'].includes(reason)) {
        const daily = reason === 'dailyLimitExceeded' || /daily|sending limit/i.test(String(body?.error?.message || ''));
        return { state: 'DEFERRED', httpStatus: status, errorCode: daily ? 'GOOGLE_QUOTA_EXHAUSTED' : 'GOOGLE_RATE_LIMITED', policy: true, retryAfterMs: Math.max(daily ? 86400000 : 60000, retryAfterMs) };
    }
    if (status === 401)
        return { state: 'FAILED', httpStatus: status, errorCode: 'GOOGLE_REAUTH_REQUIRED', policy: true };
    if (status === 403)
        return { state: 'FAILED', httpStatus: status, errorCode: ['accessNotConfigured', 'SERVICE_DISABLED'].includes(reason) ? 'GOOGLE_API_DISABLED' : reason === 'domainPolicy' ? 'GOOGLE_ORGANIZATION_RESTRICTED' : 'GOOGLE_ACCOUNT_POLICY', policy: true };
    // A messages.send 5xx/timeout may follow provider acceptance. It has no idempotency key.
    if (status >= 500)
        return { state: 'UNKNOWN', httpStatus: status, errorCode: 'GOOGLE_SUBMISSION_UNCERTAIN' };
    return { state: 'FAILED', httpStatus: status, errorCode: 'GOOGLE_MESSAGE_REJECTED' };
}
@Injectable()
export class GmailAdapter {
    constructor(readonly google: GoogleService, readonly api: GoogleApi) { }
    async deliver(relay: any, message: SendMailOptions, onSubmit: () => Promise<void>): Promise<RelayResult> {
        let submitted = false;
        try {
            if (!googleLiveEnabled())
                return { state: 'FAILED', errorCode: 'GOOGLE_SENDING_DISABLED', policy: true };
            const c = await this.google.db.googleEmailConnection.findFirst({ where: { workspaceId: relay.workspaceId, relayId: relay.id, status: 'CONNECTED' } });
            if (!c)
                throw new GoogleFailure('GOOGLE_REAUTH_REQUIRED');
            const from = typeof message.from === 'object' && !Array.isArray(message.from) ? message.from.address : '';
            if (!from || mailbox(from) !== c.email)
                throw new GoogleFailure('GOOGLE_SENDER_NOT_AUTHORIZED');
            const access = await this.google.accessToken(c.workspaceId, relay.id), transport = nodemailer.createTransport({ streamTransport: true, buffer: true, newline: 'windows', disableFileAccess: true, disableUrlAccess: true });
            let mime: Buffer;
            try {
                const rendered = await transport.sendMail({ ...outboundMessage(message), disableFileAccess: true, disableUrlAccess: true });
                mime = Buffer.isBuffer(rendered.message) ? rendered.message : Buffer.from(String(rendered.message));
            }
            finally {
                transport.close();
            }
            if (mime.length > 5000000)
                return { state: 'FAILED', errorCode: 'GOOGLE_MESSAGE_TOO_LARGE' };
            await onSubmit();
            submitted = true;
            const result = await this.api.request('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', { method: 'POST', headers: { Authorization: 'Bearer ' + access, 'Content-Type': 'application/json' }, body: JSON.stringify({ raw: mime.toString('base64url') }) }, 20000);
            if (result.status !== 200)
                return gmailFailure(result.status, result.body, result.retryAfterMs);
            if (typeof result.body?.id !== 'string' || !result.body.id || result.body.id.length > 300)
                return { state: 'UNKNOWN', httpStatus: 200, errorCode: 'GOOGLE_SUBMISSION_UNCERTAIN' };
            return { state: 'ACCEPTED_BY_PROVIDER', httpStatus: 200, providerMessageId: result.body.id, response: 'Accepted by Gmail API; recipient delivery is not confirmed' };
        }
        catch (e) {
            if (submitted)
                return { state: 'UNKNOWN', errorCode: 'GOOGLE_SUBMISSION_UNCERTAIN' };
            // Phase 7C: the dispatch gate stopped this message before submission; nothing was sent.
            if (isGateStop(e))
                return { ...gateStopped };
            const code = e instanceof GoogleFailure ? e.code : 'GOOGLE_REQUEST_FAILED';
            return { state: ['GOOGLE_NETWORK_FAILURE', 'GOOGLE_RATE_LIMITED'].includes(code) ? 'DEFERRED' : 'FAILED', errorCode: code, retryAfterMs: e instanceof GoogleFailure ? e.retryAfterMs : 0, policy: ['GOOGLE_RATE_LIMITED', 'GOOGLE_REAUTH_REQUIRED', 'GOOGLE_OFFLINE_REQUIRED', 'GOOGLE_SCOPE_REQUIRED', 'GOOGLE_SETUP_REQUIRED', 'GOOGLE_ORGANIZATION_RESTRICTED', 'GOOGLE_SENDER_NOT_AUTHORIZED'].includes(code) };
        }
    }
}
