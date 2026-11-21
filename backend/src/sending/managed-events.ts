import { decryptCredentials, fail } from './security';
import { resendSignature } from './resend-campaign';
import { receiveResend } from './resend-events';
import { providerUuid } from './managed-provider';

// One account-level endpoint avoids a webhook per customer. Authentication is
// completed before using recipient tags to resolve a tenant. The existing event
// receiver then repeats signature and immutable-submission correlation checks.
export async function receiveManagedResend(db:any,delivery:any,raw:Buffer,headers:Record<string,any>){
  if(!Buffer.isBuffer(raw)||raw.length>262144)fail('Invalid webhook signature',403);
  // Authenticate by the recorded shared webhook, not by onboarding phase. A
  // temporary provider-domain recheck can move a binding out of ACTIVE; signed
  // bounces/complaints for mail already submitted must still be processed.
  let source:any;try{source=await db.managedSendingDomain.findFirst({where:{providerWebhookId:{not:null}},orderBy:{createdAt:'asc'}})}catch{fail('Invalid webhook signature',403)}
  if(!source)fail('Invalid webhook signature',403);
  let secret:string;try{secret=decryptCredentials(source.workspaceId,'managed-domain:'+source.domain,source.encryptedSetup||'').webhookSecret}catch{fail('Invalid webhook signature',403)}
  if(!resendSignature(secret!,String(headers['svix-id']||''),String(headers['svix-timestamp']||''),String(headers['svix-signature']||''),raw))fail('Invalid webhook signature',403);
  let event:any;try{event=JSON.parse(raw.toString('utf8'))}catch{fail('Invalid webhook JSON')}
  if(event?.data?.tags?.campaignos_purpose!=='campaign'||!providerUuid(event?.data?.tags?.campaignos_recipient))return {processed:0,duplicates:0,ignored:1};
  const r=await db.campaignRecipient.findUnique({where:{id:event.data.tags.campaignos_recipient},select:{workspaceId:true,job:{select:{relayId:true,mode:true}}}});
  if(!r||r.job.mode!=='RESEND')return {processed:0,duplicates:0,ignored:1};
  // Tenant binding remains exact: same workspace, same relay and same shared
  // webhook. A recipient row exists only for a submitted campaign message.
  const binding=await db.managedSendingDomain.findFirst({where:{workspaceId:r.workspaceId,relayId:r.job.relayId,providerWebhookId:source.providerWebhookId}});
  if(!binding)return {processed:0,duplicates:0,ignored:1};
  return receiveResend(db,delivery,r.job.relayId,raw,headers);
}
