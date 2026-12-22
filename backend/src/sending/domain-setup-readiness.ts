import { domainReadiness } from './domain-authentication';
import { publicDnsRecords } from './domain-onboarding-guidance';
import { absoluteRecordName, suggestSpfMerge } from './domain-dns';
import { hash } from './security';
import { getDomain } from 'tldts';

// Phase 7B display model. These flags are presentation only: the sending engine
// (sending.service.ts problems()) remains the single authority for dispatch and
// is not consulted or changed here. Every input must already be scoped to the
// requesting workspace; the function re-checks tenant ownership of each input and
// ignores anything that belongs to another workspace or domain (fail closed).
export const DNS_FRESHNESS_MS=3600000;      // same window as problems() DNS_RECHECK_REQUIRED
export const CONNECTION_FRESHNESS_MS=86400000; // same window as the relay test requirement

export type BlockerGroup='domain'|'sender'|'platform';
export type Blocker={code:string,group:BlockerGroup,message:string};
export type CheckGroup='ok'|'waiting'|'needs_fixing'|'couldnt_check';
export type RecordCheck={group:CheckGroup,code:string};
export type SetupStage='SUSPENDED'|'NEEDS_SUPPORT'|'READY_TO_SEND'|'AUTHENTICATED_SENDING_PAUSED'|'AUTHENTICATED_NEEDS_SENDER'|'NEEDS_FRESH_CHECK'|'WAITING_FOR_DNS'|'NEEDS_ACTION';

export interface ReadinessInput {
  workspaceId:string;
  domain:any;
  binding:any|null;          // ManagedSendingDomain row, or null for SMTP / plain domains
  relays:any[];              // candidate connections (same workspace)
  senders:any[];             // sender addresses (same workspace)
  settings:any;              // SendingSetupService.settings(workspaceId)
  managedMethodEnabled:boolean;
  checks?:Record<string,RecordCheck>;
  now?:number;
}

const recent=(date:any,age:number,now:number)=>{if(!date)return false;const t=new Date(date).getTime();return Number.isFinite(t)&&now-t>=0&&now-t<age};

export function spfHostsCurrent(d:any,records:any[],now:number){
  const e=d?.dnsEvidence;const rows=Array.isArray(e?.spfHosts)?e.spfHosts:[];
  if(!recent(e?.spfCheckedAt,DNS_FRESHNESS_MS,now))return [];
  // Evidence only counts for the exact provider record it was evaluated against.
  return rows.filter((h:any)=>h&&typeof h.host==='string'&&records.some(r=>r.type==='TXT'&&r.value===h.required));
}

export function recordChecks(d:any,binding:any|null,records:any[],now=Date.now()):Record<string,RecordCheck>{
  const checks:Record<string,RecordCheck>={};
  const inconclusiveOwnership=!!(d?.dnsEvidence as any)?.error;
  checks.ownership=d.status==='VERIFIED'&&(d.dnsEvidence as any)?.owned===true?{group:'ok',code:'OWNERSHIP_FOUND'}:inconclusiveOwnership?{group:'couldnt_check',code:'DNS_LOOKUP_INCONCLUSIVE'}:!d.lastCheckedAt?{group:'waiting',code:'NOT_CHECKED_YET'}:{group:'waiting',code:'OWNERSHIP_NOT_VISIBLE'};
  const spf=spfHostsCurrent(d,records,now);
  records.forEach((r,i)=>{
    if(!r.key?.startsWith('provider-'))return;
    const host=spf.find((h:any)=>h.required===r.value);
    if(host&&['SPF_MULTIPLE','SPF_MERGE_REQUIRED'].includes(host.classification)){checks[r.key]={group:'needs_fixing',code:host.classification};return}
    checks[r.key]=r.status==='verified'?{group:'ok',code:'PROVIDER_VERIFIED'}:r.status==='failed'?{group:'needs_fixing',code:'PROVIDER_FAILED'}:{group:'waiting',code:r.status==='temporary_failure'?'PROVIDER_TEMPORARY_FAILURE':'PROVIDER_PENDING'};
  });
  const dm=d.dmarcStatus;
  checks.dmarc=dm==='POLICY_PUBLISHED'?{group:'ok',code:'DMARC_FOUND'}:dm==='INVALID'?{group:'needs_fixing',code:'DMARC_INVALID'}:dm==='INCONCLUSIVE'?{group:'couldnt_check',code:'DNS_LOOKUP_INCONCLUSIVE'}:!d.lastCheckedAt||!dm||dm==='PENDING'?{group:'waiting',code:'NOT_CHECKED_YET'}:{group:'waiting',code:'DMARC_NOT_FOUND'};
  if(!binding){
    // SMTP / plain domains: the From-domain probes are the only DNS evidence.
    const spfCheck=d.spfStatus==='PUBLISHED_NOT_EVALUATED'?{group:'ok',code:'SPF_FOUND'}:d.spfStatus==='INVALID'?{group:'needs_fixing',code:'SPF_INVALID'}:d.spfStatus==='INCONCLUSIVE'?{group:'couldnt_check',code:'DNS_LOOKUP_INCONCLUSIVE'}:{group:'waiting',code:d.lastCheckedAt&&d.spfStatus?'SPF_NOT_FOUND':'NOT_CHECKED_YET'};
    const dkimCheck=d.dkimStatus==='KEY_PUBLISHED'?{group:'ok',code:'DKIM_FOUND'}:d.dkimStatus==='INVALID'?{group:'needs_fixing',code:'DKIM_INVALID'}:d.dkimStatus==='INCONCLUSIVE'?{group:'couldnt_check',code:'DNS_LOOKUP_INCONCLUSIVE'}:{group:'waiting',code:d.lastCheckedAt&&d.dkimStatus&&d.dkimStatus!=='PENDING'?'DKIM_NOT_FOUND':'NOT_CHECKED_YET'};
    checks.spf=spfCheck as RecordCheck;checks.dkim=dkimCheck as RecordCheck;
  }
  return checks;
}

const msg={
  DOMAIN_SUSPENDED:'This domain is suspended. A workspace administrator must review and re-enable it.',
  PLATFORM_APPROVAL_REQUIRED:'This workspace is not approved to send through EmailGenZ yet. Approval is automatic once a domain completes setup in Domain Sending and the workspace Owner’s email address is verified. If EmailGenZ withdrew approval, contact support.',
  NEEDS_SUPPORT:'Setup needs help from support before it can continue.',
  OWNERSHIP_NOT_VERIFIED:'Domain ownership has not been confirmed yet. Add the ownership record and check again.',
  OWNERSHIP_CHALLENGE_CHANGED:'The ownership record changed. Add the current ownership record and check again.',
  OWNERSHIP_RECORD_MISMATCH:'The ownership TXT record has the wrong value. Replace it with the value shown here, then check again.',
  CHECK_STALE:'These results are more than an hour old. Run a fresh check to confirm the domain is still set up.',
  DNS_LOOKUP_INCONCLUSIVE:'We could not reach DNS during the last check. This is not a problem with your records. Check again shortly.',
  PROVIDER_RECORDS_PENDING:'The email provider has not confirmed your SPF and DKIM records yet.',
  DMARC_MISSING:'No DMARC policy was found for this domain.',
  DMARC_INVALID:'Your DMARC policy is invalid. Ask your domain administrator to correct it. Do not add a second policy.',
  CONNECTION_NOT_VERIFIED:'The sending connection for this domain has not passed a current provider check.',
  MAILBOX_NOT_CONFIRMED:'Confirm a sender mailbox and add your business postal address. This only checks the mailbox, not domain authentication.',
  METHOD_NOT_ENABLED:'Your administrator has not activated this sending method.',
  WORKSPACE_NOT_AUTHORIZED:'Your workspace administrator must authorize external sending.',
  SENDING_PAUSED_PLATFORM:'Sending is paused by the platform. Your domain setup is kept and nothing is sent.',
  SENDING_PAUSED_WORKSPACE:'Sending is paused for this workspace by an administrator.',
} as const;
const b=(code:keyof typeof msg,group:BlockerGroup):Blocker=>({code,group,message:msg[code]});

export function setupReadiness(input:ReadinessInput){
  const now=input.now??Date.now(),w=input.workspaceId,d=input.domain;
  if(!d||d.workspaceId!==w)throw new Error('READINESS_TENANT_MISMATCH');
  const binding=input.binding&&input.binding.workspaceId===w&&input.binding.domain===d.domain&&(!input.binding.sendingDomainId||input.binding.sendingDomainId===d.id)?input.binding:null;
  const managed=!!input.binding;
  const blockers:Blocker[]=[];
  const disabled=!!d.disabledAt||d.status==='SUSPENDED';
  const support=binding?.phase==='SUPPORT_REQUIRED'||(managed&&!binding);
  if(disabled)blockers.push(b('DOMAIN_SUSPENDED','domain'));
  if(support)blockers.push(b('NEEDS_SUPPORT','domain'));
  const owned=d.status==='VERIFIED'&&!!d.dnsVerifiedAt&&(d.dnsEvidence as any)?.owned===true;
  const challengeCurrent=!!d.challengeHash&&!!d.ownershipToken&&hash(d.ownershipToken)===d.challengeHash;
  // Phase 7C (K-D3): a published challenge with the wrong value is a definite, fixable failure.
  if(!owned&&d.status==='FAILED')blockers.push(b('OWNERSHIP_RECORD_MISMATCH','domain'));
  else if(!owned)blockers.push(b('OWNERSHIP_NOT_VERIFIED','domain'));
  else if(!challengeCurrent)blockers.push(b('OWNERSHIP_CHALLENGE_CHANGED','domain'));
  const fresh=recent(d.lastCheckedAt,DNS_FRESHNESS_MS,now);
  if(d.lastCheckedAt&&!fresh)blockers.push(b('CHECK_STALE','domain'));
  // Only connections owned by this workspace and authorized for exactly this domain.
  const eligible=input.relays.filter(r=>r&&r.workspaceId===w&&Array.isArray(r.allowedDomains)&&r.allowedDomains.includes(d.domain)&&(managed?r.mode==='RESEND'&&binding?.relayId===r.id&&r.providerReference===binding?.providerDomainId:['SMTP','RESEND'].includes(r.mode)));
  const assessed=eligible.map(r=>({relay:r,readiness:domainReadiness(d,r,now)}));
  const connection=assessed.find(a=>a.readiness.status==='AUTHENTICATION_CONFIGURED'&&recent(a.relay.lastSuccessAt,CONNECTION_FRESHNESS_MS,now))||null;
  const relay=connection?.relay||eligible[0]||null;
  if(managed){
    const required=(Array.isArray(binding?.records)?binding.records:[]).filter((r:any)=>['SPF','DKIM'].includes(r.purpose)||['SPF','DKIM'].includes(r.record));
    if(binding?.phase!=='ACTIVE'||!required.length||required.some((r:any)=>r.status!=='verified'))blockers.push(b('PROVIDER_RECORDS_PENDING','domain'));
  }
  const inconclusive=[d.dmarcStatus,d.spfStatus,d.dkimStatus].includes('INCONCLUSIVE')||!!(d.dnsEvidence as any)?.error;
  if(inconclusive)blockers.push(b('DNS_LOOKUP_INCONCLUSIVE','domain'));
  else if(d.dmarcStatus==='INVALID')blockers.push(b('DMARC_INVALID','domain'));
  else if(d.dmarcStatus!=='POLICY_PUBLISHED')blockers.push(b('DMARC_MISSING','domain'));
  if(!connection)blockers.push(b('CONNECTION_NOT_VERIFIED','domain'));
  const domainAuthenticated=!blockers.length&&fresh&&owned&&challengeCurrent&&!!connection;

  // Mailbox status is reported against this domain's connection; it never feeds domainAuthenticated.
  const sender=relay?input.senders.find(s=>s&&s.workspaceId===w&&s.sendingDomainId===d.id&&s.relayId===relay.id&&!s.disabledAt&&s.verificationStatus==='MAILBOX_CONFIRMED'&&!!s.verifiedAt&&s.confirmedRelayVersion===relay.version&&!!s.postalAddress&&typeof s.email==='string'&&s.email.endsWith('@'+d.domain)):null;
  if(!sender)blockers.push(b('MAILBOX_NOT_CONFIRMED','sender'));
  const s=input.settings||{};
  const settingsOwned=!s.workspaceId||s.workspaceId===w;
  if(managed&&!input.managedMethodEnabled)blockers.push(b('METHOD_NOT_ENABLED','platform'));
  if(!settingsOwned||!s.configured||!s.smtpEnabled)blockers.push(b('WORKSPACE_NOT_AUTHORIZED','platform'));
  if(!settingsOwned||s.platformSuspended)blockers.push(b('SENDING_PAUSED_PLATFORM','platform'));
  if(!settingsOwned||s.suspended)blockers.push(b('SENDING_PAUSED_WORKSPACE','platform'));
  // Phase 7C (M4): every Resend connection needs platform approval, EmailGenZ-managed (the default)
  // or a customer's own Resend key, matching what dispatch enforces. SMTP needs no platform approval.
  if((managed||relay?.mode==='RESEND')&&(!settingsOwned||!s.platformApproved))blockers.push(b('PLATFORM_APPROVAL_REQUIRED','platform'));
  const readyToSend=domainAuthenticated&&!blockers.length;

  const domainBlockers=blockers.filter(x=>x.group==='domain');
  const stage:SetupStage=disabled?'SUSPENDED':support?'NEEDS_SUPPORT':readyToSend?'READY_TO_SEND'
    :domainAuthenticated?(sender?'AUTHENTICATED_SENDING_PAUSED':'AUTHENTICATED_NEEDS_SENDER')
    :domainBlockers.every(x=>['CHECK_STALE','CONNECTION_NOT_VERIFIED'].includes(x.code))&&domainBlockers.some(x=>x.code==='CHECK_STALE')?'NEEDS_FRESH_CHECK'
    :d.lastCheckedAt&&!domainBlockers.some(x=>['DMARC_INVALID','OWNERSHIP_CHALLENGE_CHANGED','OWNERSHIP_RECORD_MISMATCH'].includes(x.code))&&!Object.values(input.checks||{}).some(c=>c.group==='needs_fixing')?'WAITING_FOR_DNS':'NEEDS_ACTION';
  return {domainAuthenticated,readyToSend,blockers,stage,relayId:relay?.id||null,lastCheckedAt:d.lastCheckedAt?new Date(d.lastCheckedAt).toISOString():null,checkFresh:fresh};
}

// The records shown in guided setup, each with a stable key and the absolute host.
// relativeHost is the form most DNS providers expect (they append the zone themselves).
export function relativeHost(host:string,domain:string){const root=getDomain(domain,{allowPrivateDomains:true})||domain;return host===root?'@':host.endsWith('.'+root)?host.slice(0,-root.length-1):host}
export function setupRecords(d:any,binding:any|null){
  const records:any[]=[{key:'ownership',type:'TXT',name:'_campaignos.'+d.domain,host:'_campaignos.'+d.domain,value:d.ownershipToken||'',priority:null,status:d.status==='VERIFIED'?'verified':'pending',purpose:'Domain ownership'}];
  publicDnsRecords(binding?.records||[]).forEach((r,i)=>records.push({key:'provider-'+i,...r,host:absoluteRecordName(r.name,d.domain)}));
  if(!d.dmarcStatus||d.dmarcStatus==='MISSING')records.push({key:'dmarc',type:'TXT',name:'_dmarc.'+d.domain,host:'_dmarc.'+d.domain,value:'v=DMARC1; p=none',priority:null,status:'pending',purpose:'DMARC policy — add only if no policy exists; ask your DNS administrator before changing one'});
  return records.map(r=>({...r,relativeHost:relativeHost(r.host,d.domain)}));
}
// Current SPF evidence for display, with a merge suggestion where one is safe.
export function spfGuidance(d:any,records:any[],now=Date.now()){
  return spfHostsCurrent(d,records,now).map((h:any)=>({host:h.host,classification:h.classification,existing:Array.isArray(h.existing)?h.existing.slice(0,5):[],required:h.required,suggestion:h.classification==='SPF_MERGE_REQUIRED'&&h.existing?.length===1?suggestSpfMerge(h.existing[0],h.required):h.classification==='SPF_MULTIPLE'?{ok:false,reason:'NOT_SINGLE_RECORD'}:null}));
}
