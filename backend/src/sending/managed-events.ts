import { sharedWebhook, WebhookSecretError, type SharedWebhook } from './managed-webhook-secret';
import { resendSignature } from './resend-campaign';
import { receiveResend } from './resend-events';
import { providerUuid } from './managed-provider';
import { criticalResendEvent, resendEventName, safeEventId, unmatchedEvent, UNAVAILABLE, webhookLog, webhookReject, type WebhookContext } from './webhook-log';

// M3: signature pre-check for the managed route, run before any rate-limit accounting. It uses the
// shared webhook secret cached for SECRET_CACHE_MS (the outcome of a failed load is cached too), so
// a flood of unsigned requests causes at most one database read per cache period, and a genuine,
// validly signed Resend event is admitted even while junk traffic has used up the unauthenticated
// budget. It only decides admission: receiveManagedResend() still verifies the signature against a
// fresh read and repeats every tenant check. A false result just means "treat as unauthenticated".
const SECRET_CACHE_MS=30000;let cached:{at:number;value:SharedWebhook|null}|null=null;
export function resetManagedSecretCache(){cached=null;}
export async function managedSignatureValid(db:any,raw:unknown,headers:Record<string,any>,now=Date.now()):Promise<boolean>{
  if(!Buffer.isBuffer(raw)||raw.length>262144)return false;
  if(!cached||now-cached.at>SECRET_CACHE_MS||now<cached.at){let value:SharedWebhook|null=null;try{value=await sharedWebhook(db)}catch{value=null}cached={at:now,value};}
  const source=cached.value;if(!source)return false;
  const id=String(headers['svix-id']||''),timestamp=String(headers['svix-timestamp']||''),signature=String(headers['svix-signature']||'');
  return source.secrets.some(secret=>resendSignature(secret,id,timestamp,signature,raw));
}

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
  // Phase 7C (K-S4): the secret comes from one dedicated source (managed-webhook-secret.ts),
  // never from "the oldest binding row". Configuration faults are 503 (retryable).
  let source!:SharedWebhook;try{source=await sharedWebhook(db)}catch(e){
    if(e instanceof WebhookSecretError&&e.code==='NOT_CONFIGURED')webhookReject(ctx,'SHARED_WEBHOOK_NOT_CONFIGURED',403,'Invalid webhook signature');
    webhookReject(ctx,e instanceof WebhookSecretError?'WEBHOOK_SECRET_'+e.code:'DATABASE_UNAVAILABLE',503,UNAVAILABLE,e)}
  const id=String(headers['svix-id']||''),timestamp=String(headers['svix-timestamp']||''),signature=String(headers['svix-signature']||'');
  if(!source.secrets.some(secret=>resendSignature(secret,id,timestamp,signature,raw)))webhookReject(ctx,'SIGNATURE_INVALID',403,'Invalid webhook signature');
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
  let binding:any;try{binding=await db.managedSendingDomain.findFirst({where:{workspaceId:r.workspaceId,relayId:r.job.relayId,providerWebhookId:source.webhookId}})}catch(e){webhookReject(tenant,'DATABASE_UNAVAILABLE',503,UNAVAILABLE,e)}
  // Managed Sending connections are bound to the shared platform domain through their identity instead.
  if(!binding){try{binding=await db.managedSenderIdentity.findFirst({where:{workspaceId:r.workspaceId,relayId:r.job.relayId},select:{workspaceId:true}})}catch(e){webhookReject(tenant,'DATABASE_UNAVAILABLE',503,UNAVAILABLE,e)}}
  if(!binding)return unmatchedEvent(tenant,'BINDING_NOT_FOUND');
  return receiveResend(db,delivery,r.job.relayId,raw,headers,'resend-managed');
}
