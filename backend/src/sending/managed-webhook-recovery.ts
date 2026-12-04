import { recordSharedWebhook } from './managed-webhook-secret';
import { createHash, randomUUID } from 'node:crypto';
import { decryptCredentials, encryptCredentials, equal, publicBase } from './security';
import { ManagedProviderError, providerUuid } from './managed-provider';
import { resendEvents } from './resend-campaign';

const fenceKey='managed-shared-webhook';
const stop=(code:string):never=>{throw new ManagedProviderError(code)};
const digest=(x:unknown)=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
export const managedWebhookEndpoint=()=>publicBase('RESEND')+'/api/webhooks/email-provider/resend-managed';

// A complete, bounded inventory is mandatory. A partial inventory is never absence.
export async function managedWebhookInventory(provider:any){
  const hooks:any[]=[],seen=new Set<string>();let cursor='';
  for(let page=0;page<5;page++){
    const r=await provider.request('/webhooks?limit=100'+(cursor?'&after='+cursor:''));
    if(typeof r?.has_more!=='boolean'||!Array.isArray(r.data)||r.data.length>100)stop('WEBHOOK_INVENTORY_INCOMPLETE');
    for(const h of r.data){if(!providerUuid(h?.id)||seen.has(h.id)||typeof h.endpoint!=='string')stop('WEBHOOK_INVENTORY_INVALID');seen.add(h.id);hooks.push(h)}
    if(!r.has_more)return hooks;
    if(!r.data.length)break;cursor=r.data.at(-1).id;
  }
  return stop('WEBHOOK_INVENTORY_INCOMPLETE');
}
// Ambiguity is evidence that a create POST may have reached the provider. It is
// marked by a durable row committed immediately before the POST, and cleared
// only by a definite provider rejection (4xx/429, never 5xx/timeout/network).
// Claim-only markers from the earlier release format (no markerVersion) are
// treated as ambiguous because that format could not distinguish a pre-POST stop.
export async function unresolvedCreateAttempts(db:any){
  const rows=await db.auditEvent.findMany({where:{action:{in:['managed-webhook-recovery-started','managed-webhook-create-submitted','managed-webhook-create-rejected']}},select:{action:true,metadata:true}});
  const rejected=new Set(rows.filter((e:any)=>e.action==='managed-webhook-create-rejected').map((e:any)=>e.metadata?.token));
  return rows.filter((e:any)=>e.action==='managed-webhook-create-submitted'&&!rejected.has(e.metadata?.token)||e.action==='managed-webhook-recovery-started'&&e.metadata?.markerVersion!==2&&e.metadata?.create!==false).length;
}
function validHook(h:any,endpoint:string){
  if(!providerUuid(h?.id)||h.endpoint!==endpoint||h.status!=='enabled'||!Array.isArray(h.events)||!resendEvents.every(e=>h.events.includes(e))||!/^whsec_[A-Za-z0-9+/=]+$/.test(h.signing_secret||'')||Buffer.from(h.signing_secret.slice(6),'base64').length<24)stop('WEBHOOK_CONFIGURATION_REQUIRES_SUPPORT');
  return h;
}

// Administrative interface only, never called by the wizard or a worker.
// No provider mutation in preview. No database mutation before approval.
export class ManagedWebhookRecovery {
  constructor(readonly db:any,readonly provider:any,readonly inspect:any){}
  private hold(){if(process.env.CAMPAIGN_SENDING_SUSPENDED!=='true')stop('SENDING_SUSPENSION_REQUIRED')}
  private async snapshot(tx:any,workspaceId:string,domain:string){
    const b=await tx.managedSendingDomain.findUnique({where:{domain}}),d=await tx.sendingDomain.findUnique({where:{domain}});
    if(!b||!d||b.workspaceId!==workspaceId||d.workspaceId!==workspaceId||b.sendingDomainId!==d.id||d.disabledAt||d.status!=='VERIFIED'||!d.challengeHash||(d.dnsEvidence as any)?.owned!==true)stop('RECOVERY_OWNERSHIP_CHANGED');
    const r=await tx.smtpRelayConnection.findUnique({where:{id:b.relayId||''}}),f=await tx.sendRateBucket.findUnique({where:{key:fenceKey}});
    if(!r||r.workspaceId!==workspaceId||r.mode!=='RESEND'||!r.enabled||r.providerReference!==b.providerDomainId||r.allowedDomains.length!==1||r.allowedDomains[0]!==domain)stop('RECOVERY_RELAY_CHANGED');
    const s=decryptCredentials(workspaceId,'managed-domain:'+domain,b.encryptedSetup||''),c=decryptCredentials(workspaceId,r.id,r.credentials||'');
    if(!providerUuid(s.apiKeyId)||!/^re_[A-Za-z0-9_-]{10,200}$/.test(s.apiKey||'')||!equal(s.apiKey,c.apiKey||'')||c.managedDomain!==domain)stop('RECOVERY_CREDENTIALS_CHANGED');
    if(await tx.managedSendingDomain.count({where:{domain:{not:domain},OR:[{providerDomainId:b.providerDomainId},{providerWebhookId:{not:null}},{leaseUntil:{gt:new Date()}}]}})||await tx.smtpRelayConnection.count({where:{id:{not:r.id},providerReference:b.providerDomainId}}))stop('RECOVERY_COMPETING_REFERENCE');
    if(await tx.campaignSendJob.count({where:{relayId:r.id}})||await tx.campaignApiSubmission.count({where:{relayId:r.id}}))stop('RECOVERY_SUBMISSION_REFERENCES');
    const alreadyApplied=b.phase==='ACTIVE'&&b.providerWebhookId&&s.webhookId===b.providerWebhookId&&c.webhookId===b.providerWebhookId&&equal(s.webhookSecret||'',c.webhookSecret||'');
    if(!alreadyApplied){
      if(b.phase!=='SUPPORT_REQUIRED'||!['SETUP_CHECK_FAILED','PROVIDER_UNAVAILABLE','PROVISIONING_RECONCILIATION_REQUIRED'].includes(b.lastError)||b.providerWebhookId||s.webhookId||s.webhookSecret||c.webhookId||c.webhookSecret||b.leaseUntil&&b.leaseUntil>new Date()||!['UNTESTED','RESEND_WEBHOOK_CONFIGURATION_REQUIRED'].includes(r.status)||f?.count!==1||f.resetAt.getTime()>Date.now()-600000)stop('RECOVERY_CHECKPOINT_REQUIRES_SUPPORT');
    }
    return {b,d,r,f,s,alreadyApplied:!!alreadyApplied};
  }
  async preview(workspaceId:string,domain:string){
    this.hold();const endpoint=managedWebhookEndpoint();
    const x=await this.db.$transaction(async(tx:any)=>{await tx.$executeRawUnsafe('SET TRANSACTION READ ONLY');await tx.$executeRawUnsafe("SET LOCAL statement_timeout='5000ms'");return this.snapshot(tx,workspaceId,domain)},{timeout:10000});
    const checkedAt=Date.now(),evidence=await this.inspect(domain,x.d.challengeHash,x.d.dkimSelector);
    if(evidence.owned!==true)stop('RECOVERY_DNS_OWNERSHIP_REQUIRED');
    const providerDomain=await this.provider.request('/domains/'+x.b.providerDomainId);
    if(providerDomain.id!==x.b.providerDomainId||providerDomain.name!==domain||providerDomain.status!=='verified'||providerDomain.capabilities?.sending!=='enabled')stop('RECOVERY_PROVIDER_DOMAIN_CHANGED');
    const hooks=(await managedWebhookInventory(this.provider)).filter(h=>h.endpoint===endpoint);
    if(hooks.length>1)stop('RECOVERY_DUPLICATE_WEBHOOKS');
    const hook=hooks.length?validHook(await this.provider.request('/webhooks/'+hooks[0].id),endpoint):null;
    if(hook&&hook.id!==hooks[0].id)stop('RECOVERY_PROVIDER_IDENTITY_CHANGED');
    if(x.alreadyApplied&&(!hook||hook.id!==x.b.providerWebhookId||!equal(hook.signing_secret,x.s.webhookSecret)))stop('RECOVERY_PROVIDER_IDENTITY_CHANGED');
    const attempts=await unresolvedCreateAttempts(this.db);
    // After any ambiguous create (including a previous recovery), zero inventory
    // is insufficient evidence to issue another POST. Resolve with the provider.
    if(!hook&&(attempts||x.b.lastError!=='SETUP_CHECK_FAILED'))stop('WEBHOOK_CREATE_OUTCOME_AMBIGUOUS');
    const fingerprint=digest({b:x.b,d:x.d,r:x.r,f:x.f});
    const plan=digest({workspaceId,domain,endpoint,providerId:providerDomain.id,fingerprint,hookId:hook?.id||null,events:resendEvents});
    return {x,hook,fingerprint,checkedAt,report:{ready:true,alreadyApplied:x.alreadyApplied,changed:false,plan,domain,providerDomainId:providerDomain.id,relayPreserved:true,endpoint,webhookId:hook?.id||null,willCreate:!hook,requiresEvidenceOfNoPriorCreate:!hook,events:resendEvents}};
  }
  async recover(workspaceId:string,domain:string,approvedPlan:string,options:{allowCreate?:boolean;noPriorCreateEvidence?:string}={}){
    const p=await this.preview(workspaceId,domain);if(p.x.alreadyApplied)return p.report;if(p.report.plan!==approvedPlan)stop('REVIEWED_PLAN_APPROVAL_REQUIRED');
    if(!p.hook&&(!options.allowCreate||!/^[A-Za-z0-9][A-Za-z0-9_.:-]{7,119}$/.test(options.noPriorCreateEvidence||'')))stop('NO_PRIOR_CREATE_EVIDENCE_AND_CREATION_APPROVAL_REQUIRED');
    const token=randomUUID();
    // Reserve durably before the only external mutation. A crash never releases
    // this fence automatically. No network request runs inside a transaction.
    await this.db.$transaction(async(tx:any)=>{
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${fenceKey}))`;
      await tx.$queryRaw`SELECT domain FROM "ManagedSendingDomain" WHERE domain=${domain} FOR UPDATE`;
      await tx.$queryRaw`SELECT id FROM "SendingDomain" WHERE domain=${domain} FOR UPDATE`;
      await tx.$queryRaw`SELECT id FROM "SmtpRelayConnection" WHERE id=${p.x.r.id} FOR UPDATE`;
      const x=await this.snapshot(tx,workspaceId,domain);if(digest({b:x.b,d:x.d,r:x.r,f:x.f})!==p.fingerprint)stop('RECOVERY_CHECKPOINT_CHANGED');if(Date.now()-p.checkedAt>60000)stop('RECOVERY_EVIDENCE_EXPIRED');this.hold();
      await tx.managedSendingDomain.update({where:{domain},data:{leaseToken:token,leaseUntil:new Date(Date.now()+120000)}});
      await tx.sendRateBucket.update({where:{key:fenceKey},data:{count:1,resetAt:new Date(Date.now()+120000)}});
      await tx.auditEvent.create({data:{workspaceId,action:'managed-webhook-recovery-started',metadata:{markerVersion:2,domain,plan:approvedPlan,token,create:!p.hook,noPriorCreateEvidence:options.noPriorCreateEvidence||null}}});
    },{timeout:10000});
    let hook=p.hook,submitted=false;
    try{
      this.hold();if(Date.now()-p.checkedAt>60000)stop('RECOVERY_EVIDENCE_EXPIRED');
      // Check again after claiming the global reservation, before any POST.
      const matching=(await managedWebhookInventory(this.provider)).filter(h=>h.endpoint===p.report.endpoint);
      if(hook){if(matching.length!==1||matching[0].id!==hook.id)stop('RECOVERY_PROVIDER_IDENTITY_CHANGED');hook=validHook(await this.provider.request('/webhooks/'+hook.id),p.report.endpoint)}
      else{
        if(matching.length)stop('RECOVERY_PROVIDER_STATE_CHANGED');
        this.hold();if(Date.now()-p.checkedAt>60000)stop('RECOVERY_EVIDENCE_EXPIRED');
        // Committed before the request. If this write fails, no POST is issued.
        await this.db.auditEvent.create({data:{workspaceId,action:'managed-webhook-create-submitted',metadata:{domain,plan:approvedPlan,token}}});
        submitted=true;
        try{hook=await this.provider.request('/webhooks','POST',{endpoint:p.report.endpoint,events:resendEvents,status:'enabled'})}catch(e){
          // A definite provider rejection created nothing. If recording it fails,
          // the submitted marker remains and the outcome stays ambiguous (safe).
          if(e instanceof ManagedProviderError&&!e.uncertain)await this.db.auditEvent.create({data:{workspaceId,action:'managed-webhook-create-rejected',metadata:{domain,token,code:e.code}}}).catch(()=>undefined);
          throw e;
        }
        hook=validHook({...hook,endpoint:p.report.endpoint,events:resendEvents,status:'enabled'},p.report.endpoint);
      }
      // GET validation is required even after successful creation. Never mark a
      // relay CONNECTED here; the existing no-send adapter test remains required.
      const confirmed=validHook(await this.provider.request('/webhooks/'+hook.id),p.report.endpoint);if(confirmed.id!==hook.id||!equal(confirmed.signing_secret,hook.signing_secret))stop('RECOVERY_PROVIDER_IDENTITY_CHANGED');
      await this.db.$transaction(async(tx:any)=>{
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${fenceKey}))`;
        await tx.$queryRaw`SELECT domain FROM "ManagedSendingDomain" WHERE domain=${domain} FOR UPDATE`;
        await tx.$queryRaw`SELECT id FROM "SendingDomain" WHERE domain=${domain} FOR UPDATE`;
        await tx.$queryRaw`SELECT id FROM "SmtpRelayConnection" WHERE id=${p.x.r.id} FOR UPDATE`;
        const b=await tx.managedSendingDomain.findUnique({where:{domain}}),d=await tx.sendingDomain.findUnique({where:{domain}}),r=await tx.smtpRelayConnection.findUnique({where:{id:p.x.r.id}});
        if(!b||!d||!r||b.workspaceId!==workspaceId||b.leaseToken!==token||b.phase!=='SUPPORT_REQUIRED'||b.lastError!==p.x.b.lastError||b.providerWebhookId||b.encryptedSetup!==p.x.b.encryptedSetup||b.providerDomainId!==p.x.b.providerDomainId||b.sendingDomainId!==d.id||b.relayId!==r.id||digest(r)!==digest(p.x.r)||d.challengeHash!==p.x.d.challengeHash||d.disabledAt||d.status!=='VERIFIED'||(d.dnsEvidence as any)?.owned!==true||d.workspaceId!==workspaceId)stop('RECOVERY_CHECKPOINT_CHANGED');if(Date.now()-p.checkedAt>60000)stop('RECOVERY_EVIDENCE_EXPIRED');this.hold();
        if(await tx.campaignSendJob.count({where:{relayId:r.id}})||await tx.campaignApiSubmission.count({where:{relayId:r.id}})||await tx.smtpRelayConnection.count({where:{id:{not:r.id},providerReference:b.providerDomainId}})||await tx.managedSendingDomain.count({where:{domain:{not:domain},OR:[{providerDomainId:b.providerDomainId},{providerWebhookId:{not:null}},{leaseUntil:{gt:new Date()}}]}}))stop('RECOVERY_COMPETING_REFERENCE');
        const c=decryptCredentials(workspaceId,r.id,r.credentials),s={...p.x.s,webhookId:hook.id,webhookSecret:hook.signing_secret};
        await tx.smtpRelayConnection.update({where:{id:r.id},data:{credentials:encryptCredentials(workspaceId,r.id,{...c,webhookId:hook.id,webhookSecret:hook.signing_secret}),status:'UNTESTED',testedVersion:null,lastFailure:null}});
        await tx.managedSendingDomain.update({where:{domain},data:{encryptedSetup:encryptCredentials(workspaceId,'managed-domain:'+domain,s),providerWebhookId:hook.id,phase:'ACTIVE',lastError:null,leaseToken:null,leaseUntil:null}});
        await recordSharedWebhook(tx,hook.id,hook.signing_secret);
        await tx.sendRateBucket.update({where:{key:fenceKey},data:{count:2,resetAt:new Date(0)}});
        await tx.auditEvent.create({data:{workspaceId,action:'managed-webhook-recovered',metadata:{domain,plan:approvedPlan,webhookId:hook.id,relayId:r.id,created:!p.hook}}});
      },{timeout:10000});
      return {...p.report,changed:true,webhookId:hook.id,connectionTestRequired:true};
    }catch(e){
      // Deliberately retain the durable fence/intent after ANY post-claim error.
      // A provider success followed by a DB failure must be adopted, not resent.
      // A stop before the create marker is audited as not submitted; the fence
      // and quiet period still require a fresh preview and newly reviewed plan.
      if(!submitted)await this.db.auditEvent.create({data:{workspaceId,action:'managed-webhook-recovery-stopped-before-submit',metadata:{domain,token,code:e instanceof ManagedProviderError?e.code:'RECOVERY_STOPPED'}}}).catch(()=>undefined);
      throw e;
    }
  }
}
