import { domainName, fail } from './security';
import { publicDnsRecords } from './domain-onboarding-guidance';

// Administrative tool only: no HTTP route. Provider/DNS proof is obtained by
// the read-only operator script; the database snapshot is rechecked atomically.
// Phase 7C (K-S7): a failed provider duplicate is accepted only with an explicit operator
// approval that names this exact domain, workspace and both provider identities, plus who
// approved it and the ticket. No domain, customer or provider ID is hard-coded here.
export type FailedDuplicateApproval={domain:string;workspaceId:string;originalProviderId:string;incorrectProviderId:string;approvedBy:string;ticket:string;approvedAt:string;providerRegions?:{original:string;incorrect:string}};
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function failedDuplicateApproved(approval:FailedDuplicateApproval|null|undefined,proof:any,name:string,now=Date.now()){
  if(!approval)return false;
  const at=Date.parse(approval.approvedAt);
  const wellFormed=typeof approval.approvedBy==='string'&&/^[^\s].{1,119}$/.test(approval.approvedBy)&&typeof approval.ticket==='string'&&/^[A-Za-z0-9#._:/-]{2,120}$/.test(approval.ticket)&&Number.isFinite(at)&&at<=now&&now-at<=7*86400000;
  const matches=domainName(approval.domain)===name&&approval.workspaceId===proof.workspaceId&&uuid.test(approval.originalProviderId)&&uuid.test(approval.incorrectProviderId)&&approval.originalProviderId===proof.original.id&&approval.incorrectProviderId===proof.incorrect.id&&(!approval.providerRegions||approval.providerRegions.original===proof.original.region&&approval.providerRegions.incorrect===proof.incorrect.region);
  if(!wellFormed||!matches)fail('Failed-duplicate approval does not match this reconciliation',409);
  return true;
}
export async function reconcileManagedBinding(db:any,proof:any,apply=false,approval?:FailedDuplicateApproval|null){
  const name=domainName(proof.domain),now=Date.now();
  if(!proof.owned||!proof.providerDnsMatches||!Number.isFinite(proof.checkedAt)||now-proof.checkedAt<0||now-proof.checkedAt>60000)fail('Fresh ownership and provider DNS evidence required',409);
  // A failed (unused) duplicate does not change the verified target, but adopting around it
  // needs the explicit approval above; it never authorizes arbitrary failed-domain adoption.
  // L11: an approval that is supplied is always fully checked (identities, approver, ticket, age),
  // whatever the duplicate's status, so a stale or mismatched approval file is refused instead of
  // being silently ignored. It only authorizes anything when the duplicate is in the failed state.
  const approvalValid=approval?failedDuplicateApproved(approval,proof,name,now):false;
  const failedDuplicate=proof.incorrect?.status==='failed'&&approvalValid;
  if(proof.original.name!==name||proof.original.status!=='verified'||proof.original.capabilities?.sending!=='enabled'||proof.incorrect.name!==name||(!['not_started','pending'].includes(proof.incorrect.status)&&!failedDuplicate)||proof.original.id===proof.incorrect.id)fail('Provider identities changed',409);
  return db.$transaction(async(tx:any)=>{
    if(!apply)await tx.$executeRawUnsafe('SET TRANSACTION READ ONLY');
    await tx.$executeRawUnsafe("SET LOCAL statement_timeout='5000ms'");
    await tx.$executeRawUnsafe("SET LOCAL lock_timeout='1000ms'");
    if(apply){await tx.$queryRaw`SELECT domain FROM "ManagedSendingDomain" WHERE domain=${name} FOR UPDATE`;await tx.$queryRaw`SELECT id FROM "SendingDomain" WHERE domain=${name} FOR UPDATE`;}
    const d=await tx.sendingDomain.findUnique({where:{domain:name}}),b=await tx.managedSendingDomain.findUnique({where:{domain:name}});
    if(!d||!b||d.workspaceId!==proof.workspaceId||b.workspaceId!==d.workspaceId||b.sendingDomainId!==d.id||d.challengeHash!==proof.challengeHash||d.disabledAt||d.status!=='VERIFIED'||!d.dnsVerifiedAt||(d.dnsEvidence as any)?.owned!==true)fail('Ownership/binding changed',409);
    if(b.phase!=='DNS_REQUIRED'||b.lastError||b.encryptedSetup!==null||b.relayId!==null||b.providerWebhookId!==null||b.leaseUntil&&b.leaseUntil>new Date())fail('Provisioning progressed; reconciliation stopped',409);
    const references=await tx.smtpRelayConnection.count({where:{providerReference:{in:[proof.original.id,proof.incorrect.id]}}});
    const claims=await tx.managedSendingDomain.count({where:{domain:{not:name},providerDomainId:{in:[proof.original.id,proof.incorrect.id]}}});
    if(references||claims)fail('Provider identity already referenced',409);
    if(failedDuplicate){
      const workspace=await tx.workspace.findUnique({where:{id:proof.workspaceId},select:{id:true}});
      if(!workspace)fail('Failed duplicate workspace changed',409);
      const jobs=await tx.campaignSendJob.count({where:{sender:{sendingDomainId:d.id}}});
      const submissions=await tx.campaignApiSubmission.count({where:{OR:[{relay:{providerReference:{in:[proof.original.id,proof.incorrect.id]}}},{recipient:{job:{sender:{sendingDomainId:d.id}}}}]}});
      if(jobs||submissions)fail('Failed duplicate has submission references',409);
    }
    if(b.providerDomainId===proof.original.id)return {ready:true,alreadyApplied:true,changed:false};
    if(b.providerDomainId!==proof.incorrect.id||b.updatedAt.toISOString()!==proof.expectedUpdatedAt)fail('Checkpoint changed',409);
    if(!apply)return {ready:true,alreadyApplied:false,changed:false};
    const changed=await tx.managedSendingDomain.updateMany({where:{domain:name,workspaceId:proof.workspaceId,providerDomainId:proof.incorrect.id,updatedAt:b.updatedAt,encryptedSetup:null,relayId:null,providerWebhookId:null},data:{providerDomainId:proof.original.id,records:publicDnsRecords(proof.original.records),phase:'DNS_REQUIRED',lastError:null,leaseToken:null,leaseUntil:null}});
    if(changed.count!==1)fail('Checkpoint changed',409);
    await tx.auditEvent.create({data:{workspaceId:proof.workspaceId,action:'managed-domain-reconciled',metadata:{domain:name,fromProviderId:proof.incorrect.id,toProviderId:proof.original.id,previousRecords:b.records,previousPhase:b.phase,operatorApproved:true,...(failedDuplicate?{failedDuplicateApproval:{approvedBy:approval!.approvedBy,ticket:approval!.ticket,approvedAt:approval!.approvedAt}}:{})}}});
    return {ready:true,alreadyApplied:false,changed:true};
  },{isolationLevel:'Serializable',maxWait:5000,timeout:10000});
}
