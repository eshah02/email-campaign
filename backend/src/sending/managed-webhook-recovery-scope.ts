// Reviewed scope for the administrative managed-webhook recovery CLI only.
// Never used by the HTTP application or a worker. Workspace slugs are random
// (`ws-…`), so the tenant is identified by its immutable UUID and confirmed by
// name, domain ownership and the reviewed provider identity.
export const REVIEWED_RECOVERY_SCOPE=Object.freeze({
  workspaceId:'d8086ac7-c711-42c2-8688-ec34ac2e0c56',
  workspaceName:'roots',
  domain:'marketing.rootsmultimedia.com',
  providerDomainId:'1138d725-66ed-4d8e-94b4-ae38a625e4b7',
});
const stop=(code:string):never=>{throw {code}};

// Operator arguments must name the reviewed scope exactly. No partial or
// case-insensitive matching; a slug or display name is not accepted.
export function assertReviewedRecoveryArguments(workspaceId:unknown,domain:unknown){
  if(workspaceId!==REVIEWED_RECOVERY_SCOPE.workspaceId||domain!==REVIEWED_RECOVERY_SCOPE.domain)stop('REVIEWED_RECOVERY_SCOPE_REQUIRED');
}

// Must run inside the caller's READ ONLY transaction, before any preview/apply.
export async function verifyReviewedRecoveryScope(tx:any){
  const s=REVIEWED_RECOVERY_SCOPE;
  const w=await tx.workspace.findUnique({where:{id:s.workspaceId},select:{id:true,name:true}});
  if(!w)stop('WORKSPACE_NOT_FOUND');
  if(w.name!==s.workspaceName)stop('REVIEWED_WORKSPACE_NAME_REQUIRED');
  const d=await tx.sendingDomain.findUnique({where:{domain:s.domain},select:{id:true,workspaceId:true}});
  const b=await tx.managedSendingDomain.findUnique({where:{domain:s.domain},select:{workspaceId:true,sendingDomainId:true,providerDomainId:true}});
  if(!d||d.workspaceId!==w.id||!b||b.workspaceId!==w.id||b.sendingDomainId!==d.id)stop('REVIEWED_DOMAIN_OWNERSHIP_REQUIRED');
  if(b.providerDomainId!==s.providerDomainId)stop('REVIEWED_PROVIDER_IDENTITY_REQUIRED');
  return {id:w.id as string};
}
