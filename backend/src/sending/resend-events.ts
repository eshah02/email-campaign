import { decryptCredentials, fail, mailbox } from './security';
import { resendSignature } from './resend-campaign';

export async function receiveResend(db:any,delivery:any,relayId:string,raw:Buffer,headers:Record<string,any>){
  const relay=await db.smtpRelayConnection.findUnique({where:{id:relayId}});
  if(!relay||relay.mode!=='RESEND'||relay.webhookProvider!=='resend'||!Buffer.isBuffer(raw))fail('Invalid webhook signature',403);
  let secrets:string[]=[];try{const credentials=decryptCredentials(relay.workspaceId,relay.id,relay.credentials||'');const retained=JSON.parse(credentials.previousWebhookSecrets||'[]');if(!Array.isArray(retained)||retained.length>10)fail('Invalid webhook signature',403);secrets=[credentials.webhookSecret||'',...retained]}catch{fail('Invalid webhook signature',403)}
  const eventId=String(headers['svix-id']||'');
  if(!secrets.some(secret=>typeof secret==='string'&&resendSignature(secret,eventId,String(headers['svix-timestamp']||''),String(headers['svix-signature']||''),raw)))fail('Invalid webhook signature',403);
  let event:any;try{event=JSON.parse(raw.toString('utf8'))}catch{fail('Invalid webhook JSON')}
  const types:Record<string,string>={'email.sent':'ACCEPTED_BY_PROVIDER','email.delivered':'DELIVERED','email.bounced':'BOUNCED','email.complained':'COMPLAINED','email.delivery_delayed':'DEFERRED','email.failed':'FAILED','email.suppressed':'SUPPRESSED'};
  const type=types[event?.type];if(!type)return {processed:0,duplicates:0,ignored:1};
  const data=event.data,occurredAt=new Date(event.created_at);
  if(!data||!Array.isArray(data.to)||data.to.length!==1||typeof data.to[0]!=='string'||!(/^[a-f0-9-]{36}$/i.test(data.email_id||''))||Number.isNaN(occurredAt.getTime())||occurredAt.getTime()>Date.now()+300000)fail('Invalid delivery event');
  // Authentication mail and sender confirmations have distinct tags and never
  // mutate campaign records, even when the provider account is shared.
  if(data.tags?.campaignos_purpose!=='campaign'||!(/^[a-f0-9-]{36}$/i.test(data.tags?.campaignos_recipient||'')))return {processed:0,duplicates:0,ignored:1};
  const recipient=await db.campaignRecipient.findFirst({where:{id:data.tags.campaignos_recipient,workspaceId:relay.workspaceId,normalizedEmail:data.to[0].toLowerCase(),job:{relayId,mode:'RESEND'}}});
  if(!recipient)return {processed:0,duplicates:0,ignored:1};
  const applied=await db.$transaction(async(tx:any)=>{
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${recipient.workspaceId+':'+recipient.normalizedEmail}))`;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${recipient.jobId}))`;
    const providerEventId=relay.id+':resend:'+eventId;
    if(await tx.deliveryEvent.findUnique({where:{providerEventId}}))return false;
    const current=await tx.campaignRecipient.findUniqueOrThrow({where:{id:recipient.id}}),envelope=await tx.campaignApiSubmission.findUnique({where:{recipientId:recipient.id}});
    if(!envelope||envelope.relayId!==relay.id||envelope.workspaceId!==relay.workspaceId||!current.submissionStartedAt&&!current.acceptedAt)fail('Submission correlation is not ready',503);
    if(envelope.providerMessageId&&envelope.providerMessageId!==data.email_id||current.providerMessageId&&current.providerMessageId!==data.email_id)fail('Provider message correlation mismatch',409);
    const body=JSON.parse(decryptCredentials(relay.workspaceId,'campaign-api:'+recipient.id,envelope.payloadCiphertext).body);
    // Providers may normalize display-name quoting. Bind the actual mailbox,
    // not its presentation, while still rejecting a different From address.
    const senderMailbox=(value:unknown)=>{if(typeof value!=='string')fail('Sender correlation mismatch',409);const address=/<([^<>]+)>$/.exec(value as string)?.[1]||value;return mailbox(address)};
    if(senderMailbox(body.from)!==senderMailbox(data.from)||body.to[0].toLowerCase()!==data.to[0].toLowerCase())fail('Sender correlation mismatch',409);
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
    update.reason=type==='DEFERRED'?'PROVIDER_DELIVERY_DEFERRED_NO_RESUBMISSION':type;
    await tx.campaignRecipient.update({where:{id:recipient.id},data:update});
    await tx.deliveryEvent.create({data:{workspaceId:recipient.workspaceId,campaignId:(await tx.campaignSendJob.findUniqueOrThrow({where:{id:recipient.jobId}})).campaignId,recipientId:recipient.id,contactId:recipient.contactId,contactWorkspaceId:recipient.contactId?recipient.workspaceId:null,eventType:type,occurredAt,providerEventId,details:{source:'resend',providerMessageId:data.email_id}}});
    if(['BOUNCED','COMPLAINED','SUPPRESSED'].includes(type))await delivery.suppress(tx,recipient.workspaceId,recipient.normalizedEmail,type==='BOUNCED'?'hard_bounce':type==='COMPLAINED'?'complaint':'manual','signed-resend-event',recipient.contactId);
    if(type==='COMPLAINED'){const setting=await tx.workspaceSendingSetting.upsert({where:{workspaceId:recipient.workspaceId},create:{workspaceId:recipient.workspaceId},update:{}});if(await tx.campaignRecipient.count({where:{workspaceId:recipient.workspaceId,complainedAt:{not:null}}})>=setting.complaintLimit)await tx.workspaceSendingSetting.update({where:{workspaceId:recipient.workspaceId},data:{suspended:true,suspensionReason:'COMPLAINT_THRESHOLD'}})}
    return true;
  },{timeout:15000});
  return {processed:applied?1:0,duplicates:applied?0:1,ignored:0};
}
