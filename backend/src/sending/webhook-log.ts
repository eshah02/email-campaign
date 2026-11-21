import { HttpException } from '@nestjs/common';

// Secret-free structured telemetry for provider webhooks. Only allow-listed,
// validated fields are written: never headers, raw bodies, signatures, secrets,
// email addresses, error messages or connection details.
export type WebhookLevel='info'|'warn'|'error';
export const webhookTelemetry={write:(level:WebhookLevel,entry:Record<string,unknown>)=>{const line=JSON.stringify(entry);if(level==='error')console.error(line);else if(level==='warn')console.warn(line);else console.log(line);}};

const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const resendTypes:Record<string,string>={'email.sent':'SENT','email.delivered':'DELIVERED','email.bounced':'BOUNCED','email.complained':'COMPLAINED','email.delivery_delayed':'DEFERRED','email.failed':'FAILED','email.suppressed':'SUPPRESSED'};
// Events that change suppression/consent state. They are never acknowledged with
// 2xx unless applied, verified duplicate, or deliberately non-actionable.
export const criticalResendEvent=(type:unknown)=>type==='email.bounced'||type==='email.complained'||type==='email.suppressed';
export const resendEventName=(type:unknown)=>typeof type==='string'&&resendTypes[type]?resendTypes[type]:'OTHER';
export const safeEventId=(value:unknown)=>typeof value==='string'&&/^[A-Za-z0-9_.-]{1,100}$/.test(value)?value:undefined;
const safeId=(value:unknown)=>typeof value==='string'&&uuid.test(value)?value:undefined;
const safeErrorClass=(error:unknown)=>{const code=(error as any)?.code;return typeof code==='string'&&/^P\d{4}$/.test(code)?code:'UNCLASSIFIED';};

export type WebhookContext={route:string;eventId?:string;eventType?:string;critical?:boolean;workspaceId?:string;relayId?:string;recipientId?:string};
export function webhookLog(level:WebhookLevel,ctx:WebhookContext,outcome:string,extra:{status?:number;error?:unknown}={}){
  try{
    webhookTelemetry.write(level,{event:'EMAIL_WEBHOOK',level,route:ctx.route,outcome,status:extra.status,eventType:ctx.eventType,critical:ctx.critical||undefined,eventId:safeEventId(ctx.eventId),workspaceId:safeId(ctx.workspaceId),relayId:safeId(ctx.relayId),recipientId:safeId(ctx.recipientId),errorClass:extra.error===undefined?undefined:safeErrorClass(extra.error),at:new Date().toISOString()});
  }catch{/* telemetry must never change webhook semantics */}
}

// A logged rejection. The client message stays generic (no oracle); the outcome
// code is recorded server-side only.
export class WebhookRejection extends HttpException{constructor(readonly outcome:string,status:number,message:string){super({message},status);}}
export function webhookReject(ctx:WebhookContext,outcome:string,status:number,message:string,error?:unknown):never{
  webhookLog(status>=500||status===409?'error':'warn',ctx,outcome,{status,error});
  throw new WebhookRejection(outcome,status,message);
}
export const UNAVAILABLE='Webhook temporarily unavailable';
export const UNMATCHED='Delivery event could not be matched';

// Unmatched campaign events: a critical event is retried by the provider (non-2xx)
// and recorded as an error; a non-critical one is acknowledged as ignored.
export function unmatchedEvent(ctx:WebhookContext,outcome:string){
  if(ctx.critical)webhookReject(ctx,outcome,409,UNMATCHED);
  webhookLog('warn',ctx,outcome,{status:200});
  return {processed:0,duplicates:0,ignored:1};
}
