// Phase 7C: platform-level sending policy shared by dispatch, webhooks and the admin API.

/** Suspensions EmailGenZ imposes to protect the shared sending reputation. Only a platform
 *  administrator may lift these; a workspace can still lift a suspension it imposed itself. */
export const PLATFORM_SUSPENSION_REASONS=['COMPLAINT_THRESHOLD','UNHEALTHY_LIST'] as const;
/** M5: a suspension recorded before Phase 7C without any reason. Its origin cannot be proven from
 *  the data (a workspace's own pause and an operator's manual suspension look the same), so it is
 *  treated as platform-reviewed: the workspace stays suspended and only a platform administrator
 *  can lift it after review. */
export const LEGACY_UNRECORDED_REASON='LEGACY_UNRECORDED';
/** M5 (fail closed): a workspace may lift only a suspension that is recorded as its own
 *  (suspendedBy WORKSPACE). Platform-imposed, legacy and any unrecognized suspensions need a
 *  platform administrator. */
export const platformImposed=(setting:{suspended?:boolean;suspensionReason?:string|null;suspendedBy?:string|null}|null|undefined)=>
  !!setting?.suspended&&setting.suspendedBy!=='WORKSPACE';

export const platformAdminIds=(env:NodeJS.ProcessEnv=process.env)=>(env.PLATFORM_ADMIN_USER_IDS||'').split(',').map(v=>v.trim()).filter(v=>/^[A-Za-z0-9_-]{8,64}$/.test(v));
export const isPlatformAdmin=(userId:string|undefined|null,env:NodeJS.ProcessEnv=process.env)=>!!userId&&platformAdminIds(env).includes(userId);

/** M4 (owner decision 2026-12-06): EmailGenZ's own Resend account is the primary sending
 *  infrastructure, and every Resend connection needs platform approval before it can send:
 *  EmailGenZ-managed connections (the default) and the retained advanced option of a customer's
 *  own Resend API key alike, because EmailGenZ is the sending software in both cases and the same
 *  abuse controls apply. Gmail OAuth (the customer's own Google account) and customer-owned SMTP
 *  relays are separate integrations and are not approval-gated; workspace authorization,
 *  suspensions and both platform holds still apply to them. */
export const SHARED_PROVIDER_MODES=['RESEND'];
export const PLATFORM_APPROVAL_MESSAGE='This workspace is not approved to send through EmailGenZ yet. Approval is automatic once a domain completes setup in Domain Sending and the workspace Owner’s email address is verified. If EmailGenZ withdrew approval, contact support.';
export const platformApprovalRequired=(mode:string|undefined|null)=>SHARED_PROVIDER_MODES.includes(mode||'');

/** L7: platform ceilings for the list-health thresholds that trigger platform suspensions. A
 *  workspace may choose stricter values, never looser ones; the platform can raise a ceiling with
 *  the environment variable. Defaults equal the workspace defaults. */
const ceiling=(v:string|undefined,fallback:number,min:number,max:number)=>{const n=Number(v);return Number.isInteger(n)&&n>=min&&n<=max?n:fallback;};
export function thresholdCeilings(env:NodeJS.ProcessEnv=process.env){
  return {complaintLimit:ceiling(env.SENDING_MAX_COMPLAINT_LIMIT,1,1,5),bouncePercent:ceiling(env.SENDING_MAX_BOUNCE_PERCENT,5,1,10),bounceMinimum:ceiling(env.SENDING_MAX_BOUNCE_MINIMUM,20,5,1000)};
}
/** The thresholds actually enforced: each workspace value capped at its platform ceiling. */
export function effectiveThresholds(setting:{complaintLimit:number;bouncePercent:number;bounceMinimum:number},env:NodeJS.ProcessEnv=process.env){
  const c=thresholdCeilings(env);
  return {complaintLimit:Math.min(setting.complaintLimit,c.complaintLimit),bouncePercent:Math.min(setting.bouncePercent,c.bouncePercent),bounceMinimum:Math.min(setting.bounceMinimum,c.bounceMinimum)};
}

/** M6: complaints count from the last platform reactivation onwards, so a reviewed reactivation is
 *  not undone by complaints that were already counted. Before any reactivation, all count. */
export const healthSince=(setting:{healthWindowStartedAt?:Date|null}|null|undefined)=>setting?.healthWindowStartedAt??null;
export async function complaintThresholdReached(tx:any,workspaceId:string,setting:{complaintLimit:number;bouncePercent:number;bounceMinimum:number;healthWindowStartedAt?:Date|null}){
  const since=healthSince(setting);
  const complaints=await tx.campaignRecipient.count({where:{workspaceId,complainedAt:since?{gte:since}:{not:null}}});
  return complaints>=effectiveThresholds(setting).complaintLimit;
}

/** Records a platform-imposed suspension once (idempotent), with an audit event. M5: the "already
 *  recorded" test is written out explicitly so rows with NULL reason or NULL suspendedBy (legacy)
 *  are converted too; SQL NOT over NULL would otherwise skip them. */
export async function platformSuspend(tx:any,workspaceId:string,reason:typeof PLATFORM_SUSPENSION_REASONS[number],metadata:Record<string,unknown>={}){
  const previous=await tx.workspaceSendingSetting.findUnique({where:{workspaceId},select:{suspended:true,suspensionReason:true,suspendedBy:true}});
  const changed=await tx.workspaceSendingSetting.updateMany({where:{workspaceId,OR:[{suspended:false},{suspensionReason:null},{suspensionReason:{not:reason}},{suspendedBy:null},{suspendedBy:{not:'PLATFORM'}}]},data:{suspended:true,suspensionReason:reason,suspendedBy:'PLATFORM',suspendedAt:new Date()}});
  if(changed.count)await tx.auditEvent.create({data:{workspaceId,action:'sending.platform.suspended',metadata:{reason,automatic:true,previousSuspended:!!previous?.suspended,previousReason:previous?.suspensionReason??null,previousSuspendedBy:previous?.suspendedBy??null,...metadata}}});
  return changed.count>0;
}
