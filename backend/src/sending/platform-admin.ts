import { SendingSetupService } from './sending-setup.service';
import { boolean, clean, fail, object } from './security';
import { platformImposed, SHARED_PROVIDER_MODES } from './sending-policy';

// Phase 7C (K-S2, K-S3): platform administrator actions on a workspace's sending.
// Callers must already have checked isPlatformAdmin(); every action is audited in the
// workspace's own audit log with the administrator as actor.
export class PlatformSendingAdmin{
  constructor(private readonly setup:SendingSetupService){}
  private get db(){return this.setup.db}
  private async workspace(w:string){if(typeof w!=='string'||!/^[0-9a-f-]{36}$/i.test(w))fail('Workspace not found',404);const ws=await this.db.workspace.findUnique({where:{id:w},select:{id:true,name:true}});if(!ws)fail('Workspace not found',404);return ws!;}
  private async audit(w:string,actor:string,action:string,metadata:Record<string,unknown>){await this.db.auditEvent.create({data:{workspaceId:w,actorUserId:actor,action:'sending.platform.'+action,metadata:{...metadata,platformAdministrator:true} as any}});}
  async review(w:string){const ws=await this.workspace(w);const s=await this.setup.settings(w);const history=await this.db.auditEvent.findMany({where:{workspaceId:w,action:{startsWith:'sending.platform.'}},orderBy:{createdAt:'desc'},take:20,select:{action:true,actorUserId:true,metadata:true,createdAt:true}});
    return {workspace:ws,suspended:s.suspended,suspensionReason:s.suspensionReason,suspendedBy:s.suspendedBy,suspendedAt:s.suspendedAt,platformImposedSuspension:platformImposed(s),platformApprovedAt:s.platformApprovedAt,platformApprovedBy:s.platformApprovedBy,smtpEnabled:s.smtpEnabled,complaintLimit:s.complaintLimit,history};}
  /** Lifts any suspension, including platform-imposed ones. Requires a written reason. */
  async reactivate(w:string,actor:string,raw:unknown){await this.workspace(w);const b=object(raw,['reason','acknowledgeRisk']);const reason=clean(b.reason,'reactivation reason',500,true);if(b.acknowledgeRisk!==true)fail('Confirm that the complaint or list-health cause has been reviewed and remediated');
    const old=await this.setup.settings(w);if(!old.suspended)fail('Sending is not suspended for this workspace',409);
    const changed=await this.db.workspaceSendingSetting.updateMany({where:{workspaceId:w,suspended:true,updatedAt:old.updatedAt},data:{suspended:false,suspensionReason:null,suspendedBy:null,suspendedAt:null}});if(!changed.count)fail('Suspension changed; review it again',409);
    await this.audit(w,actor,'suspension_lifted',{previousReason:old.suspensionReason,previousSuspendedBy:old.suspendedBy,suspendedAt:old.suspendedAt,reason});return this.review(w);}
  /** Imposes a platform suspension that the workspace cannot lift itself. */
  async suspend(w:string,actor:string,raw:unknown){await this.workspace(w);const b=object(raw,['reason']);const reason=clean(b.reason,'suspension reason',500,true);await this.setup.settings(w);
    await this.db.workspaceSendingSetting.update({where:{workspaceId:w},data:{suspended:true,suspensionReason:'PLATFORM_REVIEW',suspendedBy:'PLATFORM',suspendedAt:new Date()}});await this.setup.pause(w,'PLATFORM_REVIEW');
    await this.audit(w,actor,'suspended',{reason,code:'PLATFORM_REVIEW'});return this.review(w);}
  /** Grants or revokes approval to send through EmailGenZ's shared provider account. */
  async approval(w:string,actor:string,raw:unknown){await this.workspace(w);const b=object(raw,['approved','reason']);const approved=boolean(b.approved),reason=clean(b.reason,'approval reason',500,true);const old=await this.setup.settings(w);
    if(approved===!!old.platformApprovedAt)return this.review(w);
    await this.db.workspaceSendingSetting.update({where:{workspaceId:w},data:approved?{platformApprovedAt:new Date(),platformApprovedBy:actor}:{platformApprovedAt:null,platformApprovedBy:null}});
    if(!approved)await this.setup.pause(w,'PLATFORM_APPROVAL_REQUIRED',{mode:{in:SHARED_PROVIDER_MODES}});
    await this.audit(w,actor,approved?'approved':'approval_revoked',{reason});return this.review(w);}
}
