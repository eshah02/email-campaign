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

export function environmentWebhook(env:NodeJS.ProcessEnv=process.env):SharedWebhook|null{
  const raw=env.RESEND_MANAGED_WEBHOOK_SECRETS,id=env.RESEND_MANAGED_WEBHOOK_ID;
  if(!raw&&!id)return null;
  const secrets=(raw||'').split(',').map(s=>s.trim()).filter(Boolean);
  if(!providerUuid(id)||!secrets.length||secrets.length>MAX_SECRETS||!secrets.every(validWebhookSecret))throw new WebhookSecretError('CONFIGURATION_INVALID');
  return {webhookId:id!,secrets,source:'environment'};
}

async function platformRecord(db:any):Promise<SharedWebhook|null>{
  const row=await db.platformWebhookSecret.findUnique({where:{id:MANAGED_WEBHOOK_RECORD}});if(!row)return null;
  let secrets:unknown;try{secrets=JSON.parse(decryptCredentials(RECORD_SCOPE,RECORD_KEY,row.encryptedSecrets).secrets||'[]')}catch{throw new WebhookSecretError('UNAVAILABLE')}
  if(!providerUuid(row.webhookId)||!Array.isArray(secrets)||!secrets.length||!secrets.every(validWebhookSecret))throw new WebhookSecretError('CONFIGURATION_INVALID');
  return {webhookId:row.webhookId,secrets:secrets as string[],source:'platform'};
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
  const found=await platformRecord(db)??await bindingConsensus(db);
  if(!found)throw new WebhookSecretError('NOT_CONFIGURED');return found;
}

/** Records (or rotates) the shared webhook in its dedicated platform row. A new secret for the
 *  same webhook is prepended so the previous one keeps verifying during rotation; a different
 *  webhook id replaces the list. */
export async function recordSharedWebhook(db:any,webhookId:string,secret:string){
  if(!providerUuid(webhookId)||!validWebhookSecret(secret))throw new WebhookSecretError('CONFIGURATION_INVALID');
  let current:SharedWebhook|null=null;try{current=await platformRecord(db)}catch{current=null}
  const secrets=current&&current.webhookId===webhookId?[secret,...current.secrets.filter(s=>s!==secret)].slice(0,MAX_SECRETS):[secret];
  const encryptedSecrets=encryptCredentials(RECORD_SCOPE,RECORD_KEY,{secrets:JSON.stringify(secrets)});
  await db.platformWebhookSecret.upsert({where:{id:MANAGED_WEBHOOK_RECORD},create:{id:MANAGED_WEBHOOK_RECORD,webhookId,encryptedSecrets},update:{webhookId,encryptedSecrets}});
}
