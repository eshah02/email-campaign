// Plain-language text for guided domain setup. The server supplies codes and
// flags; this file only maps them to words. Unknown codes get a safe generic line,
// and raw server text is never used to claim a status.

export type CheckGroup='ok'|'waiting'|'needs_fixing'|'couldnt_check';
export type RecordCheck={group:CheckGroup;code:string};

export const stageLabels:Record<string,{label:string;badge:string;hint:string}>={
  READY_TO_SEND:{label:'Ready to send',badge:'VERIFIED',hint:'Every required check has passed. Each campaign still needs its own approval.'},
  AUTHENTICATED_SENDING_PAUSED:{label:'Authenticated, sending paused',badge:'PAUSED',hint:'Your domain is set up, but sending is paused by your administrator or the platform.'},
  AUTHENTICATED_NEEDS_SENDER:{label:'Authenticated, needs a sender',badge:'PENDING',hint:'Add and confirm the mailbox you will send from.'},
  NEEDS_FRESH_CHECK:{label:'Needs a fresh check',badge:'NEEDS_ATTENTION',hint:'The last results are more than an hour old. Run a check to confirm the domain is still set up.'},
  WAITING_FOR_DNS:{label:'Waiting for DNS',badge:'PENDING',hint:'Your records are not visible yet. DNS changes can take from a few minutes to a few hours.'},
  NEEDS_ACTION:{label:'Needs your action',badge:'NEEDS_ATTENTION',hint:'Add or correct the DNS records shown in setup.'},
  SUSPENDED:{label:'Suspended',badge:'SUSPENDED',hint:'A workspace administrator must review and re-enable this domain.'},
  NEEDS_SUPPORT:{label:'Needs support',badge:'FAILED',hint:'Setup needs help from support before it can continue. Your DNS records are kept.'},
};
export const stage=(code?:string)=>stageLabels[code||'']||stageLabels.NEEDS_ACTION;

export const checkText:Record<string,string>={
  OWNERSHIP_FOUND:'Found. Domain ownership confirmed.',
  OWNERSHIP_NOT_VISIBLE:'Not visible yet. DNS changes can take from a few minutes to a few hours.',
  NOT_CHECKED_YET:'Not checked yet. Add the record, then check.',
  PROVIDER_VERIFIED:'Found and confirmed by the email provider.',
  PROVIDER_PENDING:'Not visible yet. DNS changes can take from a few minutes to a few hours.',
  PROVIDER_TEMPORARY_FAILURE:'The email provider could not confirm this yet. It will try again; this is usually temporary.',
  PROVIDER_FAILED:'Something is wrong with this record. Compare the host and value with what you entered and correct it.',
  SPF_MERGE_REQUIRED:'This host already has an SPF record. Edit that record; do not add a second one.',
  SPF_MULTIPLE:'This host has more than one SPF record, which makes all of them fail. Combine them into one record.',
  DMARC_FOUND:'Found. Your domain has a DMARC policy.',
  DMARC_NOT_FOUND:'No DMARC policy found yet. Add one only if your domain has none.',
  DMARC_INVALID:'Your DMARC policy is invalid. Ask your domain administrator to correct it. Do not add a second policy.',
  SPF_FOUND:'Found. An SPF record is published.',
  SPF_NOT_FOUND:'No SPF record found yet.',
  SPF_INVALID:'Your SPF record is invalid or there is more than one. Combine them into one record.',
  DKIM_FOUND:'Found. A DKIM key is published.',
  DKIM_NOT_FOUND:'No DKIM key found yet.',
  DKIM_INVALID:'The DKIM key is malformed. Copy the value again exactly.',
  DNS_LOOKUP_INCONCLUSIVE:'We could not reach DNS just now. This is not a problem with your records. We will try again.',
};
export const groupLabel:Record<CheckGroup,{badge:string;label:string}>={
  ok:{badge:'VERIFIED',label:'Found'},
  waiting:{badge:'PENDING',label:'Waiting for DNS'},
  needs_fixing:{badge:'FAILED',label:'Needs fixing'},
  couldnt_check:{badge:'UNKNOWN',label:"Couldn't check"},
};

export const providerErrors:Record<string,string>={
  PROVIDER_RATE_LIMITED:'The email service is busy. Wait a little before checking again. Your progress is saved.',
  PROVIDER_SETUP_BUSY:'Another setup check is configuring the email service. Wait a little, then check again.',
  SHARED_WEBHOOK_RECONCILIATION_REQUIRED:'Support must reconcile the shared delivery connection before setup can continue. No duplicate connection will be created.',
  PROVIDER_PERMISSION_REQUIRED:'Your administrator needs to review the email-service connection. You do not need an API key.',
  PROVIDER_CONFIGURATION_REQUIRED:'Your administrator needs to review provider account limits or existing domain settings. Do not delete existing DNS records or create another connection.',
  PROVIDER_UNAVAILABLE:'The email service could not be reached. Your saved progress is safe. Try checking again later.',
  PROVIDER_DOMAIN_REQUIRES_SUPPORT:'This domain already has provider configuration that needs an administrator to link safely. Contact support; do not delete its DNS records.',
  PROVISIONING_RECONCILIATION_REQUIRED:'Setup stopped before its result could be confirmed. Support must reconcile it before continuing safely.',
  PROVIDER_BINDING_MISMATCH:'Support needs to review the domain connection before setup can continue.',
  SETUP_CHECK_FAILED:'The check could not finish. Try again later or contact your administrator.',
  DOMAIN_CAPACITY_REACHED:"New domains can't be added right now because sending capacity is full. Please contact support.",
  DOMAIN_CAPACITY_UNVERIFIED:"We couldn't confirm sending capacity, so new domains are paused. Please try again later or contact support.",
  PROVIDER_RESPONSE_INVALID:'The email service returned an unexpected result. Contact support before trying further setup.',
};

// Explanations required by the Phase 7B brief, one sentence each.
export const purposeHelp:Record<string,{title:string;help:string}>={
  'Domain ownership':{title:'Ownership record',help:'Proves to EmailGenZ that you control this domain. It does not affect your website or existing email.'},
  SPF:{title:'SPF',help:'SPF tells receiving mail servers which services are allowed to send email for your domain.'},
  DKIM:{title:'DKIM',help:'DKIM adds a digital signature to your emails so receivers can confirm they really came from your domain and were not changed.'},
  DMARC:{title:'DMARC',help:'DMARC tells receiving mail servers what to do with email that fails SPF or DKIM checks, and helps protect your domain from spoofing.'},
  'Email authentication':{title:'Email provider record',help:'Required by the email provider so it can send and track email for your domain.'},
};
export const recordKind=(r:any)=>r.key==='dmarc'||String(r.purpose).startsWith('DMARC')?'DMARC':r.purpose==='Domain ownership'?'Domain ownership':['SPF','DKIM'].includes(r.purpose)?r.purpose:'Email authentication';

// Known failures from the API mapped to friendly text. Anything else: generic.
export function friendlyError(message:string){
  if(/check is already running|wait before trying this action again/i.test(message))return 'A check is already running. Results will appear shortly.';
  if(/^API route unavailable|^Service unavailable|^Request failed/.test(message))return 'We could not reach EmailGenZ just now. Your progress is saved. Try again in a moment.';
  return message.length<=300?message:'Something went wrong. Your progress is saved. Try again in a moment.';
}
export const isBusyMessage=(message:string)=>/check is already running|wait before trying this action again/i.test(message);

export const ago=(iso:string|null|undefined,now:number)=>{
  if(!iso)return 'Not checked yet';const s=Math.max(0,Math.round((now-new Date(iso).getTime())/1000));
  if(s<60)return 'Last checked just now';const m=Math.round(s/60);if(m<60)return `Last checked ${m} minute${m===1?'':'s'} ago`;
  const h=Math.round(m/60);if(h<48)return `Last checked ${h} hour${h===1?'':'s'} ago`;return 'Last checked '+new Date(iso).toLocaleDateString();
};
