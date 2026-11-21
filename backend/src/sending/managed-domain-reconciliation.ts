import { domainName, fail } from './security';
import { publicDnsRecords } from './domain-onboarding-guidance';

// Administrative tool only: no HTTP route. Provider/DNS proof is obtained by
// the read-only operator script; the database snapshot is rechecked atomically.
export async function reconcileManagedBinding(db:any,proof:any,apply=false){
  const name=domainName(proof.domain),now=Date.now();
  if(!proof.owned||!proof.providerDnsMatches||!Number.isFinite(proof.checkedAt)||now-proof.checkedAt<0||now-proof.checkedAt>60000)fail('Fresh ownership and provider DNS evidence required',409);
  // Case-specific exception: failure of the unused duplicate does not change
  // the verified target. It never authorizes arbitrary failed-domain adoption.
  const failedRootsDuplicate=proof.incorrect.status==='failed'&&name==='marketing.rootsmultimedia.com'&&proof.original.id==='1138d725-66ed-4d8e-94b4-ae38a625e4b7'&&proof.incorrect.id==='afa69acc-8047-4431-88bf-69af8b8189bd'&&proof.original.region==='ap-northeast-1'&&proof.incorrect.region==='us-east-1';
  if(proof.original.name!==name||proof.original.status!=='verified'||proof.original.capabilities?.sending!=='enabled'||proof.incorrect.name!==name||(!['not_started','pending'].includes(proof.incorrect.status)&&!failedRootsDuplicate)||proof.original.id===proof.incorrect.id)fail('Provider identities changed',409);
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
    if(failedRootsDuplicate){
      const workspace=await tx.workspace.findUnique({where:{id:proof.workspaceId},select:{slug:true,name:true}});
      if(!workspace||![workspace.slug,workspace.name].some((s:string)=>s.toLowerCase()==='roots'))fail('Failed duplicate workspace changed',409);
      const jobs=await tx.campaignSendJob.count({where:{sender:{sendingDomainId:d.id}}});
      const submissions=await tx.campaignApiSubmission.count({where:{OR:[{relay:{providerReference:{in:[proof.original.id,proof.incorrect.id]}}},{recipient:{job:{sender:{sendingDomainId:d.id}}}}]}});
      if(jobs||submissions)fail('Failed duplicate has submission references',409);
    }
    if(b.providerDomainId===proof.original.id)return {ready:true,alreadyApplied:true,changed:false};
    if(b.providerDomainId!==proof.incorrect.id||b.updatedAt.toISOString()!==proof.expectedUpdatedAt)fail('Checkpoint changed',409);
    if(!apply)return {ready:true,alreadyApplied:false,changed:false};
    const changed=await tx.managedSendingDomain.updateMany({where:{domain:name,workspaceId:proof.workspaceId,providerDomainId:proof.incorrect.id,updatedAt:b.updatedAt,encryptedSetup:null,relayId:null,providerWebhookId:null},data:{providerDomainId:proof.original.id,records:publicDnsRecords(proof.original.records),phase:'DNS_REQUIRED',lastError:null,leaseToken:null,leaseUntil:null}});
    if(changed.count!==1)fail('Checkpoint changed',409);
    await tx.auditEvent.create({data:{workspaceId:proof.workspaceId,action:'managed-domain-reconciled',metadata:{domain:name,fromProviderId:proof.incorrect.id,toProviderId:proof.original.id,previousRecords:b.records,previousPhase:b.phase,operatorApproved:true}}});
    return {ready:true,alreadyApplied:false,changed:true};
  },{isolationLevel:'Serializable',maxWait:5000,timeout:10000});
}
