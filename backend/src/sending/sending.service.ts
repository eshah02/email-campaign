import { effectiveThresholds, healthSince, platformSuspend, platformApprovalRequired } from './sending-policy';
import { TrackingService } from '../analytics/tracking.service';
import { HttpException, Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { Database } from '../database';
import { CampaignService } from '../campaigns/campaign.service';
import { contactValues, escapeHtml, personalize, renderEmail } from '../campaigns/email-document';
import { buildSegmentWhere } from '../saas.controller';
import { activeJobs, SendingSetupService } from './sending-setup.service';
import { clean, fail, hash, object, publicBase, sendingConfigured, tokenFor, mailbox, encryptionConfigured } from './security';
import type { RelayResult } from './relay-adapter';
import { DispatchGateStopped } from './dispatch-gate';
import { GoogleService } from '../google/google.service';
import { ProviderRouter } from './provider-router';
import { numberSetting } from '../verification/smtp';
import { dispatchBlocked, dispatchIssues } from './dispatch-readiness';
import { domainReadiness } from './domain-authentication';
import { resendCampaignEnabled } from './resend-campaign';
import { deliveryState } from './delivery-state';
import { RECIPIENT_CONTEXT_HEADER } from './outbound-headers';
import { evaluateShadowAuthorization, reportShadowResume, senderAuthorizationIssues, senderGrantsEnforced, settleShadowEvaluations } from './sender-authorization';

type Tx=Prisma.TransactionClient;
const operators=['OWNER','ADMIN','CAMPAIGN_MANAGER'];
/** L1: no recipient is claimed more than this many times, whatever the reason. */
export const ABSOLUTE_CLAIM_LIMIT=50;
const terminal=['ACCEPTED_BY_RELAY','ACCEPTED_BY_PROVIDER','CAPTURED','BOUNCED','FAILED','CANCELLED','UNKNOWN','DELIVERED','COMPLAINED','UNSUBSCRIBED','SUPPRESSED'];
import { billingDispatchCheck, billingEnforced, planBuckets } from '../billing/entitlements';
import { reserveResendAccountUnit, resendAccountProblems } from './resend-account-limits';
import { autoApproveEligibleWorkspaces, MONITORED_SETUP_PHASES } from './auto-approval';
import { managedIdentityForRelay, managedSendingProblems, refreshPlatformDomain } from './managed-sending';
import { companyBuckets, companyDispatchRule, companyListAccess, companyListOwner, companyMayDispatch, companyRoom, isCompanyWorkspace } from './company-rules';
export const LIVE_INCLUDE={sender:{include:{sendingDomain:true}},relay:true,approval:true,revision:true,campaign:true} as const;
export function retryAt(attempt:number,now=Date.now(),random=Math.random){return new Date(now+Math.min(3600000,30000*2**Math.max(0,attempt-1))+Math.floor(random()*5000));}
export function approvedWhere(w:string,snapshot:any):Prisma.ContactWhereInput{const filter=snapshot.audienceFilter?buildSegmentWhere(snapshot.audienceFilter,w):{workspaceId:w};return {AND:[filter,{workspaceId:w,status:'SUBSCRIBED',consentAt:{not:null,lte:new Date()},consentSource:{not:null},consentEvents:{some:{status:'SUBSCRIBED',source:{not:''},occurredAt:{lte:new Date()}}},...(snapshot.verificationFilter?{verificationStatus:snapshot.verificationFilter}:{})}]};}
@Injectable()
export class SendingService implements OnModuleInit,OnModuleDestroy{
  private timer?:ReturnType<typeof setInterval>;
  private ticking=false;
  private stopping=false;
  private lastFailureLog=0;
  active=new Map<string,Promise<void>>();
  private maintenanceAt=0;
  constructor(readonly db:Database,readonly campaigns:CampaignService,readonly setup:SendingSetupService,readonly google:GoogleService,readonly providers:ProviderRouter,readonly tracking:TrackingService){}
  onModuleInit(){this.stopping=false;this.timer=setInterval(()=>void this.tick().catch(()=>this.reportWorkerFailure()),500);}
  stopPolling(){if(this.timer)clearInterval(this.timer);}
  private reportWorkerFailure(){if(Date.now()-this.lastFailureLog>60000){this.lastFailureLog=Date.now();console.warn('Sending worker operation failed. Check database availability; durable leases will recover. No recipient is automatically resent after possible submission.');}}
  async onModuleDestroy(){this.stopping=true;this.stopPolling();while(this.ticking)await new Promise(r=>setTimeout(r,20));await Promise.allSettled([...this.active.values(),...(this.evidenceRefresh?[this.evidenceRefresh]:[])]);await settleShadowEvaluations();}
  // An armed job must still pass the DNS (1 hour) and provider-connection
  // (24 hours) freshness gates at its due time and for every recipient. Rather
  // than pausing every scheduled send, the worker re-runs the same read-only
  // checks shortly before the job is due and while it runs. Nothing is
  // bypassed: a failed or unavailable check leaves the evidence stale (or
  // records the failure) and the live gates pause the job. Never runs while
  // sending is suspended, and never for jobs that are not armed.
  private refreshedAt=new Map<string,number>();
  private refreshDue(key:string,now:number,interval=600000){const last=this.refreshedAt.get(key)||0;if(now-last<interval)return false;this.refreshedAt.set(key,now);return true;}
  // M1: DNS and provider evidence refresh runs in the background, one cycle at a time, so a slow
  // tenant DNS server can never hold up preparing or claiming recipients for other tenants.
  // Dispatch decisions keep using the last saved domain status until a refresh completes.
  private evidenceRefresh:Promise<unknown>|null=null;
  private startEvidenceRefresh(){if(this.evidenceRefresh||this.stopping)return;this.evidenceRefresh=this.refreshDispatchEvidence().catch(()=>undefined).then(()=>this.stopping||!this.refreshDue('pending-sweep',Date.now(),60000)?0:this.recheckPendingDomains()).catch(()=>undefined).then(()=>this.stopping||!this.refreshDue('managed-sweep',Date.now(),SendingService.PENDING_RECHECK_INTERVAL_MS)?0:this.monitorManagedDomains()).catch(()=>undefined).finally(()=>{this.evidenceRefresh=null;});}
  static readonly REFRESH_BUDGET_MS=30000;
  async refreshDispatchEvidence(now=Date.now()){
    const budgetEnds=Date.now()+SendingService.REFRESH_BUDGET_MS;
    if(process.env.CAMPAIGN_SENDING_SUSPENDED==='true'||(await this.db.platformSendingControl.findUnique({where:{id:'global'}}))?.suspended)return 0;
    const jobs=await this.db.campaignSendJob.findMany({where:{mode:{in:['RESEND','SMTP']},OR:[{state:'PREPARING',dueAt:{lte:new Date(now+120000)}},{state:{in:['QUEUED','RUNNING']}}]},take:50,include:{sender:{include:{sendingDomain:true}},relay:true}});
    // Final-review M1: this background cycle is the only place dispatch re-verifies a domain (the
    // safeguards step in tick() no longer does). Domains of jobs that are sending (QUEUED/RUNNING) are
    // re-checked after 5 minutes, as safeguards did; upcoming jobs after 45 minutes. Each domain is
    // checked at most once per cycle, however many jobs share it.
    let refreshed=0;const checked=new Set<string>();
    for(const job of jobs){
      if(Date.now()>=budgetEnds)break; // M1: the rest is picked up by the next cycle
      const d=job.sender.sendingDomain;
      const active=['QUEUED','RUNNING'].includes(job.state),maxAge=active?300000:2700000;
      if(d&&!checked.has(d.id)&&!d.disabledAt&&d.workspaceId===job.workspaceId&&(!d.lastCheckedAt||now-d.lastCheckedAt.getTime()>maxAge)&&this.refreshDue('dns:'+d.id,now,active?300000:600000)){checked.add(d.id);try{await this.setup.verifyDomain(job.workspaceId,d.id,undefined,false);refreshed++;}catch{}}
      const r=job.relay,proof=(d?.dnsEvidence as any)?.providerChecks?.[r.id],old=(value:any)=>!value||now-new Date(value).getTime()>72000000;
      if(r.mode==='RESEND'&&r.workspaceId===job.workspaceId&&r.enabled&&r.status==='CONNECTED'&&r.testedVersion===r.version&&(old(r.lastSuccessAt)||old(proof?.checkedAt))&&this.refreshDue('relay:'+r.id,now)){try{await this.setup.refreshConnection(job.workspaceId,r.id);refreshed++;}catch{}}
    }
    return refreshed;
  }
  // Phase 7D (K-D5): DNS changes take time to propagate, so a domain waiting for its ownership record is
  // re-checked automatically instead of only when the user clicks Check: every 10 minutes for 48 hours
  // after it was added, at most PENDING_RECHECK_BATCH domains per cycle, inside the refresh budget. Only
  // PENDING domains qualify: FAILED (a wrong record), disabled and lapsed reservations need the user. The
  // check is the same DNS-only verification as the button (no provider API calls, nothing is sent), so
  // it also runs while sending is on hold. It never marks a domain verified on anything but its own
  // ownership record.
  static readonly PENDING_RECHECK_WINDOW_MS=48*3600000;static readonly PENDING_RECHECK_INTERVAL_MS=600000;static readonly PENDING_RECHECK_BATCH=5;
  async recheckPendingDomains(now=Date.now()){
    const budgetEnds=Date.now()+SendingService.REFRESH_BUDGET_MS,stale=new Date(now-SendingService.PENDING_RECHECK_INTERVAL_MS);
    const domains=await this.db.sendingDomain.findMany({where:{status:'PENDING',disabledAt:null,challengeHash:{not:null},createdAt:{gte:new Date(now-SendingService.PENDING_RECHECK_WINDOW_MS)},
      AND:[{OR:[{lastCheckedAt:null},{lastCheckedAt:{lt:stale}}]},{OR:[{reservationExpiresAt:null},{reservationExpiresAt:{gt:new Date(now)}}]}]},
      orderBy:{lastCheckedAt:{sort:'asc',nulls:'first'}},take:SendingService.PENDING_RECHECK_BATCH,select:{id:true,workspaceId:true}});
    let checked=0;
    for(const d of domains){if(Date.now()>=budgetEnds||this.stopping)break;if(!this.refreshDue('pending:'+d.id,now,SendingService.PENDING_RECHECK_INTERVAL_MS))continue;
      try{await this.setup.verifyDomain(d.workspaceId,d.id,undefined,false);checked++;}catch{}}
    return checked;
  }
  // Automatic domain monitoring (owner decision 2026-12-22): once a managed domain's ownership is verified,
  // EmailGenZ keeps checking it with Resend (register, DNS, verification, sending key) without the customer
  // pressing Check: every 10 minutes for 7 days after it was added, at most MANAGED_MONITOR_BATCH domains per
  // cycle, inside the refresh budget. The step is the same as the Check button and stays subject to its
  // entitlement, domain-capacity and provider rate limits; it sends nothing. Afterwards, workspaces with an
  // active managed domain are approved automatically when eligible (auto-approval.ts).
  static readonly MANAGED_MONITOR_WINDOW_MS=7*24*3600000;static readonly MANAGED_MONITOR_BATCH=3;
  async monitorManagedDomains(now=Date.now()){
    const budgetEnds=Date.now()+SendingService.REFRESH_BUDGET_MS;let checked=0;
    const since=new Date(now-SendingService.MANAGED_MONITOR_WINDOW_MS);
    // Domains in setup with Resend, plus guided-setup domains whose ownership was verified (for example by the
    // automatic ownership recheck) but that were never registered with Resend yet.
    const inSetup=await this.db.managedSendingDomain.findMany({where:{phase:{in:MONITORED_SETUP_PHASES},createdAt:{gte:since},OR:[{leaseUntil:null},{leaseUntil:{lt:new Date(now)}}]},orderBy:{updatedAt:'asc'},take:SendingService.MANAGED_MONITOR_BATCH,select:{workspaceId:true,sendingDomainId:true}});
    const unregistered=await this.db.sendingDomain.findMany({where:{status:'VERIFIED',disabledAt:null,dkimSelector:'resend',createdAt:{gte:since},managedSetup:null},orderBy:{createdAt:'asc'},take:SendingService.MANAGED_MONITOR_BATCH,select:{workspaceId:true,id:true}});
    const bindings=[...inSetup,...unregistered.map((d:any)=>({workspaceId:d.workspaceId,sendingDomainId:d.id}))];
    for(const b of bindings){if(Date.now()>=budgetEnds||this.stopping)break;if(!this.refreshDue('managed:'+b.sendingDomainId,now,SendingService.PENDING_RECHECK_INTERVAL_MS))continue;
      try{await this.setup.onboarding.check(b.workspaceId,b.sendingDomainId,null as any);checked++;}catch{}}
    // Managed Sending: the shared EmailGenZ domain is rechecked with Resend on the same cadence (no sending).
    try{if(Date.now()<budgetEnds&&!this.stopping)await refreshPlatformDomain(this.db,this.setup.onboarding.provider,this.setup.onboarding.pauseProvider);}catch{}
    // Managed Sending connections are retested here (stored state only, no Resend call), so a connection that was not
    // connected at setup, or whose 24-hour test expired before its first campaign, recovers without customer action.
    try{const stale=new Date(now-20*3600000);const rows=await this.db.managedSenderIdentity.findMany({where:{disabledAt:null,relay:{enabled:true,OR:[{status:{not:'CONNECTED'}},{testedVersion:null},{lastSuccessAt:null},{lastSuccessAt:{lt:stale}}]}},select:{workspaceId:true,relayId:true},take:20});
      for(const r of rows){if(Date.now()>=budgetEnds||this.stopping)break;try{await this.setup.testRelay(r.workspaceId,r.relayId,null as any);}catch{}}}catch{}
    try{await autoApproveEligibleWorkspaces(this.db);}catch{}
    return checked;
  }
  private async lock(tx:Tx,w:string,id:string){await tx.$queryRaw`SELECT id FROM "Campaign" WHERE id=${id} AND "workspaceId"=${w} FOR UPDATE`;return this.campaigns.get(w,id,tx);}
  async current(w:string,id:string){return this.db.campaignSendJob.findFirst({where:{workspaceId:w,campaignId:id,dispatchScope:'CAMPAIGN'},orderBy:{createdAt:'desc'},include:LIVE_INCLUDE});}
  async problems(job:any,tx:Tx=this.db,checkQuota=true){
    const errors:string[]=[],snapshot=job.snapshot as any;
    if(job.automationExecutionId){const action=await tx.automationExecution.findFirst({where:{id:job.automationExecutionId,workspaceId:job.workspaceId},include:{enrollment:{include:{workflow:true}}}});if(process.env.AUTOMATION_ENGINE_ENABLED!=='true'||!action||!['PENDING','RUNNING','WAITING_DELIVERY'].includes(action.status)||!['ACTIVE','WAITING'].includes(action.enrollment.status)||action.enrollment.workflow.status!=='ACTIVE')errors.push('AUTOMATION_NOT_ACTIVE');}
    if(job.experimentVariantId){const variant=await tx.experimentVariant.findFirst({where:{id:job.experimentVariantId,workspaceId:job.workspaceId},include:{experiment:true}});if(process.env.EXPERIMENT_ENGINE_ENABLED!=='true'||!variant||!['RUNNING','SCHEDULED'].includes(variant.experiment.status))errors.push('EXPERIMENT_NOT_ACTIVE');if(variant?.experiment.evaluateAt&&variant.experiment.evaluateAt<=new Date())errors.push('EXPERIMENT_WINDOW_ELAPSED');const approver=variant?.experiment.approvedBy?await tx.membership.findUnique({where:{workspaceId_userId:{workspaceId:job.workspaceId,userId:variant.experiment.approvedBy}}}):null;if(!approver||approver.status!=='ACTIVE'||!operators.includes(approver.role))errors.push('EXPERIMENT_APPROVER_REVOKED');}
    const setting=await tx.workspaceSendingSetting.upsert({where:{workspaceId:job.workspaceId},create:{workspaceId:job.workspaceId},update:{}});
    const platform=await tx.platformSendingControl.findUnique({where:{id:'global'}});
    const member=await tx.membership.findUnique({where:{workspaceId_userId:{workspaceId:job.workspaceId,userId:job.actorUserId}}});
    // Company Campaign Sending (A5): employees with permission to send also dispatch; plan and limits are checked here too.
    const company=await companyDispatchRule(tx,job,checkQuota);errors.push(...company.errors);
    // Billing core (PR1): the job's sending method needs a paid entitlement; checked at every dispatch step,
    // including the final pre-provider gate (checkQuota=false still checks the entitlement itself).
    errors.push(...(await billingDispatchCheck(tx,job,checkQuota)).errors);
    if(!member||member.status!=='ACTIVE'||!(company.company?companyMayDispatch(member.role,company.actorCanSend):operators.includes(member.role)))errors.push('DISPATCH_AUTHORIZATION_REVOKED');
    // Per-sender authorization. Enforced: evaluated in this transaction and fails closed (a lookup
    // error fails this dispatch step). Shadow (default): observational only, on the root client,
    // outside this transaction and not awaited, so it can never abort, delay or fail dispatch.
    if(senderGrantsEnforced())errors.push(...await senderAuthorizationIssues(tx,job));else evaluateShadowAuthorization(this.db,job);
    if(process.env.CAMPAIGN_SENDING_SUSPENDED==='true'||platform?.suspended)errors.push('PLATFORM_SUSPENDED');
    if(setting.suspended)errors.push('WORKSPACE_SUSPENDED');
    // Phase 7C (K-S3): shared-provider sending needs platform approval; checked at every dispatch step.
    if(platformApprovalRequired(job.mode)&&!setting.platformApprovedAt)errors.push('PLATFORM_APPROVAL_REQUIRED');
    // Shared Resend account allowance (all customers together). The final gate (checkQuota=false) runs after this
    // message reserved its unit, so it only re-checks that the limits are configured.
    if(job.mode==='RESEND'){const account=await resendAccountProblems(tx,billingEnforced());errors.push(...(checkQuota?account:account.filter(c=>c==='RESEND_ACCOUNT_LIMITS_NOT_CONFIGURED')));}
    if(job.campaign.deletedAt||['CANCELLED','CANCELED'].includes(job.campaign.status))errors.push('CAMPAIGN_CANCELLED');
    if(job.campaign.version!==job.revision.version||job.approval.revisionId!==job.revision.id||job.approval.status!=='APPROVED')errors.push('APPROVAL_INVALIDATED');
    const approvalMember=job.approval.reviewedBy?await tx.membership.findUnique({where:{workspaceId_userId:{workspaceId:job.workspaceId,userId:job.approval.reviewedBy}}}):null;
    if(!approvalMember||approvalMember.status!=='ACTIVE'||!(company.company?companyMayDispatch(approvalMember.role,company.approverAllowed):operators.includes(approvalMember.role)))errors.push('APPROVER_AUTHORIZATION_REVOKED');
    const policy=await tx.workspace.findUniqueOrThrow({where:{id:job.workspaceId},select:{campaignSeparationOfDuties:true}});
    if(policy.campaignSeparationOfDuties&&(job.approval.reviewedBy===job.approval.requestedBy||job.approval.reviewedBy===job.revision.actorUserId))errors.push('SEPARATION_OF_DUTIES');
    if(job.sender.disabledAt||job.sender.version!==snapshot.sender.version||job.sender.email!==snapshot.sender.email||job.sender.relayId!==job.relayId)errors.push('SENDER_CHANGED');
    if(!job.relay.enabled||job.relay.version!==job.relayVersion||job.relay.testedVersion!==job.relay.version)errors.push('RELAY_CONFIGURATION_CHANGED');
    const d=job.sender.sendingDomain||{};
    // Managed Sending: the sender is on EmailGenZ's shared domain, not a customer domain. The customer-domain checks
    // are replaced by the shared-domain and identity checks; every other check below still applies.
    const managed=job.mode==='RESEND'?await managedIdentityForRelay(tx,job.workspaceId,job.relayId):null;
    if(managed)errors.push(...await managedSendingProblems(tx,job,managed));
    if(job.mode!=='GMAIL'&&!managed&&(d.disabledAt||d.status!=='VERIFIED'||!d.dnsVerifiedAt))errors.push('DOMAIN_NOT_OWNED');
    if(['SMTP','RESEND'].includes(job.mode)){
      if(checkQuota)for(const key of ['delivery:workspace-day:'+job.workspaceId,'delivery:relay-day:'+job.relayId]){const bucket=await tx.sendRateBucket.findUnique({where:{key}});const max=key.includes('workspace-day')?setting.perDay:job.relay.perDay;if(bucket&&bucket.resetAt>new Date()&&bucket.count>=max)errors.push('DAILY_SUBMISSION_LIMIT_REACHED');}
      if(!managed&&(!d.challengeHash||!d.ownershipToken))errors.push('DOMAIN_REVERIFY_REQUIRED');if(!sendingConfigured()||!setting.smtpEnabled)errors.push('EXTERNAL_SENDING_DISABLED');
      if(job.relay.mode!==job.mode||job.relay.status!=='CONNECTED'||!job.relay.lastSuccessAt||Date.now()-job.relay.lastSuccessAt.getTime()>86400000)errors.push(job.mode==='RESEND'?'RESEND_CONNECTION_TEST_REQUIRED':'RELAY_TEST_REQUIRED');
      if(job.sender.verificationStatus!=='MAILBOX_CONFIRMED'||!job.sender.verifiedAt||job.sender.confirmedRelayVersion!==job.relay.version)errors.push('MAILBOX_CONFIRMATION_REQUIRED');
      if(!managed){
      if(!job.relay.allowedDomains.includes(d.domain)||!job.relay.providerReference||job.mode==='SMTP'&&!job.relay.dkimAttested)errors.push('PROVIDER_SENDER_AUTHORIZATION_REQUIRED');
      if(!d.lastCheckedAt||Date.now()-d.lastCheckedAt.getTime()>3600000)errors.push('DNS_RECHECK_REQUIRED');
      errors.push(...domainReadiness(d,job.relay).errors.filter(code=>!errors.includes(code)));
      }
      if(job.mode==='RESEND'&&(!resendCampaignEnabled()||job.relay.webhookProvider!=='resend'))errors.push('RESEND_CAMPAIGNS_DISABLED');
      try{publicBase(job.mode);}catch{errors.push('PUBLIC_HTTPS_UNSUBSCRIBE_ORIGIN_REQUIRED');}
    }else if(job.mode==='GMAIL'){errors.push(...await this.google.problems(job,tx,setting,checkQuota));}else if(job.relay.mode!=='CAPTURE')errors.push('CAPTURE_CONNECTION_REQUIRED');
    return {errors,setting};
  }
  async start(w:string,id:string,actor:string,raw:unknown){
    const b=object(raw,['version','idempotencyKey','scheduled']);const key=clean(b.idempotencyKey,'idempotency key',100,true);
    return this.db.$transaction(async tx=>{
      const c=await this.lock(tx,w,id);if(c.version!==b.version)fail('Campaign changed. Reload before dispatch.',409);
      const old=await tx.campaignSendJob.findUnique({where:{workspaceId_idempotencyKey:{workspaceId:w,idempotencyKey:key}}});if(old){if(old.campaignId!==id||old.dispatchScope!=='CAMPAIGN')fail('Idempotency key already used by a different dispatch scope',409);const currentRevision=await tx.campaignRevision.findUnique({where:{campaignId_version:{campaignId:id,version:c.version}},select:{id:true}});if(old.revisionId!==currentRevision?.id)fail('Idempotency key belongs to another revision. Use a new dispatch key for the newly approved revision.',409);return old;}
      if(!['APPROVED','SCHEDULED'].includes(c.status))fail('Approve the current revision before dispatch',409);
      if(await tx.campaignSendJob.count({where:{workspaceId:w,campaignId:id,dispatchScope:'CAMPAIGN',state:{in:activeJobs}}}))fail('A dispatch job already exists. Use its controls.',409);
      const revision=await tx.campaignRevision.findUnique({where:{campaignId_version:{campaignId:id,version:c.version}}});const approval=revision?await tx.campaignApproval.findFirst({where:{workspaceId:w,campaignId:id,revisionId:revision.id,status:'APPROVED'},orderBy:{reviewedAt:'desc'}}):null;
      if(!revision||!approval)fail('A valid approval for this revision is required',409);
      const saved=revision!.snapshot as any;
      if(!Object.hasOwn(saved,'audienceFilter')||!saved.segmentId)fail('Save and approve a new revision to freeze audience rules for delivery',409);
      const sender=await tx.senderAddress.findFirst({where:{id:c.senderAddressId??'',workspaceId:w},include:{sendingDomain:true,relay:true}});if(!sender?.relay)fail('Select a sender associated with a tested connection');
      if(saved.senderVersion!==sender!.version)fail('Sender configuration changed. Save and review the campaign again',409);
      if(c.replyTo)mailbox(c.replyTo);if(!sender!.postalAddress.trim()||!c.senderName.trim()||!renderEmail(saved.document).unsubscribe)fail('Sender identification, postal address, and unsubscribe content are required');
      const mode=sender!.relay!.mode,dueAt=b.scheduled===true?c.scheduledAt:new Date();if(!dueAt)fail('Save a future schedule before arming it');if(b.scheduled===true&&dueAt<=new Date())fail('The saved schedule time has passed and was never armed, so nothing was sent. Reschedule for a future time or send now.',409);
      const ws=await tx.workspace.findUniqueOrThrow({where:{id:w},select:{name:true}});
      // Managed Sending: the shared domain always shows the sender name the Owner set up, never a per-campaign name.
      const managedName=sender!.relay!.mode==='RESEND'&&await tx.managedSenderIdentity.findFirst({where:{workspaceId:w,relayId:sender!.relay!.id},select:{workspaceId:true}})?sender!.displayName:null;
      const snapshot={...saved,sender:{id:sender!.id,version:sender!.version,email:sender!.email,name:managedName??c.senderName,replyTo:c.replyTo||sender!.replyTo,postalAddress:sender!.postalAddress,domain:sender!.email.split('@')[1]},workspaceName:ws.name};
      const candidate={workspaceId:w,campaign:c,approval:approval!,revision:revision!,sender:sender!,relay:sender!.relay!,actorUserId:actor,relayVersion:sender!.relay!.version,relayId:sender!.relay!.id,mode,snapshot};
      const checks=await this.problems(candidate,tx);if(checks.errors.length)dispatchBlocked(checks.errors);
      const existing=await tx.campaignSendJob.findFirst({where:{campaignId:id,revisionId:revision!.id,mode,dispatchScope:'CAMPAIGN'}});if(existing)fail('This revision already has a dispatch job. Duplicate the campaign for a deliberate new send.',409);
      const total=await tx.contact.count({where:approvedWhere(w,snapshot)});if(!total)fail('No consented, subscribed audience matches');if(total>checks.setting.maxRecipients||total>10000)fail('Audience exceeds the configured campaign limit');
      if(mode!=='CAPTURE'){const room=await companyRoom(tx,candidate);if(room&&total>room.room)throw new HttpException({code:room.code,message:'This campaign has more recipients than the sending allowance left for this period.',errors:[{code:room.code,message:'Allowance left: '+room.room}]},409);}
      if(mode==='GMAIL')await this.google.checkAudience(tx,candidate,total);
      const job=await tx.campaignSendJob.create({data:{workspaceId:w,campaignId:id,revisionId:revision!.id,approvalId:approval!.id,senderId:sender!.id,relayId:sender!.relay!.id,relayVersion:sender!.relay!.version,actorUserId:actor,mode,snapshot,idempotencyKey:key,dueAt}});
      const supersede=b.scheduled!==true&&mode!=='CAPTURE';if(supersede)await tx.campaignSchedule.updateMany({where:{workspaceId:w,campaignId:id,status:'SCHEDULED'},data:{status:'CANCELLED',cancelledAt:new Date()}});
      await tx.campaign.update({where:{id},data:{status:b.scheduled===true?'SCHEDULED':mode==='CAPTURE'?'READY_TO_SEND':'SENDING',...(supersede?{scheduledAt:null}:{})}});
      await tx.auditEvent.create({data:{workspaceId:w,actorUserId:actor,action:'sending.job-created',metadata:{jobId:job.id,revisionId:revision!.id,mode,scheduled:b.scheduled===true}}});return job;
    },{timeout:30000});
  }
  async control(w:string,id:string,actor:string,action:string){return this.db.$transaction(async tx=>{
    const c=await this.lock(tx,w,id);const job=await tx.campaignSendJob.findFirst({where:{workspaceId:w,campaignId:id,dispatchScope:'CAMPAIGN',state:{in:activeJobs}},orderBy:{createdAt:'desc'},include:LIVE_INCLUDE});if(!job)fail('No active dispatch job',409);
    let resumeAudit={};
    if(action==='resume'){if(job!.state!=='PAUSED')fail('Only paused jobs can resume',409);
      const administrative=job!.actorUserId!==actor,resumer=administrative?await tx.membership.findUnique({where:{workspaceId_userId:{workspaceId:w,userId:actor}}}):null;
      if(administrative&&!(resumer&&resumer.status==='ACTIVE'&&['OWNER','ADMIN'].includes(resumer.role))){if(senderGrantsEnforced())fail('Only the person who dispatched this campaign, or a workspace Owner or Admin, can resume it.',403);reportShadowResume(job!,actor);}
      resumeAudit={originalDispatcherUserId:job!.actorUserId,administrative};
      const checks=await this.problems(job,tx);
      // R-14 (security review M1): an administrative resume must pass the private-contacts rule as the person resuming,
      // not as the original dispatcher, or an admin could restart a send to an employee's unshared private contacts.
      if(administrative&&job!.snapshot&&!checks.errors.includes('COMPANY_PRIVATE_CONTACTS_NOT_SHARED')&&await isCompanyWorkspace(tx,w)){const owner=companyListOwner((job!.snapshot as any).audienceFilter);if(owner&&await companyListAccess(tx,w,(job!.snapshot as any).segmentId,owner,job!.campaign?.ownerUserId,actor,job!.revision?.actorUserId??null)!=='OK')checks.errors.push('COMPANY_PRIVATE_CONTACTS_NOT_SHARED');}
      if(checks.errors.length)dispatchBlocked(checks.errors,'Resume');await tx.campaignSendJob.update({where:{id:job!.id},data:{state:job!.preparedAt?'QUEUED':'PREPARING',reason:null}});await tx.campaign.update({where:{id},data:{status:job!.mode==='CAPTURE'?'READY_TO_SEND':'SENDING'}});}
    else if(action==='pause'){await tx.campaignSendJob.update({where:{id:job!.id},data:{state:'PAUSED',reason:'PAUSED_BY_CONTRIBUTOR'}});await tx.campaign.update({where:{id},data:{status:'PAUSED'}});}
    else if(action==='cancel'){await tx.campaignSendJob.update({where:{id:job!.id},data:{state:'CANCELLED',reason:'CANCELLED_BY_CONTRIBUTOR',completedAt:new Date()}});await tx.campaignRecipient.updateMany({where:{jobId:job!.id,state:{in:['QUEUED','DEFERRED']}},data:{state:'CANCELLED',processedAt:new Date(),reason:'CAMPAIGN_CANCELLED'}});await tx.campaignSchedule.updateMany({where:{workspaceId:w,campaignId:id,status:'SCHEDULED'},data:{status:'CANCELLED',cancelledAt:new Date()}});await tx.campaign.update({where:{id},data:{status:'CANCELLED',scheduledAt:null,approvedAt:null,approvedBy:null}});await tx.campaignApproval.updateMany({where:{id:job!.approvalId},data:{status:'INVALIDATED'}});}
    else fail('Invalid dispatch action');await tx.auditEvent.create({data:{workspaceId:w,actorUserId:actor,action:'sending.'+action,metadata:{jobId:job!.id,version:c.version,...resumeAudit}}});return tx.campaignSendJob.findUnique({where:{id:job!.id}});
  });}
  private async eligible(tx:Tx,w:string,snapshot:any,recipient:any){if(!recipient.contactId)return null;try{mailbox(recipient.email);}catch{return null;}const contact=await tx.contact.findFirst({where:{AND:[approvedWhere(w,snapshot),{id:recipient.contactId,normalizedEmail:recipient.normalizedEmail,email:recipient.email}]}});if(!contact||!contact.consentSource?.trim())return null;if(await tx.suppression.findUnique({where:{workspaceId_normalizedEmail:{workspaceId:w,normalizedEmail:contact.normalizedEmail}}}))return null;return contact;}
  private async prepare(){
    await this.db.$transaction(async tx=>{
      const rows=await tx.$queryRaw<{id:string}[]>`SELECT id FROM "CampaignSendJob" WHERE state='PREPARING' AND "dueAt" <= (NOW() AT TIME ZONE 'UTC') ORDER BY "createdAt" FOR UPDATE SKIP LOCKED LIMIT 1`;
      if(!rows.length)return;const job=await tx.campaignSendJob.findUniqueOrThrow({where:{id:rows[0].id},include:LIVE_INCLUDE});const checks=await this.problems(job,tx);if(checks.errors.length){await tx.campaignSendJob.update({where:{id:job.id},data:{state:'PAUSED',reason:checks.errors[0]}});if(!job.automationExecutionId&&!job.experimentVariantId)await tx.campaign.update({where:{id:job.campaignId},data:{status:'PAUSED'}});return;}
      // An armed scheduled send has started: the campaign is now sending, not merely scheduled.
      if(!job.automationExecutionId&&!job.experimentVariantId)await tx.campaign.updateMany({where:{id:job.campaignId,status:'SCHEDULED'},data:{status:job.mode==='CAPTURE'?'READY_TO_SEND':'SENDING'}});
      const snapshot=job.snapshot as any;const contacts=await tx.contact.findMany({where:{AND:[approvedWhere(job.workspaceId,snapshot),...(job.preparationCursor?[{id:{gt:job.preparationCursor}}]:[])]},orderBy:{id:'asc'},take:250});
      const suppressed=new Set((await tx.suppression.findMany({where:{workspaceId:job.workspaceId,normalizedEmail:{in:contacts.map(c=>c.normalizedEmail)}},select:{normalizedEmail:true}})).map(s=>s.normalizedEmail));
      const eligible=contacts.filter(c=>{try{mailbox(c.email);return !!c.consentSource?.trim()&&!suppressed.has(c.normalizedEmail);}catch{return false;}});if(job.total+eligible.length>checks.setting.maxRecipients||job.total+eligible.length>10000){await tx.campaignSendJob.update({where:{id:job.id},data:{state:'PAUSED',reason:'AUDIENCE_LIMIT_EXCEEDED'}});return;}
      await tx.campaignRecipient.createMany({data:eligible.map(c=>({workspaceId:job.workspaceId,jobId:job.id,contactId:c.id,contactWorkspaceId:job.workspaceId,email:c.email,normalizedEmail:c.normalizedEmail,destinationDomain:c.email.split('@')[1],messageId:randomUUID()+'@'+snapshot.sender.domain})),skipDuplicates:true});
      const total=await tx.campaignRecipient.count({where:{jobId:job.id}});if(job.mode==='GMAIL'){const account=await tx.googleEmailConnection.findFirstOrThrow({where:{workspaceId:job.workspaceId,relayId:job.relayId}}),usage=await this.google.usage(account,tx);if(total>usage.maxCampaignSize||total>usage.remaining){await tx.campaignSendJob.update({where:{id:job.id},data:{state:'PAUSED',reason:'GOOGLE_AUDIENCE_ALLOWANCE_EXCEEDED',total}});if(!job.automationExecutionId&&!job.experimentVariantId)await tx.campaign.update({where:{id:job.campaignId},data:{status:'PAUSED'}});return;}}await tx.campaignSendJob.update({where:{id:job.id},data:{total,preparationCursor:contacts.at(-1)?.id??job.preparationCursor,...(contacts.length<250?{preparedAt:new Date(),state:total?'QUEUED':'COMPLETED',completedAt:total?null:new Date(),reason:total?null:'NO_CURRENT_ELIGIBLE_RECIPIENTS'}:{})}});
      if(contacts.length<250&&!total)await tx.campaign.updateMany({where:{id:job.campaignId,status:{in:['SENDING','READY_TO_SEND','SCHEDULED']}},data:{status:job.mode==='CAPTURE'?'APPROVED':'COMPLETED'}});
    },{timeout:15000});
  }
  async reserve(tx:Tx,job:any,recipient:any,setting:any){if(job.mode==='CAPTURE')return true;const now=new Date();const limits=[['global-minute',numberSetting('SENDING_GLOBAL_PER_MINUTE',60,1,1000),60000],['workspace-minute:'+job.workspaceId,setting.perMinute,60000],['workspace-day:'+job.workspaceId,setting.perDay,86400000],['relay-minute:'+job.relayId,job.relay.perMinute,60000],['relay-day:'+job.relayId,job.relay.perDay,86400000],['destination:'+recipient.destinationDomain,numberSetting('SENDING_DESTINATION_PER_MINUTE',10,1,120),60000],...(await companyBuckets(tx,job)).map(b=>[b.key,b.max,b.ms] as const),...(await planBuckets(tx,job)).map(b=>[b.key,b.max,b.ms] as const)] as const;
    if(await tx.campaignRecipient.count({where:{state:'SENDING',leaseUntil:{gt:now},id:{not:recipient.id}}})>=numberSetting('SENDING_MAX_CONNECTIONS',3,1,10))return false;
    if(await tx.campaignRecipient.count({where:{state:'SENDING',leaseUntil:{gt:now},job:{relayId:job.relayId},id:{not:recipient.id}}})>=job.relay.maxConnections)return false;
    if(await tx.campaignRecipient.count({where:{state:'SENDING',leaseUntil:{gt:now},destinationDomain:recipient.destinationDomain,id:{not:recipient.id}}})>=2)return false;
    for(const [key,max,ms]of limits){const bucket=await tx.sendRateBucket.findUnique({where:{key:'delivery:'+key}});if(bucket&&bucket.resetAt>now&&(bucket.count>=max||bucket.nextAt>now))return false;}
    if(job.mode==='GMAIL'&&!await this.google.reserve(tx,job,recipient,setting))return false;
    if(job.mode==='RESEND'&&!await reserveResendAccountUnit(tx,billingEnforced()))return false;
    for(const [key,max,ms]of limits){const id='delivery:'+key,bucket=await tx.sendRateBucket.findUnique({where:{key:id}});const nextAt=new Date(Date.now()+(ms===60000?Math.ceil(ms/Math.max(1,max)):0));await tx.sendRateBucket.upsert({where:{key:id},create:{key:id,count:1,resetAt:new Date(Date.now()+ms),nextAt},update:bucket&&bucket.resetAt>now?{count:{increment:1},nextAt}:{count:1,resetAt:new Date(Date.now()+ms),nextAt}});}return true;
  }
  private async claim(){return this.db.$transaction(async tx=>{
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(718051)`;
    const rows=await tx.$queryRaw<{id:string}[]>`SELECT r.id FROM "CampaignRecipient" r JOIN "CampaignSendJob" j ON j.id=r."jobId" WHERE r.state IN ('QUEUED','DEFERRED') AND r."nextAttemptAt" <= (NOW() AT TIME ZONE 'UTC') AND j.state IN ('QUEUED','RUNNING') AND j."dueAt" <= (NOW() AT TIME ZONE 'UTC') ORDER BY r."nextAttemptAt",r.id FOR UPDATE OF r SKIP LOCKED LIMIT 20`;
    for(const row of rows){const recipient=await tx.campaignRecipient.findUniqueOrThrow({where:{id:row.id}});const job=await tx.campaignSendJob.findUniqueOrThrow({where:{id:recipient.jobId},include:LIVE_INCLUDE});const checks=await this.problems(job,tx);if(checks.errors.length){await tx.campaignSendJob.update({where:{id:job.id},data:{state:'PAUSED',reason:checks.errors[0]}});if(!job.automationExecutionId&&!job.experimentVariantId)await tx.campaign.update({where:{id:job.campaignId},data:{status:'PAUSED'}});continue;}
      if(recipient.attemptCount>=3&&(recipient.attemptCount>=ABSOLUTE_CLAIM_LIMIT||recipient.attemptCount>=10&&recipient.attemptCount-await this.gateStops(tx,recipient.id)>=10||await this.submittedAttempts(tx,recipient.id)>=3)){await tx.campaignRecipient.update({where:{id:recipient.id},data:{state:'FAILED',reason:'ATTEMPT_LIMIT',processedAt:new Date()}});continue;}
      const contact=await this.eligible(tx,job.workspaceId,job.snapshot,recipient);if(!contact){await tx.campaignRecipient.update({where:{id:recipient.id},data:{state:'CANCELLED',reason:'NO_LONGER_ELIGIBLE',processedAt:new Date()}});continue;}
      if(!await this.reserve(tx,job,recipient,checks.setting)){await tx.campaignRecipient.update({where:{id:recipient.id},data:{nextAttemptAt:new Date(Date.now()+2000),reason:'RATE_OR_CONNECTION_LIMIT'}});continue;}
      const leaseToken=randomUUID(),number=recipient.attemptCount+1;await tx.campaignRecipient.update({where:{id:recipient.id},data:{state:'SENDING',attemptCount:number,leaseToken,leaseUntil:new Date(Date.now()+120000),submissionStartedAt:null,reason:null}});await tx.deliveryAttempt.create({data:{workspaceId:recipient.workspaceId,recipientId:recipient.id,number}});await tx.campaignSendJob.update({where:{id:job.id},data:{state:'RUNNING'}});return {...recipient,attemptCount:number,leaseToken,job,contact};
    }return null;
  },{timeout:20000});}
  private async gate(r:any){await this.db.$transaction(async tx=>{
    // The caller holds the recipient consent mutex through transport submission.
    const job=await tx.campaignSendJob.findUniqueOrThrow({where:{id:r.jobId},include:LIVE_INCLUDE});const current=await tx.campaignRecipient.findUniqueOrThrow({where:{id:r.id}});
    // Phase 7C (K-S1): a stop here is "not submitted", never a delivery failure.
    if(!['QUEUED','RUNNING'].includes(job.state)||current.leaseToken!==r.leaseToken||current.state!=='SENDING')throw new DispatchGateStopped(['DISPATCH_STATE_CHANGED']);
    const stop=(await this.problems(job,tx,false)).errors;if(stop.length)throw new DispatchGateStopped(stop);
    if(!await this.eligible(tx,r.workspaceId,job.snapshot,current))throw new DispatchGateStopped(['NO_LONGER_ELIGIBLE']);
    await tx.campaignRecipient.update({where:{id:r.id},data:{submissionStartedAt:new Date()}});await tx.deliveryAttempt.update({where:{recipientId_number:{recipientId:r.id,number:r.attemptCount}},data:{state:'SUBMITTING'}});
  });}
  private async process(r:any){let result:RelayResult;try{
    // Capture has no transport side effects, but it still rechecks current eligibility.
    if(r.job.mode==='CAPTURE'){const job=await this.db.campaignSendJob.findUniqueOrThrow({where:{id:r.jobId},include:LIVE_INCLUDE});if(!['QUEUED','RUNNING'].includes(job.state)||(await this.problems(job)).errors.length||!await this.eligible(this.db,r.workspaceId,job.snapshot,r))result={state:'CANCELLED',errorCode:'NO_LONGER_ELIGIBLE'};else result=await this.renderAndDeliver(r);}else result=await this.renderAndDeliver(r);
  }catch{const current=await this.db.campaignRecipient.findUnique({where:{id:r.id},select:{submissionStartedAt:true}});result={state:current?.submissionStartedAt?'UNKNOWN':'FAILED',errorCode:current?.submissionStartedAt?'SUBMISSION_OUTCOME_UNCERTAIN':'RENDER_OR_CONFIGURATION_ERROR'};}
    if(result!.state==='NOT_SUBMITTED')return this.release(r,result!.errorCode||'DISPATCH_GATE_STOPPED');
    await this.finish(r,result!);
  }
  // Phase 7C (K-S1): the gate stopped this message before any provider submission. Return the
  // recipient to the queue (or cancel it with its cancelled job). No delivery event, provider
  // backoff or health event is written, so job statistics stay accurate; the next claim re-runs
  // every check, so a hold that is still on pauses the job instead of sending.
  private async release(r:any,code:string){const uncertain=await this.db.$transaction(async tx=>{
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${r.jobId}))`;const current=await tx.campaignRecipient.findUniqueOrThrow({where:{id:r.id}});
    if(current.leaseToken!==r.leaseToken||current.state!=='SENDING')return false;
    // Defensive: a recorded submission start means the outcome is uncertain; never requeue that.
    if(current.submissionStartedAt)return true;
    const job=await tx.campaignSendJob.findUniqueOrThrow({where:{id:r.jobId}}),cancelled=job.state==='CANCELLED';
    await tx.campaignRecipient.update({where:{id:r.id},data:{state:cancelled?'CANCELLED':'QUEUED',leaseToken:null,leaseUntil:null,nextAttemptAt:new Date(Date.now()+5000),processedAt:cancelled?new Date():null,reason:cancelled?'JOB_CANCELLED':code}});
    await tx.deliveryAttempt.updateMany({where:{recipientId:r.id,number:r.attemptCount,state:{in:['PREPARED','SUBMITTING']}},data:{state:'ABANDONED_BEFORE_SUBMISSION',errorCode:code,finishedAt:new Date()}});
    // L2: nothing was submitted (checked above), so the Resend submission envelope was never used.
    // Remove it; the next attempt creates a fresh one with a new 23-hour idempotency window instead of
    // reporting UNKNOWN after a long hold. An envelope with a provider message ID is never removed.
    await tx.campaignApiSubmission.deleteMany({where:{recipientId:r.id,workspaceId:r.workspaceId,providerMessageId:null}});
    return false;
  },{timeout:15000});if(uncertain)await this.finish(r,{state:'UNKNOWN',errorCode:'SUBMISSION_OUTCOME_UNCERTAIN'});}
  // Attempts abandoned before submission (gate stop, worker lease expiry) never reached a provider,
  // so they do not count towards the 3-attempt limit. A hard ceiling still bounds a poison message.
  // L1: dispatch-gate stops (a hold or check that changed between claim and submit) are not delivery
  // failures, so they do not count towards the 10-claim ceiling. Worker lease expiries still do, and
  // ABSOLUTE_CLAIM_LIMIT bounds any recipient. Counted only once a recipient reaches 10 claims.
  private async gateStops(tx:Tx,recipientId:string){return tx.deliveryAttempt.count({where:{recipientId,state:'ABANDONED_BEFORE_SUBMISSION',OR:[{errorCode:null},{errorCode:{not:'WORKER_LEASE_EXPIRED'}}]}});}
  private async submittedAttempts(tx:Tx,recipientId:string){return tx.deliveryAttempt.count({where:{recipientId,state:{not:'ABANDONED_BEFORE_SUBMISSION'}}});}
  private async renderAndDeliver(r:any){const snap=r.job.snapshot as any,contact=r.contact;const values=contactValues(contact,snap.workspaceName);
    const rendered=renderEmail(snap.document,values,snap.preheader),subject=personalize(snap.subject,rendered.document,values).text;if(/[\r\n\u0000]/.test(subject)||subject.length>998)fail('Personalized subject is invalid');
    const tokenId=randomUUID(),token=tokenFor(tokenId),url=publicBase(r.job.mode)+'/api/public/unsubscribe?token='+encodeURIComponent(token);
    await this.db.unsubscribeToken.create({data:{id:tokenId,workspaceId:r.workspaceId,recipientId:r.id,normalizedEmail:r.normalizedEmail,tokenHash:hash(token)}});
    let html=rendered.html.replaceAll('https://unsubscribe.invalid/',escapeHtml(url)).replace('</body>',`<p style="text-align:center;font:12px Arial;color:#64748b">${escapeHtml(snap.sender.name)} · ${escapeHtml(snap.sender.postalAddress)}</p></body>`);
    let text=rendered.plainText.replace('[Unsubscribe URL will be resolved by the future delivery engine]',url)+'\n\n'+snap.sender.name+' · '+snap.sender.postalAddress;
    ({html,text}=await this.tracking.apply(r,html,text));
    const dispatch=(onSubmit:()=>Promise<void>)=>this.providers.deliver(r.job.relay,{from:{name:snap.sender.name,address:snap.sender.email},to:r.email,replyTo:snap.sender.replyTo||snap.sender.email,subject,html,text,messageId:'<'+r.messageId+'>',envelope:{from:snap.sender.email,to:[r.email]},headers:{'List-Unsubscribe':'<'+url+'>','List-Unsubscribe-Post':'List-Unsubscribe=One-Click',[RECIPIENT_CONTEXT_HEADER]:r.id},disableFileAccess:true,disableUrlAccess:true},onSubmit);
    const automation=r.job.automationExecutionId?await this.db.automationExecution.findUnique({where:{id:r.job.automationExecutionId},select:{enrollment:{select:{workflowId:true}}}}):null;
    const experiment=r.job.experimentVariantId?await this.db.experimentVariant.findUnique({where:{id:r.job.experimentVariantId},select:{experimentId:true}}):null;
    if(r.job.mode==='CAPTURE'&&experiment)return this.db.$transaction(async lockTx=>{await lockTx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'experiment:'+experiment.experimentId}))`;const e=await lockTx.experiment.findUniqueOrThrow({where:{id:experiment.experimentId}});if(!['RUNNING','SCHEDULED'].includes(e.status))fail('Experiment stopped before capture',409);return dispatch(async()=>{});});
    if(r.job.mode==='CAPTURE'){if(!automation)return dispatch(async()=>{});return this.db.$transaction(async lockTx=>{await lockTx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'automation:'+automation.enrollment.workflowId}))`;const workflow=await lockTx.automationWorkflow.findUniqueOrThrow({where:{id:automation.enrollment.workflowId}});if(workflow.status!=='ACTIVE')fail('Automation paused before capture',409);return dispatch(async()=>{});});}
    return this.db.$transaction(async lockTx=>{if(experiment)await lockTx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'experiment:'+experiment.experimentId}))`;if(automation)await lockTx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'automation:'+automation.enrollment.workflowId}))`;await lockTx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${r.workspaceId+':'+r.normalizedEmail}))`;return dispatch(()=>this.gate(r));},{timeout:90000});
  }
  private async finish(r:any,result:RelayResult){await this.db.$transaction(async tx=>{
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${r.jobId}))`;const current=await tx.campaignRecipient.findUniqueOrThrow({where:{id:r.id}});if(current.leaseToken!==r.leaseToken||current.state!=='SENDING')return;
    const job=await tx.campaignSendJob.findUniqueOrThrow({where:{id:r.jobId}});let state:string=current.complainedAt?'COMPLAINED':current.bouncedAt?'BOUNCED':current.unsubscribedAt?'UNSUBSCRIBED':current.deliveredAt?'DELIVERED':r.job.mode==='RESEND'&&current.reason==='SUPPRESSED'?'SUPPRESSED':r.job.mode==='RESEND'&&current.reason==='FAILED'?'FAILED':r.job.mode==='RESEND'&&current.acceptedAt?'ACCEPTED_BY_PROVIDER':result.state;const providerQuota=(r.job.mode==='GMAIL'&&['GOOGLE_RATE_LIMITED','GOOGLE_QUOTA_EXHAUSTED'].includes(result.errorCode||''))||(r.job.mode==='RESEND'&&result.errorCode==='RESEND_RATE_LIMITED');const retry=state==='DEFERRED'&&(r.attemptCount<3||r.attemptCount<10&&await this.submittedAttempts(tx,r.id)<3)&&(!result.policy||providerQuota)&&job.state!=='CANCELLED';if(state==='DEFERRED'&&!retry)state=job.state==='CANCELLED'?'CANCELLED':'FAILED';
    await tx.deliveryAttempt.update({where:{recipientId_number:{recipientId:r.id,number:r.attemptCount}},data:{state:result.state,httpStatus:result.httpStatus,providerMessageId:result.providerMessageId,smtpCode:result.code,enhancedCode:result.enhancedCode,response:result.response,errorCode:result.errorCode,finishedAt:new Date(),captureMime:result.captureMime&&r.attemptCount===1&&await tx.deliveryAttempt.count({where:{...(r.job.automationExecutionId?{workspaceId:r.workspaceId,recipient:{job:{automationExecutionId:{not:null}}}}:{recipient:{jobId:r.jobId}}),captureMime:{not:null}}})<20?result.captureMime.slice(0,250000):null}});
    await tx.campaignRecipient.update({where:{id:r.id},data:{state,leaseToken:null,leaseUntil:null,nextAttemptAt:retry?providerQuota?new Date(Date.now()+Math.max(60000,result.retryAfterMs||0)):retryAt(r.attemptCount):new Date(),processedAt:retry?null:new Date(),reason:result.errorCode??(state==='CAPTURED'?'Prepared locally — not sent':null),providerMessageId:result.providerMessageId,acceptedAt:['ACCEPTED_BY_RELAY','ACCEPTED_BY_PROVIDER'].includes(result.state)?new Date():undefined,bouncedAt:state==='BOUNCED'?new Date():undefined}});
    if(state==='BOUNCED')await this.suppress(tx,r.workspaceId,r.normalizedEmail,'hard_bounce','SMTP_5.1.1',r.contactId);
    if(result.policy&&job.state!=='CANCELLED'){await tx.campaignSendJob.update({where:{id:r.jobId},data:{state:'PAUSED',reason:result.errorCode}});if(r.job.mode!=='GMAIL')await tx.smtpRelayConnection.update({where:{id:r.job.relayId},data:{status:result.errorCode||'POLICY_BLOCKED',lastFailure:result.errorCode,testedVersion:null}});if(!r.job.automationExecutionId&&!r.job.experimentVariantId)await tx.campaign.update({where:{id:r.job.campaignId},data:{status:'PAUSED'}});await tx.sendingHealthEvent.create({data:{workspaceId:r.workspaceId,jobId:r.jobId,code:result.errorCode||'POLICY_BLOCKED',severity:'error',message:'Sending paused. Review the provider or credential restriction; no alternate relay will be used.'}});}
    if(r.job.mode==='GMAIL')await this.google.applyResult(tx,r.job,result);
    if(result.state==='DEFERRED'&&r.job.mode==='SMTP'&&!result.policy){await tx.sendRateBucket.updateMany({where:{key:'delivery:relay-minute:'+r.job.relayId},data:{nextAt:retryAt(r.attemptCount)}});await tx.sendingHealthEvent.create({data:{workspaceId:r.workspaceId,jobId:r.jobId,code:'PROVIDER_BACKOFF',severity:'warning',message:'The relay deferred submission. Its sending pace has been reduced with a cooldown; retries remain bounded.'}});}
    if(state!=='CAPTURED'&&state!=='DEFERRED')await tx.deliveryEvent.create({data:{workspaceId:r.workspaceId,campaignId:r.job.campaignId,recipientId:r.id,contactId:current.contactId,contactWorkspaceId:current.contactId?r.workspaceId:null,eventType:state,providerEventId:'submission:'+r.id+':'+r.attemptCount,details:{provider:r.job.mode,httpStatus:result.httpStatus??null,providerMessageId:result.providerMessageId??null,smtpCode:result.code??null,enhancedCode:result.enhancedCode??null,errorCode:result.errorCode??null}}});
  },{timeout:15000});}
  async suppress(tx:Tx,w:string,email:string,reason:string,source:string,contactId?:string|null,addedBy?:string|null){
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${w+':'+email}))`;
    const old=await tx.suppression.findUnique({where:{workspaceId_normalizedEmail:{workspaceId:w,normalizedEmail:email}}});const rank:Record<string,number>={manual:1,unsubscribed:2,hard_bounce:3,complaint:4};const effective=old&&(rank[old.reason]||1)>(rank[reason]||1)?old.reason:reason;
    await tx.suppression.upsert({where:{workspaceId_normalizedEmail:{workspaceId:w,normalizedEmail:email}},create:{workspaceId:w,normalizedEmail:email,email,reason:effective,source,...(addedBy?{addedBy}:{})},update:{reason:effective}});
    const status=effective==='complaint'?'COMPLAINED':effective==='hard_bounce'?'BOUNCED':'UNSUBSCRIBED';const contacts=await tx.contact.findMany({where:{workspaceId:w,normalizedEmail:email},select:{id:true,status:true}});await tx.contact.updateMany({where:{workspaceId:w,normalizedEmail:email},data:{status}});for(const c of contacts)if(c.status!==status)await tx.consentEvent.create({data:{workspaceId:w,contactId:c.id,status,source}});
    await tx.campaignRecipient.updateMany({where:{workspaceId:w,normalizedEmail:email,state:{in:['QUEUED','DEFERRED']}},data:{state:'CANCELLED',reason:'SUPPRESSED',processedAt:new Date()}});
  }
  // Public one-click unsubscribe (RFC 8058). A valid token is authorization by
  // itself and is never rejected because unrelated people share a proxy IP:
  // only malformed/unknown tokens consume the per-client abuse budget. Repeated
  // use of the same valid token is idempotent; once applied, a per-token flood
  // is acknowledged without further writes.
  async unsubscribe(token:unknown,clientKey='unknown'){
    const value=typeof token==='string'&&token.length<=200?token:'';
    const row=/^v1\.[0-9a-f-]{36}\.[A-Za-z0-9_-]{43}$/.test(value)?await this.db.unsubscribeToken.findUnique({where:{tokenHash:hash(value)}}):null;
    if(!row||row.revokedAt){await this.setup.limit('unsubscribe-invalid:'+clientKey.slice(0,100),60,60000);return {ok:true};}
    if(row.usedAt){try{await this.setup.limit('unsubscribe-token:'+row.id,10,60000);}catch(e){if((e as any)?.getStatus?.()===429)return {ok:true};throw e;}}
    await this.db.$transaction(async tx=>{
      await this.suppress(tx,row.workspaceId,row.normalizedEmail,'unsubscribed','public-unsubscribe');
      // Conditional claim: concurrent first uses record exactly one audit event.
      const first=await tx.unsubscribeToken.updateMany({where:{id:row.id,usedAt:null},data:{usedAt:new Date()}});
      await tx.campaignRecipient.updateMany({where:{id:row.recipientId,workspaceId:row.workspaceId,unsubscribedAt:null},data:{unsubscribedAt:new Date()}});
      if(first.count)await tx.auditEvent.create({data:{workspaceId:row.workspaceId,action:'sending.unsubscribe',metadata:{recipientId:row.recipientId,tokenId:row.id}}});
    });
    return {ok:true};
  }
  private async recover(){await this.db.$transaction(async tx=>{const expired=await tx.campaignRecipient.findMany({where:{state:'SENDING',leaseUntil:{lt:new Date()}},take:100});for(const r of expired){const state=r.submissionStartedAt?'UNKNOWN':'QUEUED';const changed=await tx.campaignRecipient.updateMany({where:{id:r.id,state:'SENDING',leaseToken:r.leaseToken,leaseUntil:{lt:new Date()}},data:{state,leaseToken:null,leaseUntil:null,nextAttemptAt:new Date(),processedAt:state==='UNKNOWN'?new Date():null,reason:state==='UNKNOWN'?'CRASH_AFTER_POSSIBLE_SUBMISSION':'RECOVERED_BEFORE_SUBMISSION'}});if(changed.count){await tx.deliveryAttempt.updateMany({where:{recipientId:r.id,number:r.attemptCount,state:{in:['PREPARED','SUBMITTING']}},data:{state:state==='UNKNOWN'?'UNKNOWN':'ABANDONED_BEFORE_SUBMISSION',finishedAt:new Date(),errorCode:'WORKER_LEASE_EXPIRED'}});/* Final-review L2: requeued only because submissionStartedAt is NULL (the gate commits it before any provider request), so an envelope without a provider message ID was never used; remove it, as release() does. */if(state==='QUEUED')await tx.campaignApiSubmission.deleteMany({where:{recipientId:r.id,workspaceId:r.workspaceId,providerMessageId:null}});if(state==='UNKNOWN')await tx.sendingHealthEvent.create({data:{workspaceId:r.workspaceId,jobId:r.jobId,code:'UNCERTAIN_SUBMISSION',severity:'warning',message:'A worker stopped after possible SMTP submission. This recipient will not be resent automatically.'}});}}});}
  private async finalize(){const jobs=await this.db.campaignSendJob.findMany({where:{state:{in:['QUEUED','RUNNING']}},take:50});for(const job of jobs){const remaining=await this.db.campaignRecipient.count({where:{jobId:job.id,state:{notIn:terminal}}});const processed=await this.db.campaignRecipient.count({where:{jobId:job.id,state:{in:terminal}}});await this.db.campaignSendJob.updateMany({where:{id:job.id,state:{in:['QUEUED','RUNNING']}},data:{processed,...(!remaining?{state:'COMPLETED',completedAt:new Date()}: {})}});if(!remaining&&!job.automationExecutionId&&!job.experimentVariantId)await this.db.campaign.updateMany({where:{id:job.campaignId,status:{in:['SENDING','READY_TO_SEND','SCHEDULED']}},data:{status:job.mode==='CAPTURE'?'APPROVED':'COMPLETED'}});}}
  private async safeguards(){const jobs=await this.db.campaignSendJob.findMany({where:{state:{in:['QUEUED','RUNNING']}},take:50,include:{sender:{include:{sendingDomain:true}}}});for(const job of jobs){const healthScope=job.automationExecutionId?{workspaceId:job.workspaceId,queuedAt:{gte:new Date(Date.now()-86400000)},job:{automationExecutionId:{not:null}}}:{jobId:job.id};const group=await this.db.campaignRecipient.groupBy({by:['state'],where:healthScope,_count:true});const counts=Object.fromEntries(group.map(g=>[g.state,g._count]));const settings=await this.setup.settings(job.workspaceId);
    // M6: after a platform reactivation only outcomes from the new window count; L7: thresholds are capped by the platform ceilings.
    const since=healthSince(settings),limits=effectiveThresholds(settings);
    const attempts=await this.db.campaignRecipient.count({where:{...healthScope,attemptCount:{gt:0},...(since?{OR:[{processedAt:null},{processedAt:{gte:since}}]}:{})}});const complaints=await this.db.campaignRecipient.count({where:{...healthScope,complainedAt:since?{gte:since}:{not:null}}});/* Final-review M6: a bounce counts in the window only if its message was also processed in it, so late bounces from sends before the reactivation cannot inflate the ratio. */const bounced=since?await this.db.campaignRecipient.count({where:{...healthScope,bouncedAt:{gte:since},processedAt:{gte:since}}}):(counts.BOUNCED||0);
    if(complaints>=limits.complaintLimit||attempts>=limits.bounceMinimum&&bounced*100/Math.max(1,attempts)>=limits.bouncePercent){/* Final-review L5: the suspension and its audit commit together. */await this.db.$transaction(tx=>platformSuspend(tx,job.workspaceId,'UNHEALTHY_LIST',{jobId:job.id,complaints,bounced,attempts,windowStartedAt:since?since.toISOString():null}));await this.setup.pause(job.workspaceId,'UNHEALTHY_LIST');}}}
  // Final-review M1: safeguards() runs inside tick() before prepare and claim, so it does no DNS work.
  // Domain re-verification for running jobs happens in the background refresh (refreshDispatchEvidence).
  async tick(){if(this.ticking||this.stopping)return;this.ticking=true;try{if(Date.now()-this.maintenanceAt>2000){this.maintenanceAt=Date.now();await this.recover();await this.finalize();await this.safeguards();this.startEvidenceRefresh();}await this.prepare();const slots=Math.max(0,Math.min(16,numberSetting('SENDING_WORKERS',4,1,16))-this.active.size);for(let i=0;i<slots;i++){const key=randomUUID();const work=(async()=>{for(let n=0;n<100&&!this.stopping;n++){const r=await this.claim();if(!r)break;await this.process(r);}})().catch(()=>this.reportWorkerFailure()).finally(()=>this.active.delete(key));this.active.set(key,work);}}finally{this.ticking=false;}}

  private async previewReadiness(w:string,c:any,actor:string){
    const errors:string[]=[];
    if(!['APPROVED','SCHEDULED'].includes(c.status))errors.push('APPROVAL_REQUIRED');
    const revision=await this.db.campaignRevision.findUnique({where:{campaignId_version:{campaignId:c.id,version:c.version}}});
    const approval=revision?await this.db.campaignApproval.findFirst({where:{workspaceId:w,revisionId:revision.id,status:'APPROVED'},orderBy:{reviewedAt:'desc'}}):null;
    const sender=c.senderAddressId?await this.db.senderAddress.findFirst({where:{workspaceId:w,id:c.senderAddressId},include:{sendingDomain:true,relay:true}}):null;
    const snap=revision?.snapshot as any;
    if(!snap||!Object.hasOwn(snap,'audienceFilter')||!snap.segmentId)errors.push('SAVE_NEW_REVISION_WITH_AUDIENCE');
    if(!sender?.relay)errors.push('SENDER_CONNECTION_REQUIRED');
    if(sender&&snap?.senderVersion!==sender.version)errors.push('SENDER_CHANGED_SAVE_AND_REAPPROVE');
    if(!sender?.postalAddress.trim()||!c.senderName.trim())errors.push('SENDER_IDENTIFICATION_REQUIRED');
    if(snap){try{if(!renderEmail(snap.document).unsubscribe)errors.push('UNSUBSCRIBE_CONTENT_REQUIRED');}catch{errors.push('CAMPAIGN_CONTENT_INVALID');}}
    if(c.replyTo){try{mailbox(c.replyTo);}catch{errors.push('REPLY_TO_INVALID');}}
    if(sender?.relay&&revision&&approval){const candidate={workspaceId:w,campaign:c,revision,approval,sender,relay:sender.relay,relayId:sender.relay.id,relayVersion:sender.relay.version,actorUserId:actor,mode:sender.relay.mode,snapshot:{...snap,sender:{email:sender.email,version:sender.version,replyTo:c.replyTo||sender.replyTo}}};errors.push(...(await this.problems(candidate)).errors);}
    else if(!approval)errors.push('APPROVAL_REQUIRED');
    return {errors:[...new Set(errors)],sender};
  }
  async delivery(w:string,id:string,q:Record<string,string>,role:string,actor:string){
    const c=await this.campaigns.get(w,id);
    const jobs=await this.db.campaignSendJob.findMany({where:{workspaceId:w,campaignId:id,dispatchScope:'CAMPAIGN'},orderBy:{createdAt:'desc'},take:10});
    const jobId=q.jobId||jobs[0]?.id,job=jobId?await this.db.campaignSendJob.findFirst({where:{id:jobId,workspaceId:w,campaignId:id,dispatchScope:'CAMPAIGN'},include:LIVE_INCLUDE}):null;
    const page=Math.max(1,Number(q.page)||1);if(!Number.isSafeInteger(page)||page>5000000)fail('Invalid page');
    const where:any={workspaceId:w,jobId:job?.id??'none',...(q.state?{state:clean(q.state,'status',40)}:{}),...(q.search?{email:{contains:clean(q.search,'search',200),mode:'insensitive'}}:{})};
    const scope={workspaceId:w,jobId:job?.id??'none'};
    const [items,total,groups,recent,accepted,delivered,bounced,complained,unsubscribed]=await Promise.all([
      this.db.campaignRecipient.findMany({where,take:20,skip:(page-1)*20,orderBy:[{queuedAt:'desc'},{id:'asc'}],include:{attempts:{orderBy:{number:'desc'},take:3}}}),
      this.db.campaignRecipient.count({where}),this.db.campaignRecipient.groupBy({where:scope,by:['state'],_count:true}),
      this.db.deliveryEvent.findMany({where:{workspaceId:w,campaignId:id},orderBy:{occurredAt:'desc'},take:30}),
      ...(['acceptedAt','deliveredAt','bouncedAt','complainedAt','unsubscribedAt'] as const).map(field=>this.db.campaignRecipient.count({where:{...scope,[field]:{not:null}}}))
    ]);
    const readiness=await this.previewReadiness(w,c,actor),sender=readiness.sender;
    const blockers=job&&activeJobs.includes(job.state)?(await this.problems(job)).errors:readiness.errors;
    const setting=await this.db.workspaceSendingSetting.findUnique({where:{workspaceId:w}});
    let publicOriginConfigured=true;try{publicBase('SMTP');}catch{publicOriginConfigured=false;}
    const hasActive=jobs.some(j=>activeJobs.includes(j.state)),revisionSent=!!(job&&job.revision.version===c.version&&job.mode===sender?.relay?.mode),eligible=operators.includes(role)&&['APPROVED','SCHEDULED'].includes(c.status)&&!hasActive&&!revisionSent;
    const latest=jobs[0]??null,count=(s:string)=>groups.find(g=>g.state===s)?._count??0,scheduledAt=(c as any).scheduledAt??null;
    const state=deliveryState({status:c.status,scheduledAt,job:latest,outcome:latest&&job&&latest.id===job.id?{total:job.total,accepted,captured:count('CAPTURED'),uncertain:count('UNKNOWN')}:undefined});
    return {deliveryState:state,schedule:{scheduledAt,overdue:state.state==='SCHEDULE_OVERDUE_NOT_ARMED'},jobs,job:job?{id:job.id,state:job.state,mode:job.mode,reason:job.reason,total:job.total,processed:groups.filter(g=>terminal.includes(g.state)).reduce((n,g)=>n+g._count,0),dueAt:job.dueAt,revisionId:job.revisionId,createdAt:job.createdAt}:null,items,total,page,
      counts:Object.fromEntries(groups.map(g=>[g.state,g._count])),facts:{accepted,delivered,bounced,complained,unsubscribed},recentEvents:recent,
      readinessDetails:dispatchIssues(blockers),configuration:{campaignSendingEnabled:process.env.ENABLE_CAMPAIGN_SENDING==='true',credentialEncryptionConfigured:encryptionConfigured(),unsubscribeSigningConfigured:Buffer.from(process.env.UNSUBSCRIBE_SIGNING_KEY||'','base64').length===32,publicOriginConfigured,workspaceSmtpEnabled:setting?.smtpEnabled??false},
      observability:sender?.relay?.mode==='RESEND'?'Resend API acceptance is not delivery. Only verified signed Resend events confirm delivery, bounces and complaints.':sender?.relay?.mode==='GMAIL'?'Gmail API acceptance is not recipient delivery. Send-only access does not expose bounce or complaint tracking.':sender?.relay?.webhookProvider==='sendgrid'?'SendGrid event bridge selected. SMTP acceptance is not delivery; only verified signed events can confirm delivery.':'SMTP acceptance is not delivery. Configure a signed event bridge for delivery/bounce/complaint visibility.',
      actions:{start:eligible&&!readiness.errors.length,startEligible:eligible,revisionAlreadyDispatched:revisionSent,pause:operators.includes(role)&&!!job&&['PREPARING','QUEUED','RUNNING'].includes(job.state),resume:operators.includes(role)&&job?.state==='PAUSED'&&!blockers.length,cancel:operators.includes(role)&&!!job&&activeJobs.includes(job.state)},blockers,externalEnabled:sender?.relay?.mode==='RESEND'?sendingConfigured()&&resendCampaignEnabled():sender?.relay?.mode==='GMAIL'?this.google.configuration().sendingEnabled:sendingConfigured(),connectionMode:sender?.relay?.mode??null};
  }
}
