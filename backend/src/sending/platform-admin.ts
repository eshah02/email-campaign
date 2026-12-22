import { SendingSetupService } from './sending-setup.service';
import { boolean, clean, domainName, fail, object } from './security';
import { platformImposed, SHARED_PROVIDER_MODES } from './sending-policy';
import { RECOVERY_APPROVAL_ACTION } from './managed-webhook-recovery-scope';

// Phase 7C (K-S2, K-S3): platform administrator actions on a workspace's sending.
// Callers must already have checked isPlatformAdmin(); every action is audited in the
// workspace's own audit log with the administrator as actor.
// L5: each action and its audit event are written in one transaction, so an action never stands
// without its record, and every change records the state it replaced.
export class PlatformSendingAdmin{
  constructor(private readonly setup:SendingSetupService){}
  private get db(){return this.setup.db}
  private async workspace(w:string){if(typeof w!=='string'||!/^[0-9a-f-]{36}$/i.test(w))fail('Workspace not found',404);const ws=await this.db.workspace.findUnique({where:{id:w},select:{id:true,name:true}});if(!ws)fail('Workspace not found',404);return ws!;}
  private audit(tx:any,w:string,actor:string,action:string,metadata:Record<string,unknown>){return tx.auditEvent.create({data:{workspaceId:w,actorUserId:actor,action:'sending.platform.'+action,metadata:{...metadata,platformAdministrator:true} as any}});}
  async review(w:string){const ws=await this.workspace(w);const s=await this.setup.settings(w);
    // L4: the approver's user ID is shown to platform administrators only (tenant settings omit it).
    const row=await this.db.workspaceSendingSetting.findUnique({where:{workspaceId:w},select:{platformApprovedBy:true}});
    const history=await this.db.auditEvent.findMany({where:{workspaceId:w,action:{startsWith:'sending.platform.'}},orderBy:{createdAt:'desc'},take:20,select:{action:true,actorUserId:true,metadata:true,createdAt:true}});
    return {workspace:ws,suspended:s.suspended,suspensionReason:s.suspensionReason,suspendedBy:s.suspendedBy,suspendedAt:s.suspendedAt,platformImposedSuspension:platformImposed(s),platformApprovedAt:s.platformApprovedAt,platformApprovedBy:row?.platformApprovedBy??null,platformApprovalRevokedAt:s.platformApprovalRevokedAt??null,smtpEnabled:s.smtpEnabled,complaintLimit:s.complaintLimit,effectiveThresholds:s.effectiveThresholds,healthWindowStartedAt:s.healthWindowStartedAt,history};}
  /** Lifts any suspension, including platform-imposed ones. Requires a written reason. M6: starts a
   *  new complaint-counting window, so complaints already counted cannot immediately re-suspend. */
  async reactivate(w:string,actor:string,raw:unknown){await this.workspace(w);const b=object(raw,['reason','acknowledgeRisk']);const reason=clean(b.reason,'reactivation reason',500,true);if(b.acknowledgeRisk!==true)fail('Confirm that the complaint or list-health cause has been reviewed and remediated');
    const old=await this.setup.settings(w);if(!old.suspended)fail('Sending is not suspended for this workspace',409);
    const now=new Date();
    await this.db.$transaction(async(tx:any)=>{
      const changed=await tx.workspaceSendingSetting.updateMany({where:{workspaceId:w,suspended:true,updatedAt:old.updatedAt},data:{suspended:false,suspensionReason:null,suspendedBy:null,suspendedAt:null,healthWindowStartedAt:now}});if(!changed.count)fail('Suspension changed; review it again',409);
      await this.audit(tx,w,actor,'suspension_lifted',{previousReason:old.suspensionReason,previousSuspendedBy:old.suspendedBy,suspendedAt:old.suspendedAt,previousHealthWindowStartedAt:old.healthWindowStartedAt??null,healthWindowStartedAt:now.toISOString(),reason});
    });
    return this.review(w);}
  /** Imposes a platform suspension that the workspace cannot lift itself. */
  async suspend(w:string,actor:string,raw:unknown){await this.workspace(w);const b=object(raw,['reason']);const reason=clean(b.reason,'suspension reason',500,true);const old=await this.setup.settings(w);
    await this.db.$transaction(async(tx:any)=>{
      await tx.workspaceSendingSetting.update({where:{workspaceId:w},data:{suspended:true,suspensionReason:'PLATFORM_REVIEW',suspendedBy:'PLATFORM',suspendedAt:new Date()}});
      await this.audit(tx,w,actor,'suspended',{reason,code:'PLATFORM_REVIEW',previousSuspended:!!old.suspended,previousReason:old.suspensionReason??null,previousSuspendedBy:old.suspendedBy??null,previousSuspendedAt:old.suspendedAt??null});
    });
    // Pausing running jobs comes after the commit; if it failed, dispatch still refuses every step.
    await this.setup.pause(w,'PLATFORM_REVIEW');
    return this.review(w);}
  /** Grants or revokes approval to send through Resend (EmailGenZ-managed or a customer's own key). */
  async approval(w:string,actor:string,raw:unknown){await this.workspace(w);const b=object(raw,['approved','reason']);const approved=boolean(b.approved),reason=clean(b.reason,'approval reason',500,true);const old=await this.setup.settings(w);
    if(approved===!!old.platformApprovedAt&&(approved||old.platformApprovalRevokedAt))return this.review(w);
    await this.db.$transaction(async(tx:any)=>{
      await tx.workspaceSendingSetting.update({where:{workspaceId:w},data:approved?{platformApprovedAt:new Date(),platformApprovedBy:actor,platformApprovalRevokedAt:null}:{platformApprovedAt:null,platformApprovedBy:null,platformApprovalRevokedAt:new Date()}});
      await this.audit(tx,w,actor,approved?'approved':'approval_revoked',{reason,previousApprovedAt:old.platformApprovedAt??null});
    });
    if(!approved)await this.setup.pause(w,'PLATFORM_APPROVAL_REQUIRED',{mode:{in:SHARED_PROVIDER_MODES}});
    return this.review(w);}
  /** Final review: records a platform administrator's approval for one managed-webhook recovery
   *  (used by scripts/recover-managed-webhook.cjs --approval-id). Checks that the workspace owns the
   *  domain's managed binding with this provider identity now; the CLI re-checks everything later. */
  async recoveryApproval(actor:string,raw:unknown){const b=object(raw,['workspaceId','domain','providerDomainId','ticket','reason']);
    const ws=await this.workspace(b.workspaceId as string),domain=domainName(b.domain),providerDomainId=clean(b.providerDomainId,'provider domain ID',36,true),ticket=clean(b.ticket,'ticket',120,true),reason=clean(b.reason,'approval reason',500,true);
    if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(providerDomainId))fail('Provider domain ID must be a lower-case UUID');
    if(!/^[A-Za-z0-9#._:/-]{2,120}$/.test(ticket))fail('Ticket reference is not valid');
    const binding=await this.db.managedSendingDomain.findUnique({where:{domain},select:{workspaceId:true,providerDomainId:true}});
    if(!binding||binding.workspaceId!==ws.id||binding.providerDomainId!==providerDomainId)fail('This workspace does not own a managed binding for that domain and provider identity',409);
    const row=await this.db.platformAuditEvent.create({data:{actorUserId:actor,action:RECOVERY_APPROVAL_ACTION,metadata:{workspaceId:ws.id,workspaceName:ws.name,domain,providerDomainId,ticket,reason}}});
    return {approvalId:row.id,approvedAt:row.createdAt,expiresAt:new Date(row.createdAt.getTime()+7*86400000)};}
}
