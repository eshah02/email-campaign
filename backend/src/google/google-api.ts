import { OAuth2Client } from 'google-auth-library';
import { Injectable } from '@nestjs/common';
import { encryptionConfigured } from '../sending/security';
export const GOOGLE_SEND_SCOPE = 'https://www.googleapis.com/auth/gmail.send';
export const GOOGLE_SCOPES = ['openid', 'email', 'profile', GOOGLE_SEND_SCOPE];
export class GoogleFailure extends Error {
    constructor(readonly code: string, readonly httpStatus = 400, readonly retryAfterMs = 0) { super(code); }
}
export function googleConfig() {
    const clientId = process.env.GOOGLE_OAUTH_CLIENT_ID || '', clientSecret = process.env.GOOGLE_OAUTH_CLIENT_SECRET || '';
    const appOrigin = process.env.APP_ORIGIN || 'http://localhost:3000';
    let redirectUri = '';
    try {
        const app = new URL(appOrigin), redirect = new URL(process.env.GOOGLE_OAUTH_REDIRECT_URI || app.origin + '/api/integrations/google/callback');
        if (app.username || app.password || app.pathname !== '/' || app.search || app.hash || redirect.origin !== app.origin || redirect.pathname !== '/api/integrations/google/callback' || redirect.search || redirect.hash || redirect.username || redirect.password)
            throw Error();
        if (app.protocol !== 'https:' && !(process.env.NODE_ENV !== 'production' && app.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(app.hostname)))
            throw Error();
        redirectUri = redirect.href;
    }
    catch { }
    return { clientId, clientSecret, redirectUri, appOrigin: redirectUri ? new URL(redirectUri).origin : 'http://localhost:3000', configured: !!clientId && !!clientSecret && !!redirectUri && encryptionConfigured() };
}
export function googleLiveEnabled() { return process.env.ENABLE_CAMPAIGN_SENDING === 'true' && process.env.GOOGLE_GMAIL_SENDING_ENABLED === 'true' && process.env.GOOGLE_GMAIL_TEST_MODE === 'false'; }
export function googleReason(error: any) { const known = error instanceof GoogleFailure ? error.code : 'GOOGLE_REQUEST_FAILED'; return known; }
@Injectable()
export class GoogleApi {
    // Tests inject this transport in process; endpoints cannot be overridden by HTTP or env.
    fetcher: typeof fetch = fetch;
    async request(url: string, init: RequestInit, timeout = 15000): Promise<{
        status: number;
        body: any;
        retryAfterMs: number;
    }> {
        const controller = new AbortController(), timer = setTimeout(() => controller.abort(), timeout);
        try {
            const response = await this.fetcher(url, { ...init, signal: controller.signal, redirect: 'error' });
            const reader = response.body?.getReader();
            if (!reader)
                throw new GoogleFailure('GOOGLE_INVALID_RESPONSE');
            const chunks: Uint8Array[] = [];
            let size = 0;
            try {
                while (true) {
                    const part = await reader.read();
                    if (part.done)
                        break;
                    size += part.value.length;
                    if (size > 131072) {
                        await reader.cancel();
                        throw new GoogleFailure('GOOGLE_INVALID_RESPONSE');
                    }
                    chunks.push(part.value);
                }
            }
            finally {
                reader.releaseLock();
            }
            let body: any;
            try {
                body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
            }
            catch {
                throw new GoogleFailure('GOOGLE_INVALID_RESPONSE');
            }
            const raw = response.headers.get('retry-after') || '', seconds = /^\d+$/.test(raw) ? Number(raw) : Math.ceil((Date.parse(raw) - Date.now()) / 1000);
            return { status: response.status, body, retryAfterMs: Number.isFinite(seconds) ? Math.max(0, Math.min(86400000, seconds * 1000)) : 0 };
        }
        catch (e) {
            if (e instanceof GoogleFailure)
                throw e;
            throw new GoogleFailure('GOOGLE_NETWORK_FAILURE', 503);
        }
        finally {
            clearTimeout(timer);
        }
    }
    async token(fields: Record<string, string>) {
        const c = googleConfig();
        if (!c.configured)
            throw new GoogleFailure('GOOGLE_SETUP_REQUIRED', 503);
        const r = await this.request('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ ...fields, client_id: c.clientId, client_secret: c.clientSecret }).toString() });
        if (r.status === 429)
            throw new GoogleFailure('GOOGLE_RATE_LIMITED', 429, Math.max(60000, r.retryAfterMs));
        if (r.status >= 500)
            throw new GoogleFailure('GOOGLE_NETWORK_FAILURE', 503, r.retryAfterMs);
        if (r.status !== 200) {
            const reason = r.body?.error;
            throw new GoogleFailure(reason === 'invalid_grant' ? 'GOOGLE_REAUTH_REQUIRED' : reason === 'admin_policy_enforced' ? 'GOOGLE_ORGANIZATION_RESTRICTED' : reason === 'invalid_client' ? 'GOOGLE_SETUP_REQUIRED' : 'GOOGLE_TOKEN_FAILED', r.status >= 500 ? 503 : 400);
        }
        if (typeof r.body.access_token !== 'string' || r.body.token_type?.toLowerCase() !== 'bearer' || !Number.isFinite(Number(r.body.expires_in)) || Number(r.body.expires_in) <= 0)
            throw new GoogleFailure('GOOGLE_INVALID_RESPONSE');
        return r.body;
    }
    exchange(code: string, verifier: string, redirectUri: string) { return this.token({ grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: redirectUri }); }
    refresh(refreshToken: string) { return this.token({ grant_type: 'refresh_token', refresh_token: refreshToken }); }
    async identity(idToken: string) { try {
        const c = googleConfig(), client = new OAuth2Client(c.clientId);
        const ticket = await client.verifyIdToken({ idToken, audience: c.clientId });
        const p = ticket.getPayload();
        if (!p?.sub || p.email_verified !== true || !p.email || p.azp && p.azp !== c.clientId)
            throw Error();
        return p as typeof p & {
            nonce?: string;
        };
    }
    catch {
        throw new GoogleFailure('GOOGLE_IDENTITY_INVALID');
    } }
    async revoke(token: string) { const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 10000); try {
        const r = await this.fetcher('https://oauth2.googleapis.com/revoke', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token }).toString(), signal: controller.signal, redirect: 'error' });
        return r.ok;
    }
    catch {
        return false;
    }
    finally {
        clearTimeout(timer);
    } }
}
