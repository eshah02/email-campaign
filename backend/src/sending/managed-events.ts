import { decryptCredentials } from './security';
import { resendSignature } from './resend-campaign';
import { receiveResend } from './resend-events';
import { providerUuid } from './managed-provider';
import { criticalResendEvent, resendEventName, safeEventId, unmatchedEvent, UNAVAILABLE, webhookLog, webhookReject, type WebhookContext } from './webhook-log';

// One account-level endpoint avoids a webhook per customer. Authentication is
// completed before using recipient tags to resolve a tenant. The existing event
// receiver then repeats signature and immutable-submission correlation checks.
export async function receiveManagedResend(db:any,delivery:any,raw:Buffer,headers:Record<string,any>){
  const ctx:WebhookContext={route:'resend-managed',eventId:safeEventId(headers['svix-id'])};
  if(!Buffer.isBuffer(raw)||raw.length>262144)webhookReject(ctx,'BODY_INVALID',403,'Invalid webhook signature');
  // Authenticate by the recorded shared webhook, not by onboarding phase. A
  // temporary provider-domain recheck can move a binding out of ACTIVE; signed
  // bounces/complaints for mail already submitted must still be processed.
  // Storage/configuration faults are retryable (503), never reported as a
  // signature failure, and never read tenant data before authentication.
  let source:any;try{source=await db.managedSendingDomain.findFirst({where:{providerWebhookId:{not:null}},orderBy:{createdAt:'asc'}})}catch(e){webhookReject(ctx,'DATABASE_UNAVAILABLE',503,UNAVAILABLE,e)}
  if(!source)webhookReject(ctx,'SHARED_WEBHOOK_NOT_CONFIGURED',403,'Invalid webhook signature');
  let secret:string|undefined;try{secret=decryptCredentials(source.workspaceId,'managed-domain:'+source.domain,source.encryptedSetup||'').webhookSecret}catch{webhookReject(ctx,'WEBHOOK_SECRET_UNAVAILABLE',503,UNAVAILABLE)}
  if(typeof secret!=='string'||!secret)webhookReject(ctx,'WEBHOOK_SECRET_UNAVAILABLE',503,UNAVAILABLE);
  if(!resendSignature(secret!,String(headers['svix-id']||''),String(headers['svix-timestamp']||''),String(headers['svix-signature']||''),raw))webhookReject(ctx,'SIGNATURE_INVALID',403,'Invalid webhook signature');
  let event:any;try{event=JSON.parse(raw.toString('utf8'))}catch{webhookReject(ctx,'JSON_INVALID',400,'Invalid webhook JSON')}
  const signed:WebhookContext={...ctx,eventType:resendEventName(event?.type),critical:criticalResendEvent(event?.type)};
  const tags=event?.data?.tags;
  // Deliberately non-actionable: transactional/sender-confirmation mail and
  // provider events without campaign context never touch campaign records.
  if(tags?.campaignos_purpose!=='campaign'){webhookLog('info',signed,'NON_CAMPAIGN_IGNORED',{status:200});return {processed:0,duplicates:0,ignored:1}}
  if(!providerUuid(tags?.campaignos_recipient))return unmatchedEvent(signed,'RECIPIENT_TAG_INVALID');
  let r:any;try{r=await db.campaignRecipient.findUnique({where:{id:tags.campaignos_recipient},select:{workspaceId:true,job:{select:{relayId:true,mode:true}}}})}catch(e){webhookReject(signed,'DATABASE_UNAVAILABLE',503,UNAVAILABLE,e)}
  if(!r||r.job.mode!=='RESEND')return unmatchedEvent(signed,'RECIPIENT_NOT_FOUND');
  // Tenant binding remains exact: same workspace, same relay and same shared
  // webhook. A recipient row exists only for a submitted campaign message.
  const tenant:WebhookContext={...signed,workspaceId:r.workspaceId,relayId:r.job.relayId};
  let binding:any;try{binding=await db.managedSendingDomain.findFirst({where:{workspaceId:r.workspaceId,relayId:r.job.relayId,providerWebhookId:source.providerWebhookId}})}catch(e){webhookReject(tenant,'DATABASE_UNAVAILABLE',503,UNAVAILABLE,e)}
  if(!binding)return unmatchedEvent(tenant,'BINDING_NOT_FOUND');
  return receiveResend(db,delivery,r.job.relayId,raw,headers,'resend-managed');
}
