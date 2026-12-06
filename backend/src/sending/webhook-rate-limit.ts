import { HttpException } from '@nestjs/common';
import { createHash } from 'node:crypto';
// Phase 7C (K-S5): in-memory, fixed-window request limits for provider webhooks. Runs before
// signature verification and touches no database, so a flood of unsigned requests cannot
// exhaust database connections. Providers retry 429 responses, so legitimate events are delayed,
// not lost. Limits are per process (one Railway replica today).
const intNumber=(v:string|undefined,fallback:number,min:number,max:number)=>{const n=Number(v);return Number.isInteger(n)&&n>=min&&n<=max?n:fallback;};
// M2: memory and per-request work are bounded. Client windows are kept in the Map in the order
// they started (a renewed window is re-inserted), and every window lasts exactly one minute, so
// expired entries are always at the front and are swept oldest-first at amortized O(1) cost.
// The map never holds more than MAX_CLIENTS entries: when full, the oldest live entry is evicted,
// which only resets that client's count (the provider limit still bounds total traffic). Requests
// that are over the provider limit are rejected before any client entry is created.
//
// M3: limits are scoped per provider route, so a flood on one provider's endpoint never uses up
// another provider's capacity. The per-provider limit counts only requests that have not proven a
// valid signature: a request that is later authenticated is refunded (verified()), so genuine
// events never consume the budget that junk traffic exhausts. Client keys come from Express req.ip,
// which honours forwarded headers only for the configured number of trusted proxy hops
// (AUTH_TRUST_PROXY_HOPS); spoofed X-Forwarded-For entries beyond those hops are ignored, and even
// a client that spreads requests over many apparent addresses stays inside its provider's limit.
export const MAX_CLIENTS=10000;
const WINDOW_MS=60000;
/** The provider routes that exist (SendingController.receiveWebhook), each with its own budget.
 *  Any other path segment is refused by the route anyway; all of them share one 'other' budget so
 *  junk sent to made-up names can never consume a real provider's capacity. */
export const WEBHOOK_PROVIDERS=['resend-managed','resend','sendgrid','signed'] as const;
export const providerKey=(provider:unknown)=>(WEBHOOK_PROVIDERS as readonly string[]).includes(String(provider))?String(provider):'other';
export type WebhookTicket={provider:string;resetAt:number};
export class WebhookRateLimiter{
  private readonly windows=new Map<string,{count:number;resetAt:number}>();
  private readonly providers=new Map<string,{count:number;resetAt:number}>();
  constructor(private readonly env:NodeJS.ProcessEnv=process.env,private readonly now=()=>Date.now()){}
  get perClient(){return intNumber(this.env.WEBHOOK_RATE_LIMIT_PER_MINUTE,1200,10,100000)}
  /** Per-provider budget for requests that have not (yet) been authenticated. */
  get total(){return intNumber(this.env.WEBHOOK_RATE_LIMIT_GLOBAL_PER_MINUTE,6000,10,1000000)}
  /** Number of tracked client windows (bounded by MAX_CLIENTS). */
  get size(){return this.windows.size}
  /** Unauthenticated requests counted against a provider in its current window (for tests and diagnostics). */
  pending(provider:string){const p=this.providers.get(providerKey(provider));return p&&p.resetAt>this.now()?p.count:0}
  private limited(resetAt:number,now:number){return new HttpException({message:'Too many webhook requests',retryAfterSeconds:Math.max(1,Math.ceil((resetAt-now)/1000))},429);}
  private providerWindow(provider:string,now:number){let p=this.providers.get(provider);if(!p||p.resetAt<=now){p={count:0,resetAt:now+WINDOW_MS};this.providers.set(provider,p);}return p;}
  /** Throws 429 when the client or the provider route is over its limit for this minute. Returns a
   *  ticket to pass to verified() once the request has proven a valid signature. */
  take(provider:string,client:string):WebhookTicket{const now=this.now(),name=providerKey(provider),key=name+'|'+String(client||'unknown').slice(0,100);
    const budget=this.providerWindow(name,now);
    let w=this.windows.get(key);if(w&&w.resetAt<=now){this.windows.delete(key);w=undefined;}
    if(!w){
      if(budget.count>=this.total)throw this.limited(budget.resetAt,now);
      for(const [k,v] of this.windows){if(v.resetAt>now&&this.windows.size<MAX_CLIENTS)break;this.windows.delete(k);}
      w={count:0,resetAt:now+WINDOW_MS};this.windows.set(key,w);
    }
    if(w.count>=this.perClient)throw this.limited(w.resetAt,now);
    if(budget.count>=this.total)throw this.limited(budget.resetAt,now);
    w.count++;budget.count++;return {provider:name,resetAt:budget.resetAt};}
  /** Refunds the provider budget for a request that proved a valid signature in the same window. */
  verified(ticket:WebhookTicket|null|undefined){if(!ticket)return;const p=this.providers.get(ticket.provider);if(p&&p.resetAt===ticket.resetAt&&p.count>0)p.count--;}
  /** M3: admits a request whose signature was already verified without a database read (the
   *  managed Resend route). It never counts against the unauthenticated budget, so junk traffic
   *  cannot crowd out genuine provider events; a separate, high ceiling bounds replayed traffic. */
  takeVerified(provider:string){const now=this.now(),name='verified|'+providerKey(provider),cap=intNumber(this.env.WEBHOOK_RATE_LIMIT_VERIFIED_PER_MINUTE,60000,100,10000000);
    const p=this.providerWindow(name,now);if(p.count>=cap)throw this.limited(p.resetAt,now);p.count++;}
}

// Final-review M3: replay protection for the rate-limit bypass and refund. A request that passed
// signature verification is remembered (by a digest of its signature headers, which bind the event
// id, timestamp and body) for REPLAY_TTL_MS, longer than the 5-minute signature tolerance. An
// identical request seen again is a replay: it never gets the verified-route bypass or a refund, so
// replaying one captured event counts against the unauthenticated budget like junk does. Signature
// verification itself is unchanged, and duplicate events are still discarded downstream. Only
// verified requests are recorded, so unauthenticated traffic cannot fill this set; it is bounded
// (oldest entries evicted first) and per process, like the limiter.
export const REPLAY_TTL_MS=600000,MAX_REPLAY_ENTRIES=50000;
const SIGNATURE_HEADERS=['svix-id','svix-timestamp','svix-signature','x-twilio-email-event-webhook-signature','x-twilio-email-event-webhook-timestamp','x-campaignos-signature','x-campaignos-timestamp'];
export function webhookReplayKey(provider:string,headers:Record<string,unknown>){
  const values=SIGNATURE_HEADERS.map(h=>{const v=headers[h];return typeof v==='string'?v:Array.isArray(v)?v.join(','):''});
  if(!values.some(Boolean))return null;
  return providerKey(provider)+'|'+createHash('sha256').update(values.join('\n')).digest('base64');
}
export class WebhookReplayGuard{
  private readonly entries=new Map<string,number>();
  constructor(private readonly now=()=>Date.now()){}
  get size(){return this.entries.size}
  private sweep(now:number){for(const [k,expires] of this.entries){if(expires>now&&this.entries.size<MAX_REPLAY_ENTRIES)break;this.entries.delete(k);}}
  seen(key:string|null){if(!key)return false;const now=this.now(),expires=this.entries.get(key);return expires!==undefined&&expires>now;}
  record(key:string|null){if(!key)return;const now=this.now();this.sweep(now);this.entries.delete(key);this.entries.set(key,now+REPLAY_TTL_MS);}
}
