import { decryptCredentials, equal, fail } from './security';
import { providerSimulator, SIMULATOR_MANAGEMENT_KEY } from './provider-simulator-switch';

export const managedOnboardingEnabled=()=>process.env.ENABLE_MANAGED_SENDING_ONBOARDING==='true';
export const databaseUnavailable=(e:any)=>['P1000','P1001','P1002','P1003','P1010','P1011','P1017','P2024','P2028'].includes(e?.code||e?.errorCode);
export const providerUuid=(s:unknown):s is string=>typeof s==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(s);
export function managementKey(){
  // D1: while the staging-only simulator is active, provider calls never leave the process; no real key is used.
  if(providerSimulator()==='ALLOWED'){if(!managedOnboardingEnabled())fail('Managed domain setup is not available. Contact your administrator.',503);return SIMULATOR_MANAGEMENT_KEY;}
  const key=process.env.CAMPAIGN_RESEND_MANAGEMENT_KEY||'';
  if(!managedOnboardingEnabled()||!/^re_[A-Za-z0-9_-]{10,200}$/.test(key))fail('Managed domain setup is not available. Contact your administrator.',503);
  return key;
}

// A management credential is never copied into a relay or returned to a browser.
// An existing unmanaged connection continues using its original verification path.
export async function managedVerificationKey(db:any,relay:any,credentials:Record<string,string>){
  const key=managementKey();
  const binding=await db.managedSendingDomain.findUnique({where:{domain:credentials.managedDomain}});
  if(!binding||binding.workspaceId!==relay.workspaceId||binding.relayId!==relay.id||binding.providerDomainId!==relay.providerReference||binding.providerWebhookId!==credentials.webhookId||binding.phase!=='ACTIVE'||relay.allowedDomains.length!==1||relay.allowedDomains[0]!==binding.domain)fail('Managed connection binding is not valid',409);
  const setup=decryptCredentials(binding.workspaceId,'managed-domain:'+binding.domain,binding.encryptedSetup||'');
  if(!equal(setup.apiKey||'',credentials.apiKey||'')||setup.webhookId!==credentials.webhookId||!equal(setup.webhookSecret||'',credentials.webhookSecret||''))fail('Managed connection credentials changed',409);
  return key;
}

export class ManagedProviderError extends Error {
  constructor(readonly code:string,readonly uncertain=false){super(code)}
}

export class ManagedProvider {
  fetcher:typeof fetch=fetch;
  constructor(readonly reserve:()=>Promise<void>){}
  async request(path:string,method='GET',body?:unknown){
    if(!/^(?:\/domains(?:\/[a-f0-9-]{36}(?:\/verify)?)?|\/api-keys|\/webhooks(?:\/[a-f0-9-]{36})?)$/.test(path)&&!(method==='GET'&&/^\/(?:domains|webhooks)\?limit=100(?:&after=[a-f0-9-]{36})?$/.test(path)))throw new ManagedProviderError('INVALID_PROVIDER_OPERATION');
    const key=managementKey();await this.reserve();let submitted=false;const creates=method==='POST'&&!path.endsWith('/verify');
    try{
      submitted=true;
      const response=await this.fetcher('https://api.resend.com'+path,{method,redirect:'error',signal:AbortSignal.timeout(10000),headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
      if(response.status===429)throw new ManagedProviderError('PROVIDER_RATE_LIMITED');
      if(!response.ok)throw new ManagedProviderError(response.status===401||response.status===403?'PROVIDER_PERMISSION_REQUIRED':response.status===409?'PROVIDER_DOMAIN_REQUIRES_SUPPORT':[400,422].includes(response.status)?'PROVIDER_CONFIGURATION_REQUIRED':'PROVIDER_UNAVAILABLE',creates&&response.status>=500);
      const raw=await response.text();if(raw.length>262144)throw new ManagedProviderError('PROVIDER_RESPONSE_INVALID',creates);
      return JSON.parse(raw);
    }catch(e){if(e instanceof ManagedProviderError)throw e;throw new ManagedProviderError('PROVIDER_UNAVAILABLE',submitted&&creates)}
  }
}
