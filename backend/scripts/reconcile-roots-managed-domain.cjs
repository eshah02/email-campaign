// Default: read-only preflight. --apply requires separate explicit authorization.
// Phase 7C (K-S7): no customer, domain or provider ID is hard-coded. Everything comes from an
// operator approval file (--failed-duplicate-approval <file>): {domain, workspaceId,
// originalProviderId, incorrectProviderId, approvedBy, ticket, approvedAt, providerRegions?}.
// The same approval is passed to reconcileManagedBinding and copied into the audit event.
const {PrismaClient}=require('@prisma/client'),{createHash}=require('node:crypto'),{Resolver}=require('node:dns/promises'),path=require('node:path');
const dist=path.join(process.cwd(),'dist');
const fs=require('node:fs');const {dnsTxt,absoluteRecordName}=require(path.join(dist,'sending/domain-dns')),{hash}=require(path.join(dist,'sending/security')),{publicDnsRecords}=require(path.join(dist,'sending/domain-onboarding-guidance')),{reconcileManagedBinding}=require(path.join(dist,'sending/managed-domain-reconciliation'));
const p=new PrismaClient({log:[]});let approval,domain,incorrectId,originalId;
(async()=>{
 const args=process.argv.slice(2),apply=args.includes('--apply'),approved=args[args.indexOf('--approved-plan')+1],approvalFile=args[args.indexOf('--failed-duplicate-approval')+1];
 if(args.some((x,i)=>!['--apply','--approved-plan','--failed-duplicate-approval'].includes(x)&&!['--approved-plan','--failed-duplicate-approval'].includes(args[i-1])))throw {code:'INVALID_ARGUMENT'};
 if(!args.includes('--failed-duplicate-approval')||!approvalFile)throw {code:'APPROVAL_FILE_REQUIRED'};
 try{approval=JSON.parse(fs.readFileSync(approvalFile,'utf8'))}catch{throw {code:'APPROVAL_FILE_INVALID'}}
 const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;if(!approval||typeof approval.domain!=='string'||!uuid.test(approval.workspaceId||'')||!uuid.test(approval.originalProviderId||'')||!uuid.test(approval.incorrectProviderId||''))throw {code:'APPROVAL_FILE_INVALID'};
 domain=approval.domain.toLowerCase();incorrectId=approval.incorrectProviderId;originalId=approval.originalProviderId;
 const u=new URL(process.env.DATABASE_URL||'');if(!u.hostname.endsWith('.railway.internal')||u.pathname!='/railway'||process.env.CAMPAIGN_SENDING_SUSPENDED!=='true')throw {code:'PRODUCTION_TARGET_OR_HOLD_UNCONFIRMED'};
 const snapshot=await p.$transaction(async tx=>{await tx.$executeRawUnsafe('SET TRANSACTION READ ONLY');await tx.$executeRawUnsafe("SET LOCAL statement_timeout='5000ms'");const [identity]=await tx.$queryRawUnsafe("SELECT current_database()='railway' AS matches,current_setting('transaction_read_only')='on' AS read_only");if(!identity.matches||!identity.read_only)throw {code:'DATABASE_IDENTITY_MISMATCH'};const d=await tx.sendingDomain.findUnique({where:{domain},}),b=await tx.managedSendingDomain.findUnique({where:{domain},select:{providerDomainId:true,updatedAt:true}});if(!d||!b||d.workspaceId!==approval.workspaceId||![incorrectId,originalId].includes(b.providerDomainId))throw {code:'BINDING_CHANGED'};return {d,b};},{timeout:10000,maxWait:5000});
 const key=process.env.CAMPAIGN_RESEND_MANAGEMENT_KEY||'';if(!/^re_[A-Za-z0-9_-]{10,200}$/.test(key))throw {code:'MANAGEMENT_KEY_UNAVAILABLE'};
 async function get(id){const r=await fetch('https://api.resend.com/domains/'+id,{method:'GET',redirect:'error',signal:AbortSignal.timeout(10000),headers:{Authorization:'Bearer '+key}});if(!r.ok)throw {code:'PROVIDER_READ_FAILED'};const d=await r.json();if(d.id!==id||d.name!==domain)throw {code:'PROVIDER_IDENTITY_CHANGED'};return d;}
 const evidenceStartedAt=Date.now();const original=await get(originalId);await new Promise(r=>setTimeout(r,1100));const incorrect=await get(incorrectId);
 if(approval.providerRegions&&(original.region!==approval.providerRegions.original||incorrect.region!==approval.providerRegions.incorrect))throw {code:'PROVIDER_REGION_CHANGED'};
 const records=publicDnsRecords(original.records);if(!records.length||records.some(r=>r.status!=='verified'))throw {code:'PROVIDER_AUTHENTICATION_NOT_VERIFIED'};
 const dns=new Resolver({timeout:2000,tries:1}),normal=s=>s.toLowerCase().replace(/\.$/,'');
 for(const r of records){const name=absoluteRecordName(normal(r.name),domain);let values,expected;if(r.type==='TXT'){values=(await dns.resolveTxt(name)).map(x=>x.join(''));expected=r.value;}else if(r.type==='CNAME'){values=(await dns.resolveCname(name)).map(normal);expected=normal(r.value);}else{values=(await dns.resolveMx(name)).map(x=>x.priority+' '+normal(x.exchange));expected=r.priority+' '+normal(r.value);}if(!values.includes(expected))throw {code:'PROVIDER_DNS_CHANGED'};}
 const owned=(await dnsTxt('_campaignos.'+domain)).some(txt=>hash(txt)===snapshot.d.challengeHash);
 const proof={domain,workspaceId:snapshot.d.workspaceId,challengeHash:snapshot.d.challengeHash,expectedUpdatedAt:snapshot.b.updatedAt.toISOString(),owned,providerDnsMatches:true,checkedAt:evidenceStartedAt,original,incorrect};
 const plan=createHash('sha256').update(JSON.stringify({domain,workspaceId:proof.workspaceId,challengeHash:proof.challengeHash,incorrectId,originalId,records,approval:{approvedBy:approval.approvedBy,ticket:approval.ticket,approvedAt:approval.approvedAt}})).digest('hex');
 if(apply&&approved!==plan)throw {code:'REVIEWED_PLAN_APPROVAL_REQUIRED'};
 const result=await reconcileManagedBinding(p,proof,apply,approval);
 console.log(JSON.stringify({passed:true,mode:apply?'APPLY':'READ_ONLY',sendingSuspended:true,plan,...result}));
})().catch(e=>{console.log(JSON.stringify({passed:false,errorCode:/^[A-Z0-9_]+$/.test(e.code||'')?e.code:'RECONCILIATION_SAFETY_CHECK_FAILED'}));process.exitCode=1}).finally(()=>p.$disconnect());
