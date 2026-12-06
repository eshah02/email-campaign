import { decryptCredentials, encryptCredentials } from './security';
import { providerUuid } from './managed-provider';

// Phase 7C (K-S4): one dedicated, validated source for the shared managed-Resend webhook
// secret. Verification no longer depends on whichever binding row happens to be oldest.
//
// Order of sources:
//   1. Environment: RESEND_MANAGED_WEBHOOK_ID plus RESEND_MANAGED_WEBHOOK_SECRETS
//      (comma-separated, newest first; older entries are accepted during rotation).
//   2. The PlatformWebhookSecret row 'resend-managed', written whenever the shared webhook
//      is created, reused or recovered (encrypted with the credential key ring).
//   3. Transitional fallback for databases created before Phase 7C: the binding rows, but
//      only when every binding agrees on the same webhook id and secret. Any disagreement
//      fails closed (503). Row order never matters.
export const MANAGED_WEBHOOK_RECORD='resend-managed';
const RECORD_SCOPE='platform',RECORD_KEY='platform-webhook:'+MANAGED_WEBHOOK_RECORD,MAX_SECRETS=3;
export class WebhookSecretError extends Error{constructor(readonly code:'NOT_CONFIGURED'|'CONFIGURATION_INVALID'|'AMBIGUOUS'|'UNAVAILABLE'){super(code)}}
export const validWebhookSecret=(s:unknown):s is string=>typeof s==='string'&&/^whsec_[A-Za-z0-9+/=]+$/.test(s)&&Buffer.from(s.slice(6),'base64').length>=24;
export type SharedWebhook={webhookId:string;secrets:string[];source:'environment'|'platform'|'consensus'};

// L3: a replaced webhook secret keeps verifying only for a grace period after it was retired
// (WEBHOOK_SECRET_GRACE_HOURS, default 72, 1-720), long enough for the provider's own rotation
// overlap and in-flight retries. Stored entries are {secret, retiredAt}; the first entry is the
// current secret. A legacy entry stored as a bare string has no retirement time and is treated as
// expired, except in first position (the current secret). Secrets set through the environment are
// rotated by the operator, who removes the old value after the overlap.
export type SecretEntry=string|{secret:string;retiredAt?:string};
export const secretGraceMs=(env:NodeJS.ProcessEnv=process.env)=>{const n=Number(env.WEBHOOK_SECRET_GRACE_HOURS);return (Number.isInteger(n)&&n>=1&&n<=720?n:72)*3600000;};
const entrySecret=(e:SecretEntry)=>typeof e==='string'?e:e?.secret;
/** Current secret first, then retired secrets still inside the grace period. */
export function activeSecrets(entries:SecretEntry[],now=Date.now(),env:NodeJS.ProcessEnv=process.env):string[]{
  if(!Array.isArray(entries)||!entries.length)return [];const grace=secretGraceMs(env),out:string[]=[];
  entries.forEach((e,i)=>{const s=entrySecret(e);if(typeof s!=='string'||!s)return;if(i===0){out.push(s);return;}
    const at=typeof e==='object'&&e?Date.parse(String(e.retiredAt)):NaN;if(Number.isFinite(at)&&at<=now&&now-at<=grace)out.push(s);});
  return out;
}
/** Retired entries (after the current one) still inside the grace period, with their retirement times. */
export function retainedEntries(entries:SecretEntry[],now=Date.now(),env:NodeJS.ProcessEnv=process.env):{secret:string;retiredAt:string}[]{
  const grace=secretGraceMs(env);return (Array.isArray(entries)?entries:[]).filter((e):e is {secret:string;retiredAt:string}=>typeof e==='object'&&!!e&&typeof e.secret==='string'&&Number.isFinite(Date.parse(String(e.retiredAt)))&&now-Date.parse(String(e.retiredAt))<=grace);
}

export function environmentWebhook(env:NodeJS.ProcessEnv=process.env):SharedWebhook|null{
  const raw=env.RESEND_MANAGED_WEBHOOK_SECRETS,id=env.RESEND_MANAGED_WEBHOOK_ID;
  if(!raw&&!id)return null;
  const secrets=(raw||'').split(',').map(s=>s.trim()).filter(Boolean);
  if(!providerUuid(id)||!secrets.length||secrets.length>MAX_SECRETS||!secrets.every(validWebhookSecret))throw new WebhookSecretError('CONFIGURATION_INVALID');
  return {webhookId:id!,secrets,source:'environment'};
}

async function platformRecord(db:any):Promise<SharedWebhook|null>{
  const row=await db.platformWebhookSecret.findUnique({where:{id:MANAGED_WEBHOOK_RECORD}});if(!row)return null;
  let stored:unknown;try{stored=JSON.parse(decryptCredentials(RECORD_SCOPE,RECORD_KEY,row.encryptedSecrets).secrets||'[]')}catch{throw new WebhookSecretError('UNAVAILABLE')}
  if(!providerUuid(row.webhookId)||!Array.isArray(stored)||!stored.length||!stored.every(e=>validWebhookSecret(entrySecret(e as SecretEntry))))throw new WebhookSecretError('CONFIGURATION_INVALID');
  return {webhookId:row.webhookId,secrets:activeSecrets(stored as SecretEntry[]),source:'platform',entries:stored as SecretEntry[]} as SharedWebhook&{entries:SecretEntry[]};
}

async function bindingConsensus(db:any):Promise<SharedWebhook|null>{
  const rows=await db.managedSendingDomain.findMany({where:{providerWebhookId:{not:null}},select:{workspaceId:true,domain:true,providerWebhookId:true,encryptedSetup:true},take:1000});
  if(!rows.length)return null;
  let webhookId:string|undefined,secret:string|undefined;
  for(const b of rows){let s:Record<string,string>;try{s=decryptCredentials(b.workspaceId,'managed-domain:'+b.domain,b.encryptedSetup||'')}catch{throw new WebhookSecretError('UNAVAILABLE')}
    if(!providerUuid(b.providerWebhookId)||s.webhookId!==b.providerWebhookId||!validWebhookSecret(s.webhookSecret))throw new WebhookSecretError('AMBIGUOUS');
    if(webhookId===undefined){webhookId=b.providerWebhookId;secret=s.webhookSecret;}
    else if(webhookId!==b.providerWebhookId||secret!==s.webhookSecret)throw new WebhookSecretError('AMBIGUOUS');}
  return {webhookId:webhookId!,secrets:[secret!],source:'consensus'};
}

/** The shared webhook, or throws WebhookSecretError. Never returns an unvalidated secret. */
export async function sharedWebhook(db:any,env:NodeJS.ProcessEnv=process.env):Promise<SharedWebhook>{
  const fromEnv=environmentWebhook(env);if(fromEnv)return fromEnv;
  const record=await platformRecord(db);
  // The stored entries (with retirement times) stay internal to this module.
  const found=record?{webhookId:record.webhookId,secrets:record.secrets,source:record.source}:await bindingConsensus(db);
  if(!found)throw new WebhookSecretError('NOT_CONFIGURED');return found;
}

/** Records (or rotates) the shared webhook in its dedicated platform row. A new secret for the
 *  same webhook is prepended so the previous one keeps verifying during rotation; a different
 *  webhook id replaces the list. */
export async function recordSharedWebhook(db:any,webhookId:string,secret:string){
  if(!providerUuid(webhookId)||!validWebhookSecret(secret))throw new WebhookSecretError('CONFIGURATION_INVALID');
  let current:(SharedWebhook&{entries?:SecretEntry[]})|null=null;try{current=await platformRecord(db)}catch{current=null}
  // L3: the replaced current secret is retired now; earlier retired secrets keep their own times.
  const now=new Date().toISOString(),entries=current?.entries||[],currentSecret=entries.length?entrySecret(entries[0]):undefined;
  const secrets:SecretEntry[]=current&&current.webhookId===webhookId
    ?(currentSecret===secret?entries:[{secret},...(currentSecret?[{secret:currentSecret,retiredAt:now}]:[]),...retainedEntries(entries.slice(1)).filter(e=>e.secret!==secret)].slice(0,MAX_SECRETS))
    :[{secret}];
  const encryptedSecrets=encryptCredentials(RECORD_SCOPE,RECORD_KEY,{secrets:JSON.stringify(secrets)});
  await db.platformWebhookSecret.upsert({where:{id:MANAGED_WEBHOOK_RECORD},create:{id:MANAGED_WEBHOOK_RECORD,webhookId,encryptedSecrets},update:{webhookId,encryptedSecrets}});
}

/** L3 (per relay): the retained-secret list after replacing `current` with `next`. Keeps retired
 *  secrets still inside the grace period (never `next` or `current` twice), adds `current` as
 *  retired now, and returns null when MAX_RELAY_RETAINED still-valid secrets are already kept, so the
 *  caller refuses the rotation instead of dropping a secret that may still be in use. The result
 *  never exceeds MAX_RELAY_RETAINED entries, the most the event receiver accepts. */
export const MAX_RELAY_RETAINED=10;
export function rotateRelaySecrets(previous:unknown,current:string,next:string,now=Date.now(),env:NodeJS.ProcessEnv=process.env):{secret:string;retiredAt:string}[]|null{
  const retained=retainedEntries(Array.isArray(previous)?previous as SecretEntry[]:[],now,env).filter(e=>e.secret!==next&&e.secret!==current);
  if(retained.length>=MAX_RELAY_RETAINED)return null;
  return [...retained,{secret:current,retiredAt:new Date(now).toISOString()}];
}
