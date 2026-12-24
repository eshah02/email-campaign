import { gateStopped, isGateStop } from './dispatch-gate';
import { managedVerificationKey, managedOnboardingEnabled } from './managed-provider';
import { ManagedSendingBlocked, platformDomainProblems, platformSendingKey } from './managed-sending';
import { sharedWebhook } from './managed-webhook-secret';
import { resendAuthentication } from './domain-authentication';
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import type { SendMailOptions } from 'nodemailer';
import type { RelayResult } from './relay-adapter';
import { outboundHeaders, recipientContext } from './outbound-headers';
import { decryptCredentials, encryptCredentials, fail, hash, mailbox, publicBase, equal } from './security';

// Separate customer-owned campaign transport. Never reads AUTH_EMAIL_*.
const endpoint='https://api.resend.com';
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
export const resendEvents=['email.sent','email.delivered','email.bounced','email.complained','email.delivery_delayed','email.failed','email.suppressed'];
export const resendCampaignEnabled=()=>process.env.ENABLE_RESEND_CAMPAIGNS==='true';
export function resendSignature(secret:string,id:string,timestamp:string,signature:string,raw:Buffer,now=Date.now()){
  if(!/^whsec_[A-Za-z0-9+/=]+$/.test(secret)||!id||id.length>200||!/^\d{10}$/.test(timestamp)||Math.abs(now-Number(timestamp)*1000)>300000||raw.length>262144)return false;
  const key=Buffer.from(secret.slice(6),'base64');if(key.length<24)return false;
  const expected=createHmac('sha256',key).update(id+'.'+timestamp+'.').update(raw).digest();
  return signature.split(' ').slice(0,10).some(value=>{const [v,s]=value.split(',');if(v!=='v1'||!s)return false;const supplied=Buffer.from(s,'base64');return supplied.length===expected.length&&timingSafeEqual(expected,supplied)});
}
export class ResendCampaignAdapter {
  fetcher:typeof fetch=fetch;
  constructor(readonly db:any){}
  // Managed Sending connections hold no key: only the shared platform domain's name (see managed-sending.ts).
  private credentials(relay:any){const c=decryptCredentials(relay.workspaceId,relay.id,relay.credentials||'');if(!c.platformDomain&&!/^re_[A-Za-z0-9_-]{10,200}$/.test(c.apiKey||''))fail('Resend campaign API credential is unavailable',503);return c;}
  private request(key:string,path:string,init:RequestInit={}){return this.fetcher(endpoint+path,{...init,redirect:'error',signal:AbortSignal.timeout(10000),headers:{Authorization:'Bearer '+key,'Content-Type':'application/json',...init.headers}})}
  async test(relay:any){const start=Date.now();try{
    if(!resendCampaignEnabled())return {status:'RESEND_CAMPAIGNS_DISABLED',duration:0};
    try{await this.db.campaignApiSubmission.count({take:1})}catch{return {status:'RESEND_STORAGE_UNAVAILABLE',duration:Date.now()-start}}
    const credentials=this.credentials(relay);
    // Managed Sending: the shared domain is checked with Resend by the platform refresh (managed-sending.ts), and events
    // arrive on the shared account webhook. This test reads only stored state and never calls Resend per customer.
    if(credentials.platformDomain){
      if(relay.allowedDomains.length!==1||relay.allowedDomains[0]!==credentials.platformDomain)return {status:'RESEND_DOMAIN_CONFIGURATION_REQUIRED',duration:0};
      const platform=await this.db.platformSendingDomain.findUnique({where:{domain:credentials.platformDomain}});
      if(!platform||platform.providerDomainId!==relay.providerReference)return {status:'RESEND_DOMAIN_CONFIGURATION_REQUIRED',duration:Date.now()-start};
      if(platformDomainProblems(platform).length)return {status:'RESEND_DOMAIN_NOT_VERIFIED',duration:Date.now()-start};
      try{await sharedWebhook(this.db)}catch{return {status:'RESEND_WEBHOOK_CONFIGURATION_REQUIRED',duration:Date.now()-start}}
      return {status:'CONNECTED',duration:Date.now()-start};
    }
    if(!uuid.test(credentials.webhookId||'')||!credentials.webhookSecret)return {status:'RESEND_WEBHOOK_CONFIGURATION_REQUIRED',duration:0};if(!uuid.test(relay.providerReference)||relay.allowedDomains.length!==1)return {status:'RESEND_DOMAIN_CONFIGURATION_REQUIRED',duration:0};
    const verificationKey=credentials.managedDomain?await managedVerificationKey(this.db,relay,credentials):credentials.apiKey;
    const response=await this.request(verificationKey,'/domains/'+relay.providerReference);
    if(!response.ok)return {status:response.status===401||response.status===403?'RESEND_DOMAIN_READ_PERMISSION_REQUIRED':response.status===429?'RESEND_RATE_LIMITED':'RESEND_DOMAIN_CHECK_FAILED',duration:Date.now()-start};
    const domain=await response.json();
    const authentication=resendAuthentication(domain,relay);
    if(!authentication.verified)return {status:'RESEND_DOMAIN_NOT_VERIFIED',duration:Date.now()-start,authentication};
    const hookResponse=await this.request(verificationKey,'/webhooks/'+credentials.webhookId);
    if(!hookResponse.ok)return {status:hookResponse.status===429?'RESEND_RATE_LIMITED':'RESEND_WEBHOOK_READ_PERMISSION_REQUIRED',duration:Date.now()-start};
    const hook=await hookResponse.json(),expectedEndpoint=publicBase('RESEND')+(credentials.managedDomain?'/api/webhooks/email-provider/resend-managed':'/api/webhooks/email-provider/resend?relayId='+relay.id);
    const hookVerified=hook.id===credentials.webhookId&&hook.status==='enabled'&&hook.endpoint===expectedEndpoint&&Array.isArray(hook.events)&&resendEvents.every(type=>hook.events.includes(type))&&typeof hook.signing_secret==='string'&&equal(hook.signing_secret,credentials.webhookSecret);
    return {status:hookVerified?'CONNECTED':'RESEND_WEBHOOK_VERIFICATION_REQUIRED',duration:Date.now()-start,authentication};
  }catch{return {status:'RESEND_CONNECTION_FAILED',duration:Date.now()-start}}}
  private body(message:SendMailOptions,recipientId?:string){
    const from=message.from as {name:string;address:string};
    if(!from||typeof from.address!=='string'||typeof message.to!=='string'||typeof message.subject!=='string'||typeof message.text!=='string'||message.attachments?.length)fail('Unsupported Resend campaign message');
    mailbox(from.address);mailbox(message.to);if(/[\r\n\0]/.test(from.name||'')||/[\r\n\0]/.test(message.subject))fail('Invalid campaign header');
    return {from:JSON.stringify(from.name||'')+' <'+from.address+'>',to:[message.to],reply_to:typeof message.replyTo==='string'?mailbox(message.replyTo):from.address,subject:message.subject,text:message.text,...(typeof message.html==='string'?{html:message.html}:{}),...(outboundHeaders(message.headers)?{headers:outboundHeaders(message.headers)}:{}),tags:[{name:'campaignos_purpose',value:recipientId?'campaign':'sender_confirmation'},...(recipientId?[{name:'campaignos_recipient',value:recipientId}]:[])]};
  }
  private async submit(relay:any,body:string,idempotencyKey:string,gate:()=>Promise<void>):Promise<RelayResult>{
    if(!resendCampaignEnabled())return {state:'FAILED',errorCode:'RESEND_CAMPAIGNS_DISABLED',policy:true};
    let submitted=false;
    try{const credentials=this.credentials(relay);if(credentials.managedDomain&&!managedOnboardingEnabled())return {state:'FAILED',errorCode:'MANAGED_SENDING_DISABLED',policy:true};let apiKey=credentials.apiKey;if(credentials.platformDomain){try{apiKey=await platformSendingKey(this.db,credentials.platformDomain)}catch(e){return {state:'FAILED',errorCode:e instanceof ManagedSendingBlocked?e.code:'MANAGED_DOMAIN_NOT_VERIFIED',policy:true}}}await gate();submitted=true;
      const response=await this.request(apiKey,'/emails',{method:'POST',headers:{'Idempotency-Key':idempotencyKey},body});
      if(response.ok){const data=await response.json();if(typeof data.id!=='string'||!uuid.test(data.id))return {state:'UNKNOWN',errorCode:'RESEND_ACCEPTANCE_UNCONFIRMED'};return {state:'ACCEPTED_BY_PROVIDER',providerMessageId:data.id,httpStatus:response.status}}
      // 429 is a definite refusal. Never replay ambiguous 5xx/timeouts automatically.
      if(response.status===429){const seconds=Number(response.headers.get('retry-after'));return {state:'DEFERRED',httpStatus:429,errorCode:'RESEND_RATE_LIMITED',retryAfterMs:Math.min(3600000,Math.max(60000,Number.isFinite(seconds)?seconds*1000:60000))}}
      if(response.status>=500||response.status===408||response.status===409)return {state:'UNKNOWN',httpStatus:response.status,errorCode:'RESEND_SUBMISSION_UNCERTAIN'};
      return {state:'FAILED',httpStatus:response.status,errorCode:response.status===401||response.status===403?'RESEND_AUTHORIZATION_FAILED':'RESEND_REQUEST_REJECTED',policy:true};
    }catch(e){if(!submitted&&isGateStop(e))return {...gateStopped};return {state:submitted?'UNKNOWN':'FAILED',errorCode:submitted?'RESEND_SUBMISSION_UNCERTAIN':'RESEND_CONFIGURATION_OR_GATE_FAILED'}}
  }
  async deliver(relay:any,message:SendMailOptions,gate:()=>Promise<void>):Promise<RelayResult>{
    const from=message.from as {address?:string};
    if(!from?.address||!relay.allowedDomains.includes(from.address.split('@')[1]))return {state:'FAILED',errorCode:'RESEND_SENDER_DOMAIN_UNAUTHORIZED',policy:true};
    const recipientId=recipientContext(message);
    if(!recipientId||!uuid.test(recipientId))return {state:'FAILED',errorCode:'RESEND_RECIPIENT_CONTEXT_REQUIRED'};
    const recipient=await this.db.campaignRecipient.findFirst({where:{id:recipientId,workspaceId:relay.workspaceId,job:{relayId:relay.id,mode:'RESEND'}}});
    if(!recipient||recipient.normalizedEmail!==String(message.to).toLowerCase())return {state:'FAILED',errorCode:'RESEND_TENANT_CONTEXT_INVALID'};
    let envelope=await this.db.campaignApiSubmission.findUnique({where:{recipientId}});
    if(!envelope){const body=JSON.stringify(this.body(message,recipientId));try{envelope=await this.db.campaignApiSubmission.create({data:{recipientId,workspaceId:relay.workspaceId,relayId:relay.id,relayVersion:relay.version,idempotencyKey:'campaign/'+hash(relay.workspaceId+':'+relay.id+':'+recipientId),payloadCiphertext:encryptCredentials(relay.workspaceId,'campaign-api:'+recipientId,{body}),expiresAt:new Date(Date.now()+23*3600000)}})}catch(e){if((e as any).code!=='P2002')throw e;envelope=await this.db.campaignApiSubmission.findUniqueOrThrow({where:{recipientId}})}}
    if(envelope.relayId!==relay.id||envelope.workspaceId!==relay.workspaceId||envelope.relayVersion!==relay.version)return {state:'UNKNOWN',errorCode:'RESEND_SUBMISSION_CONFIGURATION_CHANGED'};
    if(envelope.expiresAt<=new Date())return {state:'UNKNOWN',errorCode:'RESEND_IDEMPOTENCY_WINDOW_EXPIRED'};
    const {body}=decryptCredentials(relay.workspaceId,'campaign-api:'+recipientId,envelope.payloadCiphertext);
    const result=await this.submit(relay,body,envelope.idempotencyKey,gate);
    if(result.providerMessageId)await this.db.campaignApiSubmission.update({where:{recipientId},data:{providerMessageId:result.providerMessageId}});
    return result;
  }
  // Sender confirmation: exactly one recipient, the sender's own mailbox, on a
  // domain this connection authorizes. Never usable for arbitrary recipients.
  async confirm(relay:any,message:SendMailOptions,gate:()=>Promise<void>){const from=message.from as {address?:string};if(typeof message.to!=='string'||typeof from?.address!=='string'||message.cc||message.bcc||mailbox(message.to)!==mailbox(from.address)||!relay.allowedDomains?.includes(mailbox(from.address).split('@')[1]))return {state:'FAILED',errorCode:'RESEND_CONFIRMATION_RECIPIENT_INVALID',policy:true} as RelayResult;return this.submit(relay,JSON.stringify(this.body(message)),'sender-confirmation/'+randomUUID(),gate)}
}
