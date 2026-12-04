import { platformSuspend } from './sending-policy';
import { Injectable } from '@nestjs/common';
import { Database } from '../database';
import { SendingService } from './sending.service';
import { SendingSetupService } from './sending-setup.service';
import { decryptCredentials, fail, signatureValid } from './security';

@Injectable()
export class SendingEventsService{
  constructor(readonly db:Database,readonly delivery:SendingService,readonly setup:SendingSetupService){}
  async receive(provider:string,relayId:string,raw:Buffer,timestamp:string,signature:string){
    if(!['signed','sendgrid'].includes(provider)||!raw||raw.length>262144)fail('Invalid webhook',400);
    const relay=await this.db.smtpRelayConnection.findUnique({where:{id:relayId}});if(!relay||relay.webhookProvider!==provider)fail('Invalid webhook signature',403);
    let key=relay.webhookPublicKey||'';if(provider==='signed'){try{key=decryptCredentials(relay.workspaceId,relay.id,relay.credentials||'').webhookSecret||'';}catch{fail('Webhook is not configured',403);}}
    if(!key||!signatureValid(provider,key,raw,timestamp,signature))fail('Invalid webhook signature',403);
    let events:any;try{events=JSON.parse(raw.toString('utf8'));}catch{fail('Invalid webhook JSON');}if(!Array.isArray(events)||events.length>100)fail('Webhook accepts at most 100 events');let processed=0,duplicates=0,ignored=0;
    for(const event of events){
      let type=provider==='sendgrid'?({delivered:'DELIVERED',bounce:'BOUNCED',deferred:'DEFERRED',dropped:'FAILED',spamreport:'COMPLAINED',unsubscribe:'UNSUBSCRIBED',group_unsubscribe:'UNSUBSCRIBED'} as Record<string,string>)[event.event]:({delivered:'DELIVERED',hard_bounce:'BOUNCED',soft_bounce:'DEFERRED',deferred:'DEFERRED',rejected:'FAILED',complaint:'COMPLAINED',unsubscribe:'UNSUBSCRIBED'} as Record<string,string>)[event.type];
      if(provider==='sendgrid'&&event.event==='bounce'&&event.type==='blocked')type='FAILED';if(provider==='sendgrid'&&event.event==='bounce'&&String(event.status||'').startsWith('4.'))type='DEFERRED';
      const eventId=String(provider==='sendgrid'?event.sg_event_id??'':event.id??'');const messageId=String(provider==='sendgrid'?event['smtp-id']??'':event.messageId??'').replace(/^<|>$/g,'');const email=String(event.email??'').trim().toLowerCase();const occurred=new Date(provider==='sendgrid'?Number(event.timestamp)*1000:event.timestamp);
      if(!type){ignored++;continue;}if(!eventId||eventId.length>200||!messageId||Number.isNaN(occurred.getTime())||occurred.getTime()>Date.now()+300000)fail('Invalid delivery event');
      const recipient=await this.db.campaignRecipient.findFirst({where:{messageId,workspaceId:relay.workspaceId,normalizedEmail:email,job:{relayId:relay.id,mode:'SMTP'}}});
      if(!recipient){ignored++;continue;}
      // Even a signed event must correlate with an actual submission attempt.
      // A queued/cancelled recipient that never reached the transport cannot be
      // confirmed delivered merely because its preallocated message ID matches.
      if(!recipient.submissionStartedAt&&!recipient.acceptedAt){ignored++;continue;}
      const providerEventId=relay.id+':'+eventId;
      const already=await this.db.deliveryEvent.findUnique({where:{providerEventId}});if(already){duplicates++;continue;}
      try{const applied=await this.db.$transaction(async tx=>{
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${recipient.jobId}))`;
        if(await tx.deliveryEvent.findUnique({where:{providerEventId}}))return false;
        const r=await tx.campaignRecipient.findUniqueOrThrow({where:{id:recipient.id}}),job=await tx.campaignSendJob.findUniqueOrThrow({where:{id:r.jobId}});
        // Provider deferral describes downstream delivery; never resubmit a message
        // already accepted by the relay merely because it reports a soft bounce.
        const data:any={providerMessageId:typeof event.sg_message_id==='string'?event.sg_message_id.slice(0,300):undefined};
        if(type==='DELIVERED'&&!r.deliveredAt)data.deliveredAt=occurred;
        if(type==='BOUNCED'&&!r.bouncedAt)data.bouncedAt=occurred;
        if(type==='COMPLAINED'&&!r.complainedAt)data.complainedAt=occurred;
        if(type==='UNSUBSCRIBED'&&!r.unsubscribedAt)data.unsubscribedAt=occurred;
        const priority=r.complainedAt||type==='COMPLAINED'?'COMPLAINED':r.bouncedAt||type==='BOUNCED'?'BOUNCED':r.unsubscribedAt||type==='UNSUBSCRIBED'?'UNSUBSCRIBED':r.deliveredAt||type==='DELIVERED'?'DELIVERED':type==='DEFERRED'?'ACCEPTED_BY_RELAY':type;
        if(r.state!=='SENDING'&&!['QUEUED','CANCELLED'].includes(r.state))data.state=priority;
        data.reason=type==='DEFERRED'?'PROVIDER_DELIVERY_DEFERRED_NO_RESUBMISSION':type;
        await tx.campaignRecipient.update({where:{id:r.id},data});
        await tx.deliveryEvent.create({data:{workspaceId:r.workspaceId,campaignId:job.campaignId,recipientId:r.id,contactId:r.contactId,contactWorkspaceId:r.contactId?r.workspaceId:null,providerEventId,eventType:type,occurredAt:occurred,details:{source:provider,providerEventId:eventId,softBounce:event.type==='soft_bounce'||provider==='sendgrid'&&event.event==='bounce'&&String(event.status||'').startsWith('4.'),reason:typeof event.reason==='string'?event.reason.slice(0,300):null,rawType:String(event.event||event.type||'').slice(0,50),enhancedCode:typeof event.status==='string'?event.status.slice(0,20):null}}});
        if(['BOUNCED','COMPLAINED','UNSUBSCRIBED'].includes(type))await this.delivery.suppress(tx,r.workspaceId,r.normalizedEmail,type==='BOUNCED'?'hard_bounce':type==='COMPLAINED'?'complaint':'unsubscribed','signed-provider-event',r.contactId);
        if(type==='COMPLAINED'){const setting=await tx.workspaceSendingSetting.upsert({where:{workspaceId:r.workspaceId},create:{workspaceId:r.workspaceId},update:{}});const complaints=await tx.campaignRecipient.count({where:{workspaceId:r.workspaceId,complainedAt:{not:null}}});if(complaints>=setting.complaintLimit)await platformSuspend(tx,r.workspaceId,'COMPLAINT_THRESHOLD',{source:'provider-webhook'});}
        return true;
      });if(applied)processed++;else duplicates++;}catch(e){if((e as any).code==='P2002'){duplicates++;continue;}throw e;}
    }
    return {processed,duplicates,ignored};
  }
}
