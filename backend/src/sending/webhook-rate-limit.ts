import { HttpException } from '@nestjs/common';
// Phase 7C (K-S5): in-memory, fixed-window request limits for provider webhooks. Runs before
// signature verification and touches no database, so a flood of unsigned requests cannot
// exhaust database connections. Providers retry 429 responses, so legitimate events are delayed,
// not lost. Limits are per process (one Railway replica today).
const intNumber=(v:string|undefined,fallback:number,min:number,max:number)=>{const n=Number(v);return Number.isInteger(n)&&n>=min&&n<=max?n:fallback;};
export class WebhookRateLimiter{
  private readonly windows=new Map<string,{count:number;resetAt:number}>();
  private global={count:0,resetAt:0};
  constructor(private readonly env:NodeJS.ProcessEnv=process.env,private readonly now=()=>Date.now()){}
  get perClient(){return intNumber(this.env.WEBHOOK_RATE_LIMIT_PER_MINUTE,1200,10,100000)}
  get total(){return intNumber(this.env.WEBHOOK_RATE_LIMIT_GLOBAL_PER_MINUTE,6000,10,1000000)}
  /** Throws 429 when the client or the whole endpoint is over its limit for this minute. */
  take(client:string){const now=this.now(),key=String(client||'unknown').slice(0,100);
    if(this.global.resetAt<=now)this.global={count:0,resetAt:now+60000};
    let w=this.windows.get(key);if(!w||w.resetAt<=now){w={count:0,resetAt:now+60000};this.windows.set(key,w);}
    if(this.windows.size>10000)for(const [k,v]of this.windows)if(v.resetAt<=now)this.windows.delete(k);
    if(w.count>=this.perClient||this.global.count>=this.total){const retry=Math.max(1,Math.ceil(((w.count>=this.perClient?w.resetAt:this.global.resetAt)-now)/1000));throw new HttpException({message:'Too many webhook requests',retryAfterSeconds:retry},429);}
    w.count++;this.global.count++;}
}
