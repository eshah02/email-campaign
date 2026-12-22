import { releaseLapsedReservation } from './domain-reservation';
import { recordSharedWebhook, sharedWebhook, WebhookSecretError, type SharedWebhook } from './managed-webhook-secret';
import { managedWebhookEndpoint, managedWebhookInventory } from './managed-webhook-recovery';
import { domainReadiness } from './domain-authentication';
import { discoverManagedDomain } from './managed-domain-discovery';
import { randomUUID } from 'node:crypto';
import type { SendingSetupService } from './sending-setup.service';
import { clean, decryptCredentials, onboardingDomainName, validateSendingDomain, encryptCredentials, encryptionConfigured, equal, fail, object, publicBase } from './security';
import { discoverDnsProvider, publicDnsRecords } from './domain-onboarding-guidance';
import { recordChecks, setupReadiness, setupRecords, spfGuidance } from './domain-setup-readiness';
import { absoluteRecordName, classifySpf, dnsTxt } from './domain-dns';
import { ManagedProvider, ManagedProviderError, managedOnboardingEnabled, managementKey, providerUuid, databaseUnavailable } from './managed-provider';
import { resendEvents } from './resend-campaign';
import { confirmationSuspension } from './sender-confirmation';
import { requireDomainEntitlement, reserveNewProviderDomain, RESERVATION_LEASE_MS } from '../billing/domain-capacity';
import { autoApproveWorkspace } from './auto-approval';

export class DomainOnboardingService {
  discover=discoverDnsProvider;
  provider:ManagedProvider;
  constructor(readonly db:any,readonly setup:SendingSetupService){
    this.provider=new ManagedProvider(async()=>{
      // Shared account budget, across workspaces and backend instances. A refusal
      // happens before the provider request and is always safe to retry.
      try{await setup.limit('managed-resend-provider',1,1100)}catch(e){if((e as any)?.getStatus?.()===429)throw new ManagedProviderError('PROVIDER_RATE_LIMITED');throw e}
    });
  }
  async configuration(){let available=false;try{await this.enabled();available=true}catch(e){if(databaseUnavailable(e))throw e}return {available,automaticAvailable:false,method:'GUIDED',reason:available?'GUIDED_DNS_SETUP':'ADMINISTRATOR_SETUP_REQUIRED'};}
  private async enabled(){managementKey();if(!encryptionConfigured())fail('Your administrator must configure secure sending storage.',503);try{await this.db.managedSendingDomain.count({take:1})}catch(e){if((e as any)?.code!=='P2021')throw e;fail('Your administrator must complete the managed sending database setup before onboarding domains.',503)}}
  private async domain(w:string,id:string){const d=await this.db.sendingDomain.findFirst({where:{workspaceId:w,id:clean(id,'domain ID',100,true),disabledAt:null}});if(!d)fail('Domain setup not found',404);return d}
  async start(w:string,actor:string,raw:unknown){
    await this.enabled();const b=object(raw,['domain']),name=onboardingDomainName(b.domain);
    await this.setup.limit('managed-domain-start:'+w,6,3600000);
    validateSendingDomain(name);
    let existing=await this.db.sendingDomain.findUnique({where:{domain:name}});
    // Phase 7C (K-D2): another workspace's lapsed, unverified reservation can be released.
    if(existing&&existing.workspaceId!==w){await releaseLapsedReservation(this.db,name,w);existing=null;}
    if(existing?.disabledAt)fail('This domain is disabled. Ask your workspace administrator to review it.',409);
    let d=existing;
    if(!d)validateSendingDomain(name);
    if(!d){try{d=await this.setup.createDomain(w,actor,{domain:name,dkimSelector:'resend'})}catch(e){if((e as any).code==='P2002')fail('This domain is already being set up. Refresh or contact support.',409);throw e}}
    return this.status(w,d.id);
  }
  async status(w:string,id:string){
    await this.enabled();const d=await this.domain(w,id),binding=await this.db.managedSendingDomain.findUnique({where:{domain:d.domain}});
    if(binding&&binding.workspaceId!==w)fail('Domain setup not found',404);
    const relay=binding?.relayId?await this.db.smtpRelayConnection.findFirst({where:{id:binding.relayId,workspaceId:w}}):null;
    const senderFields={id:true,email:true,displayName:true,verificationStatus:true,confirmedRelayVersion:true,postalAddress:true,verifiedAt:true,workspaceId:true,sendingDomainId:true,relayId:true,disabledAt:true};
    const senders=relay?await this.db.senderAddress.findMany({where:{workspaceId:w,sendingDomainId:d.id,relayId:relay.id,disabledAt:null},select:senderFields}):[];
    const sender=senders.find((s:any)=>s.verificationStatus==='MAILBOX_CONFIRMED'&&s.verifiedAt&&s.confirmedRelayVersion===relay.version&&s.postalAddress);
    // Identities for this domain that are disabled or linked to a different
    // connection (e.g. created in Sender identities): shown so onboarding does
    // not invite a duplicate. Same workspace and domain only; no credentials.
    const otherSenders=await this.db.senderAddress.findMany({where:{workspaceId:w,sendingDomainId:d.id,NOT:{id:{in:senders.map((s:any)=>s.id)}}},select:{id:true,email:true,verificationStatus:true,disabledAt:true},take:20});
    // Automatic approval: a domain verified in Resend (phase ACTIVE) makes an eligible workspace approved.
    if(binding?.phase==='ACTIVE')try{await autoApproveWorkspace(this.db,w)}catch(e){if(databaseUnavailable(e))throw e}
    const settings=await this.setup.settings(w),blocked:string[]=[];
    if(!managedOnboardingEnabled()||process.env.ENABLE_RESEND_CAMPAIGNS!=='true')blocked.push('Your administrator has not activated this sending method.');
    if(!settings.configured||!settings.smtpEnabled)blocked.push('Your workspace administrator must authorize external sending.');
    if(settings.platformSuspended||settings.suspended)blocked.push('Sending is safely suspended. Setup checks do not send email.');
    if(!relay?.enabled||relay.status!=='CONNECTED'||relay.testedVersion!==relay.version||!relay.lastSuccessAt||Date.now()-relay.lastSuccessAt.getTime()>86400000)blocked.push('The connection still needs a successful current check.');
    if(d.status!=='VERIFIED'||!d.lastCheckedAt||Date.now()-d.lastCheckedAt.getTime()>3600000||d.dmarcStatus!=='POLICY_PUBLISHED')blocked.push('Domain ownership and email authentication need a fresh successful check.');
    if(d.dmarcStatus==='INVALID')blocked.push('The existing email policy at _dmarc.'+d.domain+' is invalid. Ask your domain administrator to correct it; do not add a second policy or replace it with a weaker one.');
    if(d.dmarcStatus==='INCONCLUSIVE')blocked.push('Your domain records could not be checked reliably. Wait and check again; an unavailable lookup is not proof of verification.');
    if(!sender)blocked.push('Confirm a sender mailbox and enter your business postal address.');
    const records=setupRecords(d,binding);
    // Phase 7B: separate, server-computed display flags. Plain (SMTP) domains are
    // assessed against this workspace's own connections for exactly this domain.
    const readinessRelays=binding?(relay?[relay]:[]):await this.db.smtpRelayConnection.findMany({where:{workspaceId:w,mode:{in:['SMTP','RESEND']},allowedDomains:{has:d.domain}},take:20});
    const readinessSenders=binding?senders:await this.db.senderAddress.findMany({where:{workspaceId:w,sendingDomainId:d.id,disabledAt:null},select:senderFields,take:50});
    const checks=recordChecks(d,binding,records);
    const readiness=setupReadiness({workspaceId:w,domain:d,binding,relays:readinessRelays,senders:readinessSenders,settings,managedMethodEnabled:managedOnboardingEnabled()&&process.env.ENABLE_RESEND_CAMPAIGNS==='true',checks});
    const complete=!blocked.length&&readiness.readyToSend;
    const state=binding?.phase==='SUPPORT_REQUIRED'?'SUPPORT_REQUIRED':!binding?.providerDomainId?'SETUP_REQUIRED':binding.phase!=='ACTIVE'?'DNS_CHECKING':!sender?'SENDER_SETUP_REQUIRED':complete?'SETUP_COMPLETE':'VERIFIED';
    return {status:d.status,lastCheckedAt:readiness.lastCheckedAt,checkFresh:readiness.checkFresh,domainAuthenticated:readiness.domainAuthenticated,readyToSend:complete,blockers:readiness.blockers,stage:complete||readiness.stage!=='READY_TO_SEND'?readiness.stage:'AUTHENTICATED_SENDING_PAUSED',checks,spf:spfGuidance(d,records),managed:!!binding,ownershipVerified:d.status==='VERIFIED'&&!d.disabledAt,authentication:relay?domainReadiness(d,relay):null,dmarcPolicy:(d.dnsEvidence as any)?.dmarcPolicy||null,id:d.id,domain:d.domain,state,phase:binding?.phase||'OWNERSHIP_REQUIRED',lastError:binding?.lastError||null,provider:await this.discover(d.domain),records,relayId:relay?.id||null,connectionStatus:relay?.status||null,senders:senders.map(({confirmedRelayVersion,workspaceId,sendingDomainId,relayId,disabledAt,...s}:any)=>s),otherSenders:otherSenders.map((s:any)=>({id:s.id,email:s.email,verificationStatus:s.verificationStatus,disabled:!!s.disabledAt})),suggestedFrom:'hello@'+d.domain,blocked,confirmationAvailable:!!relay&&relay.enabled&&relay.status==='CONNECTED'&&settings.configured&&settings.smtpEnabled&&!confirmationSuspension({mode:relay.mode,platformControlSuspended:settings.platformControlSuspended,workspaceSuspended:settings.suspended})&&process.env.ENABLE_RESEND_CAMPAIGNS==='true',setupComplete:complete,campaignApprovalRequired:true,message:complete?'Sender setup is complete. Each campaign still requires its own approval and consenting recipients.':'Complete the steps below. No campaign is authorized by domain setup alone.'};
  }
  private saveSecret(binding:any,secret:Record<string,string>){return encryptCredentials(binding.workspaceId,'managed-domain:'+binding.domain,secret)}
  private async existingProviderDomain(binding:any){
    return discoverManagedDomain(this.db,this.provider,binding,()=>this.pauseProvider());
  }
  private async sharedWebhook(binding:any,secret:Record<string,string>,token:string,update:(data:any)=>Promise<void>){
    // Reserved durable fence, not an expiring rate bucket. Never prune this key
    // as ordinary quota history: 1 means unresolved creation, 2 means created.
    const endpoint=managedWebhookEndpoint();
    const bucketKey='managed-shared-webhook';
    const source=await this.db.$transaction(async(tx:any)=>{
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'managed-shared-webhook'}))`;
      // Any recorded shared webhook is reusable; its phase may change during a
      // later provider-domain recheck, but the account-level hook is unchanged.
      // Phase 7C (K-S4): reuse the shared webhook from its dedicated record (or a unanimous
      // binding consensus), never "the oldest binding". Disagreement fails closed.
      let known:SharedWebhook|null=null;try{known=await sharedWebhook(tx)}catch(e){if(!(e instanceof WebhookSecretError&&e.code==='NOT_CONFIGURED'))throw new ManagedProviderError('PROVIDER_BINDING_MISMATCH')}
      if(known)return known;
      const bucket=await tx.sendRateBucket.findUnique({where:{key:bucketKey}});
      if(bucket?.count===1&&bucket.resetAt>new Date())throw new ManagedProviderError('PROVIDER_SETUP_BUSY');
      if(bucket?.count)throw new ManagedProviderError('SHARED_WEBHOOK_RECONCILIATION_REQUIRED',true);
      await tx.sendRateBucket.upsert({where:{key:bucketKey},create:{key:bucketKey,count:1,resetAt:new Date(Date.now()+60000)},update:{count:1,resetAt:new Date(Date.now()+60000)}});
      return null;
    });
    if(source){
      if(!providerUuid(source.webhookId)||!source.secrets[0])throw new ManagedProviderError('PROVIDER_BINDING_MISMATCH');
      secret={...secret,webhookId:source.webhookId,webhookSecret:source.secrets[0]};
      if(source.source==='consensus')await recordSharedWebhook(this.db,source.webhookId,source.secrets[0]);
      await update({providerWebhookId:secret.webhookId,encryptedSetup:this.saveSecret(binding,secret),phase:'WEBHOOK_READY'});return secret;
    }
    try{
      await this.pauseProvider();
      if((await managedWebhookInventory(this.provider)).some(h=>h.endpoint===endpoint))throw new ManagedProviderError('SHARED_WEBHOOK_RECONCILIATION_REQUIRED',true);
      await this.pauseProvider();
      const hook=await this.provider.request('/webhooks','POST',{endpoint,events:resendEvents,status:'enabled'});
      if(!providerUuid(hook.id)||!/^whsec_[A-Za-z0-9+/=]+$/.test(hook.signing_secret||'')||Buffer.from(hook.signing_secret.slice(6),'base64').length<24)throw new ManagedProviderError('PROVIDER_RESPONSE_INVALID',true);
      secret={...secret,webhookId:hook.id,webhookSecret:hook.signing_secret};
      const data={providerWebhookId:hook.id,encryptedSetup:this.saveSecret(binding,secret),phase:'WEBHOOK_READY'};
      await this.db.$transaction(async(tx:any)=>{
        const changed=await tx.managedSendingDomain.updateMany({where:{domain:binding.domain,workspaceId:binding.workspaceId,leaseToken:token},data});if(!changed.count)throw new ManagedProviderError('PROVISIONING_RECONCILIATION_REQUIRED',true);
        await tx.sendRateBucket.update({where:{key:bucketKey},data:{count:2,resetAt:new Date(0)}});
        await recordSharedWebhook(tx,hook.id,hook.signing_secret);
      });
      Object.assign(binding,data);return secret;
    }catch(e){
      if(e instanceof ManagedProviderError&&!e.uncertain)await this.db.sendRateBucket.updateMany({where:{key:bucketKey,count:1},data:{count:0,resetAt:new Date(0)}});
      throw e;
    }
  }
  async check(w:string,id:string,actor:string){
    await this.enabled();await this.setup.limit('managed-domain-check:'+w+':'+id,1,15000);
    const d=await this.domain(w,id);
    // A fresh workspace-specific proof is mandatory even for an already verified
    // domain in the shared provider account. Provider status cannot replace it.
    const verified=await this.setup.verifyDomain(w,id,undefined,false);
    const evidence=verified.dnsEvidence;
    if(verified.status!=='VERIFIED'||!evidence||typeof evidence!=='object'||Array.isArray(evidence)||evidence.owned!==true)return this.status(w,id);
    let binding=await this.db.managedSendingDomain.upsert({where:{domain:d.domain},create:{domain:d.domain,workspaceId:w,sendingDomainId:id},update:{}});
    if(binding.workspaceId!==w||binding.sendingDomainId!==id)fail('Domain setup not found',404);
    if(binding.phase==='SUPPORT_REQUIRED'&&!await this.sharedWebhookReusable(binding))return this.status(w,id);
    const token=randomUUID(),acquired=await this.db.managedSendingDomain.updateMany({where:{domain:d.domain,workspaceId:w,OR:[{leaseUntil:null},{leaseUntil:{lt:new Date()}}]},data:{leaseToken:token,leaseUntil:new Date(Date.now()+120000)}});
    if(!acquired.count)fail('A check is already running. Please wait and check again.',409);
    // The upsert result can precede another check's completed lease. Read the
    // durable checkpoint after acquisition, so a stale caller cannot recreate it.
    const update=async(data:any)=>{const changed=await this.db.managedSendingDomain.updateMany({where:{domain:d.domain,workspaceId:w,leaseToken:token},data});if(!changed.count)fail('Setup changed. Refresh before continuing.',409);binding={...binding,...data}};
    const ownershipCurrent=async()=>{const current=await this.db.sendingDomain.findFirst({where:{id,workspaceId:w}});if(!current||current.disabledAt||current.status!=='VERIFIED'||current.challengeHash!==verified.challengeHash||(current.dnsEvidence as any)?.owned!==true)fail('Domain ownership changed during setup. Recheck ownership before continuing.',409)};
    try{
      binding=await this.db.managedSendingDomain.findFirstOrThrow({where:{domain:d.domain,workspaceId:w,leaseToken:token}});
      await ownershipCurrent();
      if(binding.phase==='SUPPORT_REQUIRED'){
        // Re-checked under this lease. Only the shared-fence wait state can resume,
        // and only into reuse of an already recorded webhook; never a new POST.
        if(!await this.sharedWebhookReusable(binding))return await this.status(w,id);
        await update({phase:'KEY_READY',lastError:null});
        await this.setup.audit(w,actor,'managed-shared-webhook-reuse-resumed',{domainId:id});
      }
      // A process may have stopped after a provider accepted a resource-create.
      // Never create another key/webhook blindly; support must reconcile it.
      if(binding.phase.endsWith('_IN_FLIGHT')){await update({phase:'SUPPORT_REQUIRED',lastError:'PROVISIONING_RECONCILIATION_REQUIRED'});return await this.status(w,id)}
      // Billing (M3): until this domain has its connection, every step creates something for the workspace in
      // EmailGenZ's campaign Resend account (a new or adopted domain, a sending key, a connection). Each needs a paid
      // Domain Sending entitlement; nothing is created or adopted without one.
      if(!binding.relayId)await requireDomainEntitlement(this.db,w);
      if(!binding.providerDomainId){
        let created:any=await this.existingProviderDomain(binding);
        await ownershipCurrent();
        if(!created){
          // Billing (M2): a new domain in EmailGenZ's campaign Resend account needs free, verified account capacity.
          // The count and this binding's DOMAIN_IN_FLIGHT reservation are one serialized step, so concurrent onboardings
          // cannot take the same final slot. Checked before anything is submitted; existing domains are unaffected.
          // The setup window is renewed first, so waiting for another reservation cannot let this lease lapse.
          await update({leaseUntil:new Date(Date.now()+RESERVATION_LEASE_MS)});
          await reserveNewProviderDomain(this.db,this.provider,{domain:d.domain,workspaceId:w,leaseToken:token},()=>this.pauseProvider());
          binding={...binding,phase:'DOMAIN_IN_FLIGHT',lastError:null};
          await this.pauseProvider();
          try{created=await this.provider.request('/domains','POST',{name:d.domain,capabilities:{sending:'enabled',receiving:'disabled'}})}catch(e){
            if(!(e instanceof ManagedProviderError)||!['PROVIDER_DOMAIN_REQUIRES_SUPPORT','PROVIDER_CONFIGURATION_REQUIRED'].includes(e.code))throw e;
            created=await this.existingProviderDomain(binding);if(!created)throw e;
          }
        }
        if(!providerUuid(created.id)||created.name!==d.domain)throw new ManagedProviderError('PROVIDER_RESPONSE_INVALID',true);
        await ownershipCurrent();
        await update({providerDomainId:created.id,records:publicDnsRecords(created.records),phase:'DNS_REQUIRED'});
        await this.recordSpfHosts(w,id,verified.challengeHash,d.domain,binding.records);
      }else{
        const domain=await this.provider.request('/domains/'+binding.providerDomainId);
        if(domain.id!==binding.providerDomainId||domain.name!==d.domain)throw new ManagedProviderError('PROVIDER_BINDING_MISMATCH');
        await update({records:publicDnsRecords(domain.records),lastError:null});
        await this.recordSpfHosts(w,id,verified.challengeHash,d.domain,binding.records);
        if(domain.status!=='verified'||domain.capabilities?.sending!=='enabled'){
          // A single bounded verification trigger; propagation is not failure.
          await this.pauseProvider();await this.provider.request('/domains/'+binding.providerDomainId+'/verify','POST');
          await update({phase:'DNS_REQUIRED'});return await this.status(w,id);
        }
        let secret=binding.encryptedSetup?decryptCredentials(w,'managed-domain:'+d.domain,binding.encryptedSetup):{};
        if(!secret.apiKey){
          await update({phase:'KEY_IN_FLIGHT'});await this.pauseProvider();
          const key=await this.provider.request('/api-keys','POST',{name:'campaign-'+id.slice(0,32),permission:'sending_access',domain_id:binding.providerDomainId});
          if(!providerUuid(key.id)||typeof key.token!=='string'||!/^re_[A-Za-z0-9_-]{10,200}$/.test(key.token))throw new ManagedProviderError('PROVIDER_RESPONSE_INVALID',true);
          secret={...secret,apiKey:key.token,apiKeyId:key.id};await update({encryptedSetup:this.saveSecret(binding,secret),phase:'KEY_READY'});
        }
        if(!binding.relayId){
          const relayId=randomUUID();
          await this.db.$transaction(async(tx:any)=>{
            await tx.smtpRelayConnection.create({data:{id:relayId,workspaceId:w,label:d.domain+' managed sending',host:'api.resend.com',port:443,tlsMode:'HTTPS',mode:'RESEND',credentials:encryptCredentials(w,relayId,{apiKey:secret.apiKey,managedDomain:d.domain}),allowedDomains:[d.domain],providerReference:binding.providerDomainId,webhookProvider:'resend'}});
            const changed=await tx.managedSendingDomain.updateMany({where:{domain:d.domain,workspaceId:w,leaseToken:token},data:{relayId}});if(!changed.count)fail('Setup changed. Refresh before continuing.',409);
          });
          binding={...binding,relayId};
        }
        if(!secret.webhookId){
          // Validate configuration before any in-flight checkpoint or reservation.
          managedWebhookEndpoint();
          await update({phase:'WEBHOOK_IN_FLIGHT'});
          secret=await this.sharedWebhook(binding,secret,token,update);
        }
        if(binding.phase!=='ACTIVE'){
          const relay=await this.db.smtpRelayConnection.findFirst({where:{id:binding.relayId,workspaceId:w,mode:'RESEND'}});
          if(!relay)fail('Managed connection changed. Contact support.',409);
          let current:Record<string,string>={};try{current=decryptCredentials(w,relay.id,relay.credentials||'')}catch{fail('Managed connection changed. Contact support.',409)}
          const sameKey=equal(current.apiKey||'',secret.apiKey||'')&&current.managedDomain===d.domain;
          // Re-activation after a provider-domain recheck: the relay already holds
          // this exact shared webhook. No credential rewrite; the test below rechecks.
          const sameHook=sameKey&&current.webhookId===secret.webhookId&&equal(current.webhookSecret||'',secret.webhookSecret||'');
          // A relay whose no-send test only reported the missing webhook is still
          // incomplete; it may receive the recorded hook, compared-and-set exactly.
          const incomplete=sameKey&&!current.webhookId&&!current.webhookSecret&&relay.status==='RESEND_WEBHOOK_CONFIGURATION_REQUIRED';
          if(!sameHook){
            const where=incomplete?{id:relay.id,workspaceId:w,mode:'RESEND',status:relay.status,credentials:relay.credentials}:{id:relay.id,workspaceId:w,mode:'RESEND',status:'UNTESTED'};
            const changed=await this.db.smtpRelayConnection.updateMany({where,data:{credentials:encryptCredentials(w,binding.relayId,{apiKey:secret.apiKey,webhookId:secret.webhookId,webhookSecret:secret.webhookSecret,managedDomain:d.domain}),...(incomplete?{status:'UNTESTED',testedVersion:null,lastFailure:null}:{})}});
            if(!changed.count)fail('Managed connection changed. Contact support.',409);
          }
          await update({phase:'ACTIVE',lastError:null});
        }
        await this.pauseProvider();
        await this.setup.testRelay(w,binding.relayId,actor);
      }
      await this.setup.audit(w,actor,'managed-domain-checked',{domainId:id,phase:binding.phase});
    }catch(e){
      if(databaseUnavailable(e))throw e;
      const code=e instanceof ManagedProviderError?e.code:'SETUP_CHECK_FAILED';
      const uncertain=e instanceof ManagedProviderError?e.uncertain:binding.phase.endsWith('_IN_FLIGHT');
      await update({phase:uncertain||['PROVIDER_DOMAIN_REQUIRES_SUPPORT','PROVIDER_BINDING_MISMATCH','PROVIDER_CONFIGURATION_REQUIRED'].includes(code)?'SUPPORT_REQUIRED':binding.phase==='KEY_IN_FLIGHT'?'DNS_REQUIRED':binding.phase==='WEBHOOK_IN_FLIGHT'?'KEY_READY':binding.phase==='DOMAIN_IN_FLIGHT'?'OWNERSHIP_REQUIRED':binding.phase,lastError:code});
    }finally{await this.db.managedSendingDomain.updateMany({where:{domain:d.domain,workspaceId:w,leaseToken:token},data:{leaseToken:null,leaseUntil:null}})}
    return this.status(w,id);
  }
  // SHARED_WEBHOOK_RECONCILIATION_REQUIRED is raised only before this binding
  // issued any webhook request (fence wait, or inventory found an unrecorded
  // hook). Once a shared webhook is recorded the fence is 2 and never returns to
  // 0, so resumption can only reuse that hook. Key/relay must already exist so
  // resumption cannot reach another provider create.
  private async sharedWebhookReusable(binding:any){
    if(binding.phase!=='SUPPORT_REQUIRED'||binding.lastError!=='SHARED_WEBHOOK_RECONCILIATION_REQUIRED'||binding.providerWebhookId||!providerUuid(binding.providerDomainId)||!binding.relayId)return false;
    try{const s=decryptCredentials(binding.workspaceId,'managed-domain:'+binding.domain,binding.encryptedSetup||'');if(!s.apiKey||!providerUuid(s.apiKeyId)||s.webhookId||s.webhookSecret)return false}catch{return false}
    return !!await this.db.managedSendingDomain.findFirst({where:{providerWebhookId:{not:null},domain:{not:binding.domain}},select:{domain:true}});
  }
  // Phase 7B: read-only TXT lookup at each host where the provider's SPF record
  // belongs, so existing SPF records can be explained (merge, never duplicate).
  // Nothing is written to DNS. Failures never block the check; they are recorded
  // as SPF_INCONCLUSIVE. Stored in the existing dnsEvidence JSON (no migration).
  txt=dnsTxt;
  private async recordSpfHosts(w:string,id:string,challengeHash:string|null,domain:string,records:unknown){
    try{
      const spf=/^v=spf1(?:\s|$)/i;
      const required=publicDnsRecords(records).filter(r=>r.type==='TXT'&&spf.test(r.value)).slice(0,3);
      const spfHosts=await Promise.all(required.map(async r=>{const host=absoluteRecordName(r.name,domain);try{const existing=(await this.txt(host)).filter(v=>spf.test(v.trim())).slice(0,5).map(v=>v.slice(0,1024));return {host,required:r.value,existing,classification:classifySpf(existing,r.value)}}catch{return {host,required:r.value,existing:[],classification:'SPF_INCONCLUSIVE'}}}));
      await this.db.$transaction(async(tx:any)=>{
        await tx.$queryRaw`SELECT id FROM "SendingDomain" WHERE id=${id} AND "workspaceId"=${w} FOR UPDATE`;
        const current=await tx.sendingDomain.findFirst({where:{id,workspaceId:w}});
        if(!current||current.challengeHash!==challengeHash||!current.dnsEvidence||typeof current.dnsEvidence!=='object'||Array.isArray(current.dnsEvidence))return;
        await tx.sendingDomain.update({where:{id},data:{dnsEvidence:{...current.dnsEvidence,spfHosts,spfCheckedAt:new Date().toISOString()}}});
      });
    }catch(e){if(databaseUnavailable(e))throw e}
  }
  // Provider requests share a low budget. No transaction is held while waiting.
  pauseProvider=()=>new Promise<void>(resolve=>setTimeout(resolve,1150));
}
