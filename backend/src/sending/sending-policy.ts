// Phase 7C: platform-level sending policy shared by dispatch, webhooks and the admin API.

/** Suspensions EmailGenZ imposes to protect the shared sending reputation. Only a platform
 *  administrator may lift these; a workspace can still lift a suspension it imposed itself. */
export const PLATFORM_SUSPENSION_REASONS=['COMPLAINT_THRESHOLD','UNHEALTHY_LIST'] as const;
export const platformImposed=(setting:{suspended?:boolean;suspensionReason?:string|null;suspendedBy?:string|null}|null|undefined)=>
  !!setting?.suspended&&(setting.suspendedBy==='PLATFORM'||(PLATFORM_SUSPENSION_REASONS as readonly string[]).includes(setting.suspensionReason||''));

export const platformAdminIds=(env:NodeJS.ProcessEnv=process.env)=>(env.PLATFORM_ADMIN_USER_IDS||'').split(',').map(v=>v.trim()).filter(v=>/^[A-Za-z0-9_-]{8,64}$/.test(v));
export const isPlatformAdmin=(userId:string|undefined|null,env:NodeJS.ProcessEnv=process.env)=>!!userId&&platformAdminIds(env).includes(userId);

/** Modes that send through EmailGenZ's shared provider account and so need platform approval. */
export const SHARED_PROVIDER_MODES=['RESEND'];
export const PLATFORM_APPROVAL_MESSAGE='This workspace is awaiting EmailGenZ approval to send through the shared sending service.';
export const platformApprovalRequired=(mode:string|undefined|null)=>SHARED_PROVIDER_MODES.includes(mode||'');

/** Records a platform-imposed suspension once (idempotent), with an audit event. */
export async function platformSuspend(tx:any,workspaceId:string,reason:typeof PLATFORM_SUSPENSION_REASONS[number],metadata:Record<string,unknown>={}){
  const changed=await tx.workspaceSendingSetting.updateMany({where:{workspaceId,NOT:{suspended:true,suspensionReason:reason,suspendedBy:'PLATFORM'}},data:{suspended:true,suspensionReason:reason,suspendedBy:'PLATFORM',suspendedAt:new Date()}});
  if(changed.count)await tx.auditEvent.create({data:{workspaceId,action:'sending.platform.suspended',metadata:{reason,automatic:true,...metadata}}});
  return changed.count>0;
}
