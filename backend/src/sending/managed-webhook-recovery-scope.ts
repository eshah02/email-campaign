// Reviewed scope for the administrative managed-webhook recovery CLI only.
// Never used by the HTTP application or a worker. Workspace slugs are random
// (`ws-…`), so the tenant is identified by its immutable UUID and confirmed by
// name, domain ownership and the reviewed provider identity.
//
// Phase 7C review (operational): the scope is no longer compiled into the application. It comes
// from a database-backed approval (loadRecoveryApproval below) that names the workspace UUID and
// name, the domain and the provider domain ID, plus the approving platform administrator, the ticket
// and when (at most 7 days ago). No customer identifier is part of the production build.
export type RecoveryScope={workspaceId:string;workspaceName:string;domain:string;providerDomainId:string;approvedBy:string;ticket:string;approvedAt:string};
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const hostname=/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const stop=(code:string):never=>{throw {code}};
const MAX_APPROVAL_AGE_MS=7*86400000;

/** Validates the contents of a recovery approval. Exact, lower-case identifiers only. */
// The approval time is the database row's createdAt; TIMESTAMP(3) rounds to the millisecond and the
// CLI may run on another machine, so up to MAX_CLOCK_SKEW_MS in the future is tolerated. Anything
// later is refused as future-dated; the 7-day maximum age is unchanged.
export const MAX_CLOCK_SKEW_MS=60000;
export function parseRecoveryScope(raw:unknown,now=Date.now()):RecoveryScope{
  const s=raw as Partial<RecoveryScope>|null;
  const keys=['workspaceId','workspaceName','domain','providerDomainId','approvedBy','ticket','approvedAt'];
  if(!s||typeof s!=='object'||Array.isArray(s)||Object.keys(s).some(k=>!keys.includes(k)))stop('RECOVERY_APPROVAL_INVALID');
  const at=Date.parse(String(s!.approvedAt));
  const valid=typeof s!.workspaceId==='string'&&uuid.test(s!.workspaceId)&&typeof s!.providerDomainId==='string'&&uuid.test(s!.providerDomainId)
    &&typeof s!.workspaceName==='string'&&/^\S.{0,199}$/.test(s!.workspaceName)&&typeof s!.domain==='string'&&hostname.test(s!.domain)
    &&typeof s!.approvedBy==='string'&&/^\S.{1,119}$/.test(s!.approvedBy)&&typeof s!.ticket==='string'&&/^[A-Za-z0-9#._:/-]{2,120}$/.test(s!.ticket);
  if(!valid)stop('RECOVERY_APPROVAL_INVALID');
  if(!Number.isFinite(at)||at>now+MAX_CLOCK_SKEW_MS||now-at>MAX_APPROVAL_AGE_MS)stop('RECOVERY_SCOPE_APPROVAL_EXPIRED');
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

// Final review: authorization comes from a database-backed approval, not from a file's format. A
// platform administrator creates it through the authenticated, origin-protected platform API
// (POST /api/platform/sending/recovery-approvals), which checks the workspace and binding and writes a
// PlatformAuditEvent attributed to that administrator. The CLI loads it by ID inside its READ ONLY
// transaction and requires: the exact action, an approver who is still a platform administrator, an
// approval at most 7 days old, and arguments that match it exactly. Anyone with direct database write
// access could still insert such a row; that access is itself the production trust boundary.
export const RECOVERY_APPROVAL_ACTION='sending.platform.managed_webhook_recovery_approved';
export async function loadRecoveryApproval(tx:any,approvalId:unknown,adminIds:string[],now=Date.now()):Promise<RecoveryScope>{
  if(typeof approvalId!=='string'||!uuid.test(approvalId))stop('RECOVERY_APPROVAL_REQUIRED');
  const row=await tx.platformAuditEvent.findUnique({where:{id:approvalId}});
  if(!row||row.action!==RECOVERY_APPROVAL_ACTION)stop('RECOVERY_APPROVAL_NOT_FOUND');
  if(!row.actorUserId||!adminIds.includes(row.actorUserId))stop('RECOVERY_APPROVER_NOT_PLATFORM_ADMIN');
  const m=(row.metadata&&typeof row.metadata==='object'?row.metadata:{}) as Record<string,unknown>;
  return parseRecoveryScope({workspaceId:m.workspaceId,workspaceName:m.workspaceName,domain:m.domain,providerDomainId:m.providerDomainId,approvedBy:row.actorUserId,ticket:m.ticket,approvedAt:new Date(row.createdAt).toISOString()},now);
}
