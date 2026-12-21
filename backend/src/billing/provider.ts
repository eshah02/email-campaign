import { createHmac, timingSafeEqual } from 'node:crypto';

// Paddle Billing access. Paddle is the Merchant of Record: it runs checkout, tax, receipts, invoices, dunning and the
// customer portal. EmailGenZ keeps only IDs and subscription state, never card details.
//
// Secrets (PADDLE_API_KEY, PADDLE_WEBHOOK_SECRET) are backend-only: never returned to a browser, logged or stored.
// PADDLE_CLIENT_TOKEN is public by design (Paddle.js needs it in the browser) and is served by /api/billing/client-config.
//
// Sandbox and live never mix:
//   PADDLE_ENVIRONMENT=sandbox    needs a sandbox API key (pdl_sdbx_…), a test_ client token, and BILLING_LIVE_MODE unset.
//   PADDLE_ENVIRONMENT=production needs a live API key (pdl_live_…), a live_ client token AND BILLING_LIVE_MODE=true,
//                                 which the owner sets only after Paddle has approved the account and domain.

export type BillingMode = 'TEST' | 'LIVE' | 'MISSING' | 'INVALID';
export type PaddleEnvironment = 'sandbox' | 'production';

export function billingEnabled(env: NodeJS.ProcessEnv = process.env) { return env.BILLING_ENABLED === 'true'; }
export function liveModeAllowed(env: NodeJS.ProcessEnv = process.env) { return env.BILLING_LIVE_MODE === 'true'; }

const API_KEY = { TEST: /^pdl_sdbx_apikey_[A-Za-z0-9_]{10,300}$/, LIVE: /^pdl_live_apikey_[A-Za-z0-9_]{10,300}$/ };
const CLIENT_TOKEN = { TEST: /^test_[A-Za-z0-9]{10,200}$/, LIVE: /^live_[A-Za-z0-9]{10,200}$/ };

export function paddleEnvironment(env: NodeJS.ProcessEnv = process.env): PaddleEnvironment | null {
  const v = (env.PADDLE_ENVIRONMENT || '').trim();
  return v === 'sandbox' || v === 'production' ? v : null;
}

/** TEST (sandbox) or LIVE only when the environment, API key and client token all agree. Anything else is unusable. */
export function billingMode(env: NodeJS.ProcessEnv = process.env): BillingMode {
  const key = (env.PADDLE_API_KEY || '').trim(), environment = paddleEnvironment(env);
  if (!key && !environment) return 'MISSING';
  const mode = environment === 'sandbox' ? 'TEST' : environment === 'production' ? 'LIVE' : null;
  if (!mode || !API_KEY[mode].test(key)) return key || environment ? 'INVALID' : 'MISSING';
  return mode;
}

/** The usable mode: TEST, or LIVE only with BILLING_LIVE_MODE=true. A sandbox setup with BILLING_LIVE_MODE=true is
 *  refused as well, because sandbox purchases would then grant nothing (entitlements.ts honouredSubscriptions). */
export function usableMode(env: NodeJS.ProcessEnv = process.env): 'TEST' | 'LIVE' | null {
  const mode = billingMode(env);
  if (mode === 'TEST') return liveModeAllowed(env) ? null : 'TEST';
  if (mode === 'LIVE') return liveModeAllowed(env) ? 'LIVE' : null;
  return null;
}

export function clientToken(env: NodeJS.ProcessEnv = process.env): string | null {
  const v = (env.PADDLE_CLIENT_TOKEN || '').trim(), mode = billingMode(env);
  if (mode !== 'TEST' && mode !== 'LIVE') return null;
  return CLIENT_TOKEN[mode].test(v) ? v : null;
}

// Paddle documents only the pdl_ntfset_ prefix of a destination's secret key, not its character set, and real keys
// can contain + / = . So after the prefix any printable ASCII character is accepted; spaces, control characters and
// non-ASCII (signs of a damaged paste) are refused. The key is used as-is for the HMAC, never decoded.
export function webhookSecret(env: NodeJS.ProcessEnv = process.env): string | null {
  const v = (env.PADDLE_WEBHOOK_SECRET || '').trim();
  return /^pdl_ntfset_[\x21-\x7E]{10,300}$/.test(v) ? v : null;
}

/** Public HTTPS origin used for the webhook URL check and the default payment link (loopback HTTP only outside production). */
export function appPublicUrl(env: NodeJS.ProcessEnv = process.env): string | null {
  const raw = (env.APP_PUBLIC_URL || '').trim().replace(/\/+$/, '');
  try {
    const u = new URL(raw);
    if (u.username || u.password || u.search || u.hash || u.pathname !== '/' && u.pathname !== '') return null;
    if (u.protocol === 'https:') return u.origin;
    if (u.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(u.hostname) && env.NODE_ENV !== 'production') return u.origin;
  } catch { /* invalid */ }
  return null;
}

export const WEBHOOK_PATH = '/api/webhooks/billing/paddle';

/** Notification events the Paddle notification destination must send. Each one only triggers a re-read from the API. */
export const PADDLE_WEBHOOK_EVENTS = [
  'subscription.created', 'subscription.activated', 'subscription.updated', 'subscription.canceled',
  'subscription.past_due', 'subscription.paused', 'subscription.resumed', 'subscription.trialing',
  'transaction.completed', 'transaction.paid', 'transaction.payment_failed', 'transaction.past_due',
] as const;

// ---------------------------------------------------------------------------------------------
// Webhook signature: Paddle-Signature: ts=<unix seconds>;h1=<hex HMAC-SHA256 of "<ts>:<raw body>"> (several h1
// values may appear while a secret is being rotated). Verified over the exact raw bytes, timing-safe, with a
// timestamp tolerance against replays. Duplicates are also refused by event_id (BillingNotification primary key).
// ---------------------------------------------------------------------------------------------
export const SIGNATURE_TOLERANCE_SECONDS = 300;
export function verifyPaddleSignature(raw: Buffer, header: string, secret: string, nowSeconds = Math.floor(Date.now() / 1000)): boolean {
  if (header.length > 1000) return false;
  let ts: string | null = null; const h1: string[] = [];
  for (const part of header.split(';')) {
    const [k, v] = part.split('=', 2).map(s => (s || '').trim());
    if (k === 'ts' && /^\d{9,11}$/.test(v)) ts = v;
    if (k === 'h1' && /^[0-9a-f]{64}$/.test(v)) h1.push(v);
  }
  if (!ts || !h1.length) return false;
  if (Math.abs(nowSeconds - Number(ts)) > SIGNATURE_TOLERANCE_SECONDS) return false;
  const expected = createHmac('sha256', secret).update(ts + ':').update(raw).digest();
  return h1.some(sig => timingSafeEqual(Buffer.from(sig, 'hex'), expected));
}

// ---------------------------------------------------------------------------------------------
// API client (Paddle Billing REST API, plain fetch: no SDK). Every call is bounded (15 s). Errors never include the
// API key or response bodies with customer data; they carry only the HTTP status and Paddle's error code.
// ---------------------------------------------------------------------------------------------
export class PaddleError extends Error {
  constructor(readonly status: number, readonly code: string | null, message: string) { super(message); }
}

export type PaddlePage<T> = { data: T[]; meta?: { pagination?: { next?: string | null; has_more?: boolean } } };

export interface PaddleApi {
  request<T = any>(method: 'GET' | 'POST' | 'PATCH', path: string, body?: unknown): Promise<T>;
}

export class PaddleClient implements PaddleApi {
  readonly base: string;
  constructor(private readonly key: string, environment: PaddleEnvironment, private readonly fetcher: typeof fetch = fetch) {
    this.base = environment === 'production' ? 'https://api.paddle.com' : 'https://sandbox-api.paddle.com';
  }
  async request<T = any>(method: 'GET' | 'POST' | 'PATCH', path: string, body?: unknown): Promise<T> {
    if (!path.startsWith('/') || path.includes('..')) throw new PaddleError(0, 'invalid_path', 'Invalid Paddle path');
    const url = this.base + path;
    const res = await this.fetcher(url, {
      method, signal: AbortSignal.timeout(15000), redirect: 'error',
      headers: { Authorization: 'Bearer ' + this.key, 'Content-Type': 'application/json', Accept: 'application/json', 'Paddle-Version': '1' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    let json: any = null;
    try { json = await res.json(); } catch { /* empty or not JSON */ }
    if (!res.ok) throw new PaddleError(res.status, typeof json?.error?.code === 'string' ? json.error.code.slice(0, 80) : null, 'Paddle request failed (HTTP ' + res.status + ')');
    // Lists keep { data, meta } for pagination; single objects are unwrapped.
    return (Array.isArray(json?.data) ? json : json?.data) as T;
  }
}

export function createPaddle(env: NodeJS.ProcessEnv = process.env): PaddleApi | null {
  const mode = usableMode(env);
  return mode ? new PaddleClient(env.PADDLE_API_KEY!.trim(), mode === 'LIVE' ? 'production' : 'sandbox') : null;
}

/** Reads every page of a Paddle list (cursor pagination via meta.pagination.next). A list that cannot be read
 *  completely throws, so nothing is bought or cancelled on a partial view. */
export async function listAll<T>(api: PaddleApi, path: string, maxPages = 20): Promise<T[]> {
  const out: T[] = [];
  let next: string | null = path;
  for (let i = 0; i < maxPages && next; i++) {
    const page: PaddlePage<T> = await api.request('GET', next);
    if (!page || !Array.isArray(page.data)) throw new PaddleError(502, 'unreadable_list', 'Paddle list unreadable');
    out.push(...page.data);
    const more = page.meta?.pagination?.has_more, link = page.meta?.pagination?.next;
    if (!more || !link) return out;
    const u = new URL(link);
    next = u.pathname + u.search;
  }
  throw new PaddleError(502, 'list_too_long', 'Paddle list too long');
}

export const PADDLE_ID = {
  customer: /^ctm_[a-z0-9]{26}$/, subscription: /^sub_[a-z0-9]{26}$/, transaction: /^txn_[a-z0-9]{26}$/, price: /^pri_[a-z0-9]{26}$/,
};
