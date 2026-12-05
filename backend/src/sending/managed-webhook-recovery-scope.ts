// Reviewed scope for the administrative managed-webhook recovery CLI only.
// Never used by the HTTP application or a worker. Workspace slugs are random
// (`ws-…`), so the tenant is identified by its immutable UUID and confirmed by
// name, domain ownership and the reviewed provider identity.
//
// Phase 7C review (operational): the scope is no longer compiled into the application. The
// operator passes an approval file (--scope-file) that names the workspace UUID and name, the
// domain and the provider domain ID, plus who approved the recovery, the ticket and when (at most
// 7 days ago). No customer identifier is part of the production build.
export type RecoveryScope={workspaceId:string;workspaceName:string;domain:string;providerDomainId:string;approvedBy:string;ticket:string;approvedAt:string};
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const hostname=/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const stop=(code:string):never=>{throw {code}};
const MAX_APPROVAL_AGE_MS=7*86400000;

/** Validates an operator approval file's contents. Exact, lower-case identifiers only. */
export function parseRecoveryScope(raw:unknown,now=Date.now()):RecoveryScope{
  const s=raw as Partial<RecoveryScope>|null;
  const keys=['workspaceId','workspaceName','domain','providerDomainId','approvedBy','ticket','approvedAt'];
  if(!s||typeof s!=='object'||Array.isArray(s)||Object.keys(s).some(k=>!keys.includes(k)))stop('RECOVERY_SCOPE_FILE_INVALID');
  const at=Date.parse(String(s!.approvedAt));
  const valid=typeof s!.workspaceId==='string'&&uuid.test(s!.workspaceId)&&typeof s!.providerDomainId==='string'&&uuid.test(s!.providerDomainId)
    &&typeof s!.workspaceName==='string'&&/^\S.{0,199}$/.test(s!.workspaceName)&&typeof s!.domain==='string'&&hostname.test(s!.domain)
    &&typeof s!.approvedBy==='string'&&/^\S.{1,119}$/.test(s!.approvedBy)&&typeof s!.ticket==='string'&&/^[A-Za-z0-9#._:/-]{2,120}$/.test(s!.ticket);
  if(!valid)stop('RECOVERY_SCOPE_FILE_INVALID');
  if(!Number.isFinite(at)||at>now||now-at>MAX_APPROVAL_AGE_MS)stop('RECOVERY_SCOPE_APPROVAL_EXPIRED');
  return Object.freeze({workspaceId:s!.workspaceId!,workspaceName:s!.workspaceName!,domain:s!.domain!,providerDomainId:s!.providerDomainId!,approvedBy:s!.approvedBy!,ticket:s!.ticket!,approvedAt:s!.approvedAt!});
}

// Operator arguments must name the approved scope exactly. No partial or
// case-insensitive matching; a slug or display name is not accepted.
export function assertReviewedRecoveryArguments(scope:RecoveryScope,workspaceId:unknown,domain:unknown){
  if(workspaceId!==scope.workspaceId||domain!==scope.domain)stop('REVIEWED_RECOVERY_SCOPE_REQUIRED');
}

// Must run inside the caller's READ ONLY transaction, before any preview/apply.
export async function verifyReviewedRecoveryScope(tx:any,s:RecoveryScope){
  const w=await tx.workspace.findUnique({where:{id:s.workspaceId},select:{id:true,name:true}});
  if(!w)stop('WORKSPACE_NOT_FOUND');
  if(w.name!==s.workspaceName)stop('REVIEWED_WORKSPACE_NAME_REQUIRED');
  const d=await tx.sendingDomain.findUnique({where:{domain:s.domain},select:{id:true,workspaceId:true}});
  const b=await tx.managedSendingDomain.findUnique({where:{domain:s.domain},select:{workspaceId:true,sendingDomainId:true,providerDomainId:true}});
  if(!d||d.workspaceId!==w.id||!b||b.workspaceId!==w.id||b.sendingDomainId!==d.id)stop('REVIEWED_DOMAIN_OWNERSHIP_REQUIRED');
  if(b.providerDomainId!==s.providerDomainId)stop('REVIEWED_PROVIDER_IDENTITY_REQUIRED');
  return {id:w.id as string};
}
