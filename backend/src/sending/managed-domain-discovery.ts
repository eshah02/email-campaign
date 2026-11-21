import { domainName } from './security';
import { ManagedProviderError, providerUuid } from './managed-provider';

// Listing and detail reads use the same authenticated management account. Resend
// does not expose a stable account ID here; region is not an ownership boundary.
export async function discoverManagedDomain(db:any,provider:any,binding:any,pause:()=>Promise<void>){
  const canonical=domainName(binding.domain), matches=new Map<string,any>();
  let cursor='',complete=false;
  for(let page=0;page<5;page++){
    await pause();const response=await provider.request('/domains?limit=100'+(cursor?'&after='+cursor:''));
    if(typeof response?.has_more!=='boolean'||!Array.isArray(response.data)||response.data.length>100)throw new ManagedProviderError('PROVIDER_RESPONSE_INVALID');
    for(const item of response.data){
      let name:string;try{name=domainName(item?.name)}catch{throw new ManagedProviderError('PROVIDER_RESPONSE_INVALID')}
      if(!providerUuid(item.id))throw new ManagedProviderError('PROVIDER_RESPONSE_INVALID');
      if(name===canonical){if(matches.has(item.id))throw new ManagedProviderError('PROVIDER_RESPONSE_INVALID');matches.set(item.id,item);}
    }
    if(!response.has_more){complete=true;break;}
    const next=response.data.at(-1)?.id;
    if(!providerUuid(next)||next===cursor)throw new ManagedProviderError('PROVIDER_RESPONSE_INVALID');cursor=next;
  }
  // Never create after a partial/failed inventory or choose an arbitrary region.
  if(!complete)throw new ManagedProviderError('PROVIDER_DOMAIN_REQUIRES_SUPPORT');
  const candidates=[...matches.values()];
  if(!candidates.length)return null;
  const verified=candidates.filter(d=>d.status==='verified');
  const chosen=verified.length===1?verified[0]:candidates.length===1?candidates[0]:null;
  if(!chosen)throw new ManagedProviderError('PROVIDER_DOMAIN_REQUIRES_SUPPORT');
  const used=await db.smtpRelayConnection.findFirst({where:{workspaceId:{not:binding.workspaceId},mode:'RESEND',providerReference:chosen.id},select:{id:true}});
  const claimed=await db.managedSendingDomain.findFirst({where:{providerDomainId:chosen.id,workspaceId:{not:binding.workspaceId}},select:{domain:true}});
  if(used||claimed)throw new ManagedProviderError('PROVIDER_BINDING_MISMATCH');
  await pause();const detail=await provider.request('/domains/'+chosen.id);
  let name:string;try{name=domainName(detail?.name)}catch{throw new ManagedProviderError('PROVIDER_RESPONSE_INVALID')}
  if(detail.id!==chosen.id||name!==canonical||chosen.region&&detail.region!==chosen.region)throw new ManagedProviderError('PROVIDER_BINDING_MISMATCH');
  // Return the canonical identity and fresh detail records, never list metadata
  // as verification evidence. Keys remain newly issued domain-restricted keys.
  return {...detail,name:canonical};
}
