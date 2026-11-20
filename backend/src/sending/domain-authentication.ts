import { publicDnsRecords } from './domain-onboarding-guidance';

export type EvidenceState='CONFIGURED'|'NEEDS_ATTENTION'|'NOT_EVALUATED';
export interface ProviderAuthenticationEvidence {
  provider:string; workspaceId:string; domain:string; providerReference:string; relayId:string; relayVersion:number;
  verified:boolean; checkedAt:string; records:ReturnType<typeof publicDnsRecords>;
  spf:EvidenceState; dkim:EvidenceState; returnPath:EvidenceState; messageAlignment:'NOT_EVALUATED';
}
export interface DomainVerificationPolicy {
  method:string;
  requiresPublishedSpfDkim:boolean;
  requiresDomainPolicy:boolean;
  providerApiVerified:boolean;
}
// Adding a vendor requires its concrete server-side verifier and regression tests;
// an SMTP hostname or signed webhook does not register a vendor verifier.
export const domainVerificationPolicies:Record<string,DomainVerificationPolicy>={
  RESEND:{method:'DOMAIN_API',requiresPublishedSpfDkim:false,requiresDomainPolicy:true,providerApiVerified:true},
  SMTP:{method:'DNS_PUBLICATION_AND_OPERATOR_ATTESTATION',requiresPublishedSpfDkim:true,requiresDomainPolicy:true,providerApiVerified:false},
  GMAIL:{method:'OAUTH_ACCOUNT_AUTHORIZATION',requiresPublishedSpfDkim:false,requiresDomainPolicy:false,providerApiVerified:false},
  CAPTURE:{method:'LOCAL_ONLY',requiresPublishedSpfDkim:false,requiresDomainPolicy:false,providerApiVerified:false},
};
export const domainVerificationMethods={RESEND:'DOMAIN_API',SMTP:'DNS_PUBLICATION_AND_OPERATOR_ATTESTATION',GMAIL:'OAUTH_ACCOUNT_AUTHORIZATION',CAPTURE:'LOCAL_ONLY',SES:'UNSUPPORTED',SENDGRID:'UNSUPPORTED',MAILGUN:'UNSUPPORTED',BREVO:'UNSUPPORTED'} as const;

export function resendAuthentication(value:any,relay:any):ProviderAuthenticationEvidence {
  const records=publicDnsRecords(value?.records);
  const bound=value?.id===relay.providerReference&&relay.allowedDomains?.length===1&&value?.name===relay.allowedDomains[0];
  const required=records.filter(r=>['SPF','DKIM'].includes(r.purpose));
  const verified=bound&&value?.status==='verified'&&value?.capabilities?.sending==='enabled'&&required.every(r=>r.status==='verified');
  const state=(purpose:string):EvidenceState=>{const rows=records.filter(r=>r.purpose===purpose);return !rows.length?'NOT_EVALUATED':verified&&rows.every(r=>r.status==='verified')?'CONFIGURED':'NEEDS_ATTENTION'};
  return {provider:'RESEND',workspaceId:relay.workspaceId,domain:bound?value.name:relay.allowedDomains?.[0]||'',providerReference:relay.providerReference,relayId:relay.id,relayVersion:relay.version,verified,checkedAt:new Date().toISOString(),records:bound?records:[],spf:state('SPF'),dkim:state('DKIM'),returnPath:state('SPF'),messageAlignment:'NOT_EVALUATED'};
}

// Transport policies consume evidence without rewriting the raw DNS probe results.
// A connected Resend test from before this release already checked its domain API;
// it can remain valid until expiry, while detailed record evidence is not evaluated.
export function domainReadiness(d:any,relay:any,now=Date.now()) {
  const recent=(date:any,age:number)=>!!date&&Number.isFinite(new Date(date).getTime())&&now-new Date(date).getTime()>=0&&now-new Date(date).getTime()<age;
  const owned=d.status==='VERIFIED'&&!d.disabledAt&&!!d.dnsVerifiedAt&&d.dnsEvidence?.owned!==false;
  const tested=relay.enabled&&relay.status==='CONNECTED'&&relay.testedVersion===relay.version&&recent(relay.lastSuccessAt,86400000);
  const proof=d.dnsEvidence?.providerChecks?.[relay.id] as ProviderAuthenticationEvidence|undefined;
  const bound=!!proof&&proof.provider===relay.mode&&proof.workspaceId===d.workspaceId&&proof.workspaceId===relay.workspaceId&&proof.domain===d.domain&&proof.providerReference===relay.providerReference&&proof.relayId===relay.id&&proof.relayVersion===relay.version&&recent(proof.checkedAt,86400000);
  const errors:string[]=[];
  const policy=domainVerificationPolicies[relay.mode];
  const method=policy?.method||'UNSUPPORTED';
  const providerVerified=!!policy?.providerApiVerified&&tested&&relay.allowedDomains?.length===1&&relay.allowedDomains[0]===d.domain&&!!relay.providerReference&&(!proof||bound&&proof.verified);
  if(policy?.requiresDomainPolicy) {
    if(!owned)errors.push('DOMAIN_NOT_OWNED');
    if(!recent(d.lastCheckedAt,3600000))errors.push('DNS_RECHECK_REQUIRED');
    if(d.dmarcStatus!=='POLICY_PUBLISHED')errors.push('DNS_AUTHENTICATION_NEEDS_REVIEW');
    if(policy.requiresPublishedSpfDkim&&(d.spfStatus!=='PUBLISHED_NOT_EVALUATED'||d.dkimStatus!=='KEY_PUBLISHED'))errors.push('DNS_AUTHENTICATION_NEEDS_REVIEW');
    if(policy.providerApiVerified&&proof&&(!bound||!proof.verified))errors.push('PROVIDER_AUTHENTICATION_REQUIRED');
  }
  const configured=relay.mode==='RESEND'?providerVerified:relay.mode==='SMTP'&&tested&&relay.dkimAttested&&d.spfStatus==='PUBLISHED_NOT_EVALUATED'&&d.dkimStatus==='KEY_PUBLISHED';
  return {relayId:relay.id,provider:relay.mode,method,supported:method!=='UNSUPPORTED',ownership:owned?'VERIFIED':'NEEDS_ATTENTION',providerVerification:providerVerified?'VERIFIED':'NOT_EVALUATED',authentication:configured?'CONFIGURED':'NOT_EVALUATED',messageAlignment:'NOT_EVALUATED',spf:bound?proof!.spf:'NOT_EVALUATED',dkim:bound?proof!.dkim:'NOT_EVALUATED',returnPath:bound?proof!.returnPath:'NOT_EVALUATED',providerRecords:bound?proof!.records:[],status:method==='LOCAL_ONLY'?'LOCAL_ONLY':method==='UNSUPPORTED'?'UNSUPPORTED':errors.length||!configured?'NEEDS_ATTENTION':'AUTHENTICATION_CONFIGURED',errors:[...new Set(errors)],readyToSend:false,message:relay.mode==='RESEND'?'Resend checks its own sending records, including delegated return-path records. Missing SPF TXT at the From domain alone does not block this provider. Message authentication and alignment have not been measured.':relay.mode==='SMTP'?'SMTP testing proves a secure connection, not domain authentication. Published SPF/DKIM, provider authorization and signing attestation are required.':relay.mode==='GMAIL'?'Google account authorization and Gmail sending policy are checked separately. No custom-domain authentication result is inferred.':relay.mode==='CAPTURE'?'Local capture does not send email or prove SPF, DKIM or delivery.':'This provider verification integration is not implemented.',campaignReadiness:'Check the selected campaign Delivery step for mailbox, approval, consent, suspension and quota requirements.'};
}
