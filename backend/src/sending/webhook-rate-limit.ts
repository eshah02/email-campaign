import { HttpException } from '@nestjs/common';
// Phase 7C (K-S5): in-memory, fixed-window request limits for provider webhooks. Runs before
// signature verification and touches no database, so a flood of unsigned requests cannot
// exhaust database connections. Providers retry 429 responses, so legitimate events are delayed,
// not lost. Limits are per process (one Railway replica today).
const intNumber=(v:string|undefined,fallback:number,min:number,max:number)=>{const n=Number(v);return Number.isInteger(n)&&n>=min&&n<=max?n:fallback;};
// M2: memory and per-request work are bounded. Client windows are kept in the Map in the order
// they started (a renewed window is re-inserted), and every window lasts exactly one minute, so
// expired entries are always at the front and are swept oldest-first at amortized O(1) cost.
// The map never holds more than MAX_CLIENTS entries: when full, the oldest live entry is evicted,
// which only resets that client's count (the global limit still bounds total traffic). Requests
// that are over the global limit are rejected before any client entry is created.
export const MAX_CLIENTS=10000;
const WINDOW_MS=60000;
export class WebhookRateLimiter{
  private readonly windows=new Map<string,{count:number;resetAt:number}>();
  private global={count:0,resetAt:0};
  constructor(private readonly env:NodeJS.ProcessEnv=process.env,private readonly now=()=>Date.now()){}
  get perClient(){return intNumber(this.env.WEBHOOK_RATE_LIMIT_PER_MINUTE,1200,10,100000)}
  get total(){return intNumber(this.env.WEBHOOK_RATE_LIMIT_GLOBAL_PER_MINUTE,6000,10,1000000)}
  /** Number of tracked client windows (bounded by MAX_CLIENTS). */
  get size(){return this.windows.size}
  private limited(resetAt:number,now:number){return new HttpException({message:'Too many webhook requests',retryAfterSeconds:Math.max(1,Math.ceil((resetAt-now)/1000))},429);}
  /** Throws 429 when the client or the whole endpoint is over its limit for this minute. */
  take(client:string){const now=this.now(),key=String(client||'unknown').slice(0,100);
    if(this.global.resetAt<=now)this.global={count:0,resetAt:now+WINDOW_MS};
    let w=this.windows.get(key);if(w&&w.resetAt<=now){this.windows.delete(key);w=undefined;}
    if(!w){
      if(this.global.count>=this.total)throw this.limited(this.global.resetAt,now);
      for(const [k,v] of this.windows){if(v.resetAt>now&&this.windows.size<MAX_CLIENTS)break;this.windows.delete(k);}
      w={count:0,resetAt:now+WINDOW_MS};this.windows.set(key,w);
    }
    if(w.count>=this.perClient)throw this.limited(w.resetAt,now);
    if(this.global.count>=this.total)throw this.limited(this.global.resetAt,now);
    w.count++;this.global.count++;}
}
