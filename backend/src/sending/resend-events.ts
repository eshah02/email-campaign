import { complaintThresholdReached, platformSuspend } from './sending-policy';
import { HttpException } from '@nestjs/common';
import { decryptCredentials, mailbox } from './security';
import { activeSecrets, sharedWebhook } from './managed-webhook-secret';
import { managedComplaintGuard } from './managed-sending';
import { resendSignature } from './resend-campaign';
import { criticalResendEvent, resendEventName, safeEventId, unmatchedEvent, UNAVAILABLE, webhookLog, webhookReject, WebhookRejection, type WebhookContext } from './webhook-log';

export async function receiveResend(db:any,delivery:any,relayId:string,raw:Buffer,headers:Record<string,any>,route='resend'){
  const eventId=String(headers['svix-id']||''),ctx:WebhookContext={route,eventId:safeEventId(eventId)};
  let relay:any;try{relay=typeof relayId==='string'&&relayId?await db.smtpRelayConnection.findUnique({where:{id:relayId}}):null}catch(e){webhookReject(ctx,'DATABASE_UNAVAILABLE',503,UNAVAILABLE,e)}
  if(!relay||relay.mode!=='RESEND'||relay.webhookProvider!=='resend'||!Buffer.isBuffer(raw))webhookReject(ctx,'RELAY_NOT_ELIGIBLE',403,'Invalid webhook signature');
  const tenant:WebhookContext={...ctx,workspaceId:relay.workspaceId,relayId:relay.id};
  // Unreadable stored secrets are a retryable configuration fault, not a forgery.
  let secrets:string[]=[];let platformRelay=false;try{const credentials=decryptCredentials(relay.workspaceId,relay.id,relay.credentials||'');platformRelay=!!credentials.platformDomain;if(platformRelay){secrets=(await sharedWebhook(db)).secrets}else{const retained=JSON.parse(credentials.previousWebhookSecrets||'[]');if(!Array.isArray(retained)||retained.length>10)throw Error();/* L3: retired keys expire after the grace period. */secrets=activeSecrets([credentials.webhookSecret||'',...retained])}}catch{webhookReject(tenant,'WEBHOOK_SECRET_UNAVAILABLE',503,UNAVAILABLE)}
  // Managed Sending connections share the account webhook: their events are accepted on the shared route only.
  if(platformRelay&&route!=='resend-managed')webhookReject(tenant,'RELAY_NOT_ELIGIBLE',403,'Invalid webhook signature');
  // On the managed route the shared signature already passed: a mismatch here
  // means the relay's stored secret drifted from the shared webhook.
  if(!secrets.some(secret=>typeof secret==='string'&&resendSignature(secret,eventId,String(headers['svix-timestamp']||''),String(headers['svix-signature']||''),raw)))webhookReject(tenant,route==='resend-managed'?'RELAY_SECRET_MISMATCH':'SIGNATURE_INVALID',403,'Invalid webhook signature');
  let event:any;try{event=JSON.parse(raw.toString('utf8'))}catch{webhookReject(tenant,'JSON_INVALID',400,'Invalid webhook JSON')}
  const types:Record<string,string>={'email.sent':'ACCEPTED_BY_PROVIDER','email.delivered':'DELIVERED','email.bounced':'BOUNCED','email.complained':'COMPLAINED','email.delivery_delayed':'DEFERRED','email.failed':'FAILED','email.suppressed':'SUPPRESSED'};
  const signed:WebhookContext={...tenant,eventType:resendEventName(event?.type),critical:criticalResendEvent(event?.type)};
  let type=types[event?.type];if(!type){webhookLog('info',signed,'EVENT_TYPE_IGNORED',{status:200});return {processed:0,duplicates:0,ignored:1}}
  const data=event.data,occurredAt=new Date(event.created_at);
  // Phase 7D: Resend reports the bounce class. Only an explicit Transient bounce (mailbox full, message
  // too large, temporary rejection) is a soft bounce: the message failed, but the address is not
  // suppressed and it does not count as a hard bounce. Permanent and Undetermined bounces, or a
  // missing class, stay hard bounces (conservative: they suppress the address).
  const bounceType=type==='BOUNCED'&&typeof data?.bounce?.type==='string'?String(data.bounce.type).slice(0,40):null,softBounce=bounceType==='Transient';
  if(softBounce)type='FAILED';
  if(!data||!Array.isArray(data.to)||data.to.length!==1||typeof data.to[0]!=='string'||!(/^[a-f0-9-]{36}$/i.test(data.email_id||''))||Number.isNaN(occurredAt.getTime())||occurredAt.getTime()>Date.now()+300000)webhookReject(signed,'EVENT_INVALID',400,'Invalid delivery event');
  // Authentication mail and sender confirmations have distinct tags and never
  // mutate campaign records, even when the provider account is shared.
  if(data.tags?.campaignos_purpose!=='campaign'){webhookLog('info',signed,'NON_CAMPAIGN_IGNORED',{status:200});return {processed:0,duplicates:0,ignored:1}}
  if(!(/^[a-f0-9-]{36}$/i.test(data.tags?.campaignos_recipient||'')))return unmatchedEvent(signed,'RECIPIENT_TAG_INVALID');
  // Exact tenant/recipient/relay/address binding. A critical event that cannot be
  // matched is never acknowledged: the provider retries and an error is logged.
  let recipient:any;try{recipient=await db.campaignRecipient.findFirst({where:{id:data.tags.campaignos_recipient,workspaceId:relay.workspaceId,normalizedEmail:data.to[0].toLowerCase(),job:{relayId:relay.id,mode:'RESEND'}}})}catch(e){webhookReject(signed,'DATABASE_UNAVAILABLE',503,UNAVAILABLE,e)}
  if(!recipient)return unmatchedEvent(signed,'RECIPIENT_NOT_MATCHED');
  const scoped:WebhookContext={...signed,recipientId:recipient.id};
  const providerEventId=relay.id+':resend:'+eventId;
  let applied:boolean;
  try{applied=await db.$transaction(async(tx:any)=>{
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${recipient.workspaceId+':'+recipient.normalizedEmail}))`;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${recipient.jobId}))`;
    if(await tx.deliveryEvent.findUnique({where:{providerEventId}}))return false;
    const current=await tx.campaignRecipient.findUniqueOrThrow({where:{id:recipient.id}}),envelope=await tx.campaignApiSubmission.findUnique({where:{recipientId:recipient.id}});
    if(!envelope||envelope.relayId!==relay.id||envelope.workspaceId!==relay.workspaceId||!current.submissionStartedAt&&!current.acceptedAt)webhookReject(scoped,'SUBMISSION_NOT_READY',503,'Submission correlation is not ready');
    if(envelope.providerMessageId&&envelope.providerMessageId!==data.email_id||current.providerMessageId&&current.providerMessageId!==data.email_id)webhookReject(scoped,'MESSAGE_ID_MISMATCH',409,'Provider message correlation mismatch');
    const body=JSON.parse(decryptCredentials(relay.workspaceId,'campaign-api:'+recipient.id,envelope.payloadCiphertext).body);
    // Providers may normalize display-name quoting. Bind the actual mailbox,
    // not its presentation, while still rejecting a different From address.
    const senderMailbox=(value:unknown)=>{if(typeof value!=='string')webhookReject(scoped,'SENDER_MISMATCH',409,'Sender correlation mismatch');const address=/<([^<>]+)>$/.exec(value as string)?.[1]||value;try{return mailbox(address)}catch{webhookReject(scoped,'SENDER_MISMATCH',409,'Sender correlation mismatch')}};
    if(senderMailbox(body.from)!==senderMailbox(data.from)||body.to[0].toLowerCase()!==data.to[0].toLowerCase())webhookReject(scoped,'SENDER_MISMATCH',409,'Sender correlation mismatch');
    await tx.campaignApiSubmission.update({where:{recipientId:recipient.id},data:{providerMessageId:data.email_id}});
    const update:any={providerMessageId:data.email_id};
    if(type==='DELIVERED'&&!current.deliveredAt)update.deliveredAt=occurredAt;
    if(type==='BOUNCED'&&!current.bouncedAt)update.bouncedAt=occurredAt;
    if(type==='COMPLAINED'&&!current.complainedAt)update.complainedAt=occurredAt;
    if(['ACCEPTED_BY_PROVIDER','DELIVERED'].includes(type)&&!current.acceptedAt)update.acceptedAt=occurredAt;
    // Negative outcomes remain sticky; late accepted/delivered events cannot
    // erase complaint, bounce, unsubscribe or suppression history.
    const state=current.complainedAt||type==='COMPLAINED'?'COMPLAINED':current.bouncedAt||type==='BOUNCED'?'BOUNCED':current.unsubscribedAt?'UNSUBSCRIBED':current.state==='SUPPRESSED'||type==='SUPPRESSED'?'SUPPRESSED':current.deliveredAt||type==='DELIVERED'?'DELIVERED':current.state==='FAILED'||type==='FAILED'?'FAILED':'ACCEPTED_BY_PROVIDER';
    if(current.state!=='SENDING')update.state=state;
    update.reason=type==='DEFERRED'?'PROVIDER_DELIVERY_DEFERRED_NO_RESUBMISSION':softBounce?'PROVIDER_SOFT_BOUNCE':type;
    await tx.campaignRecipient.update({where:{id:recipient.id},data:update});
    await tx.deliveryEvent.create({data:{workspaceId:recipient.workspaceId,campaignId:(await tx.campaignSendJob.findUniqueOrThrow({where:{id:recipient.jobId}})).campaignId,recipientId:recipient.id,contactId:recipient.contactId,contactWorkspaceId:recipient.contactId?recipient.workspaceId:null,eventType:type,occurredAt,providerEventId,details:{source:'resend',providerMessageId:data.email_id,...(bounceType?{bounceType,bounceSubType:typeof data.bounce?.subType==='string'?String(data.bounce.subType).slice(0,60):null,softBounce}:{})}}});
    if(['BOUNCED','COMPLAINED','SUPPRESSED'].includes(type))await delivery.suppress(tx,recipient.workspaceId,recipient.normalizedEmail,type==='BOUNCED'?'hard_bounce':type==='COMPLAINED'?'complaint':'manual','signed-resend-event',recipient.contactId);
    if(type==='COMPLAINED'){const setting=await tx.workspaceSendingSetting.upsert({where:{workspaceId:recipient.workspaceId},create:{workspaceId:recipient.workspaceId},update:{}});if(await complaintThresholdReached(tx,recipient.workspaceId,setting))await platformSuspend(tx,recipient.workspaceId,'COMPLAINT_THRESHOLD',{source:'resend-webhook'});if(platformRelay)await managedComplaintGuard(tx,relay)}
    return true;
  },{timeout:15000})}catch(e){
    if(e instanceof WebhookRejection)throw e;
    // A concurrent delivery of the same signed event is a verified duplicate only
    // when its durable record exists; any other conflict is retried.
    if((e as any)?.code==='P2002'){let exists=false;try{exists=!!await db.deliveryEvent.findUnique({where:{providerEventId}})}catch{}if(exists){webhookLog('info',scoped,'DUPLICATE',{status:200});return {processed:0,duplicates:1,ignored:0}}webhookReject(scoped,'UNIQUE_CONFLICT',409,'Delivery event conflict',e)}
    if(e instanceof HttpException)webhookReject(scoped,'EVENT_REJECTED',e.getStatus(),'Delivery event rejected');
    webhookReject(scoped,'PROCESSING_ERROR',503,UNAVAILABLE,e);
  }
  webhookLog('info',scoped,applied?'PROCESSED':'DUPLICATE',{status:200});
  return {processed:applied?1:0,duplicates:applied?0:1,ignored:0};
}
