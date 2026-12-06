// Sender authorization unit tests: pure rules with an in-memory transaction double.
// No database, network, provider or email.
const {test}=require('node:test'),assert=require('node:assert/strict');
const {senderAuthorizationIssues,reportShadowAuthorization,reportShadowResume,senderAuthorizationTelemetry,senderGrantsEnforced,normalizeSenderEmail,evaluateShadowAuthorization,shadowEvaluation,settleShadowEvaluations,effectiveMailboxType,personalOwnerConfirmed,sharedMailboxConfirmed}=require('../dist/sending/sender-authorization');
const {dispatchIssues}=require('../dist/sending/dispatch-readiness');

const W='11111111-1111-4111-8111-111111111111',S='22222222-2222-4222-8222-222222222222',A='33333333-3333-4333-8333-333333333333',B='44444444-4444-4444-8444-444444444444',R='55555555-5555-4555-8555-555555555555',J='66666666-6666-4666-8666-666666666666';
// Default sender: classified SHARED for its current address and confirmed as shared after classification.
const sharedSender=(o={})=>({id:S,workspaceId:W,email:'Sales@Example.test',mailboxType:'SHARED',assignedUserId:null,classifiedEmail:'sales@example.test',ownerConfirmedByUserId:null,ownerConfirmedEmail:'sales@example.test',...o});
const senderLookup=(senders)=>({findFirst:async({where})=>senders.find(x=>x.id===where.id&&x.workspaceId===where.workspaceId)||null});
function tx({grants=[],google=null,senders=[sharedSender()]}={}){return{
  senderAddress:senderLookup(senders),
  senderGrant:{findFirst:async({where})=>{const g=grants.find(g=>g.workspaceId===where.workspaceId&&g.senderAddressId===where.senderAddressId&&g.userId===where.userId&&g.revokedAt===null);return g?{kind:g.kind,senderEmail:g.senderEmail,membership:{user:g.user}}:null;}},
  googleEmailConnection:{findFirst:async({where})=>google&&google.workspaceId===where.workspaceId&&google.relayId===where.relayId?{connectedByUserId:google.connectedByUserId}:null},
};}
const job=(o={})=>({id:J,workspaceId:W,campaignId:J,senderId:S,relayId:R,actorUserId:A,mode:'SMTP',sender:{email:'Sales@Example.test'},...o});
const grant=(o={})=>({workspaceId:W,senderAddressId:S,userId:A,kind:'SHARED',senderEmail:'sales@example.test',revokedAt:null,user:{email:'a@example.test',emailVerifiedAt:new Date()},...o});

test('enforcement is on by default; only an explicit non-production "false" selects shadow mode (Phase 7C)',()=>{
  assert.equal(senderGrantsEnforced({}),true);assert.equal(senderGrantsEnforced({SENDER_GRANTS_ENFORCED:'true'}),true);assert.equal(senderGrantsEnforced({SENDER_GRANTS_ENFORCED:'TRUE'}),true);assert.equal(senderGrantsEnforced({SENDER_GRANTS_ENFORCED:'FALSE'}),true);assert.equal(senderGrantsEnforced({SENDER_GRANTS_ENFORCED:''}),true);
  assert.equal(senderGrantsEnforced({SENDER_GRANTS_ENFORCED:'false'}),false);
  // Production always enforces, even if the variable is set to false.
  assert.equal(senderGrantsEnforced({NODE_ENV:'production',SENDER_GRANTS_ENFORCED:'false'}),true);assert.equal(senderGrantsEnforced({NODE_ENV:'production'}),true);
  assert.equal(normalizeSenderEmail('  Sales@Example.TEST '),'sales@example.test');
});

test('an active grant for this actor and sender authorizes external modes; local capture never needs one',async()=>{
  assert.deepEqual(await senderAuthorizationIssues(tx({grants:[grant()]}),job()),[]);
  assert.deepEqual(await senderAuthorizationIssues(tx({grants:[grant()]}),job({mode:'RESEND'})),[]);
  assert.deepEqual(await senderAuthorizationIssues(tx(),job({mode:'CAPTURE'})),[]);
});

test('missing, revoked, other-user, other-sender and other-workspace grants never authorize',async()=>{
  const blocked=['SENDER_NOT_AUTHORIZED_FOR_ACTOR'];
  assert.deepEqual(await senderAuthorizationIssues(tx(),job()),blocked);
  assert.deepEqual(await senderAuthorizationIssues(tx({grants:[grant({revokedAt:new Date()})]}),job()),blocked);
  assert.deepEqual(await senderAuthorizationIssues(tx({grants:[grant({userId:B})]}),job()),blocked);
  assert.deepEqual(await senderAuthorizationIssues(tx({grants:[grant({senderAddressId:R})]}),job()),blocked);
  assert.deepEqual(await senderAuthorizationIssues(tx({grants:[grant({workspaceId:B})]}),job()),blocked);
});

test('a grant is bound to the sender address it was issued for',async()=>{
  assert.deepEqual(await senderAuthorizationIssues(tx({grants:[grant({senderEmail:'old@example.test'})]}),job()),['SENDER_NOT_AUTHORIZED_FOR_ACTOR']);
});

// ---- Phase 3A: explicit personal/shared classification ----
const PERSONAL_ADDRESS='jane.sales@example.test';
const personalSender=(o={})=>sharedSender({email:PERSONAL_ADDRESS,mailboxType:'PERSONAL',assignedUserId:A,classifiedEmail:PERSONAL_ADDRESS,ownerConfirmedByUserId:A,ownerConfirmedEmail:PERSONAL_ADDRESS,...o});
const personalGrant=(o={})=>grant({kind:'PERSONAL',senderEmail:PERSONAL_ADDRESS,user:{email:'jane@login.example.test',emailVerifiedAt:new Date()},...o});
const pj=(o={})=>job({sender:{email:PERSONAL_ADDRESS},...o});
const blocked=['SENDER_NOT_AUTHORIZED_FOR_ACTOR'],unclassified=['SENDER_CLASSIFICATION_REQUIRED','SENDER_NOT_AUTHORIZED_FOR_ACTOR'];

test('a personal mailbox whose address differs from the login email authorizes only its assigned, confirming member',async()=>{
  assert.deepEqual(await senderAuthorizationIssues(tx({senders:[personalSender()],grants:[personalGrant()]}),pj()),[],'login email is irrelevant; assignment and owner confirmation decide');
  assert.deepEqual(await senderAuthorizationIssues(tx({senders:[personalSender({ownerConfirmedByUserId:null,ownerConfirmedEmail:null})],grants:[personalGrant()]}),pj()),blocked,'not yet confirmed by the member');
  assert.deepEqual(await senderAuthorizationIssues(tx({senders:[personalSender({ownerConfirmedByUserId:B})],grants:[personalGrant()]}),pj()),blocked,'confirmed by someone else');
  assert.deepEqual(await senderAuthorizationIssues(tx({senders:[personalSender({ownerConfirmedEmail:'old@example.test'})],grants:[personalGrant()]}),pj()),blocked,'confirmed for a previous address');
  assert.deepEqual(await senderAuthorizationIssues(tx({senders:[personalSender({assignedUserId:B,ownerConfirmedByUserId:B})],grants:[personalGrant()]}),pj()),blocked,'assigned to another member');
  assert.deepEqual(await senderAuthorizationIssues(tx({senders:[personalSender()],grants:[personalGrant({userId:B})]}),pj({actorUserId:B})),blocked,'another employee with a grant row');
  assert.deepEqual(await senderAuthorizationIssues(tx({senders:[personalSender()],grants:[personalGrant({kind:'SHARED'})]}),pj()),blocked,'a SHARED grant never opens a personal mailbox');
});

test('a shared mailbox needs a SHARED grant and a confirmation made after it was classified as shared',async()=>{
  assert.deepEqual(await senderAuthorizationIssues(tx({grants:[grant()]}),job()),[]);
  assert.deepEqual(await senderAuthorizationIssues(tx({grants:[grant(),grant({userId:B})]}),job({actorUserId:B})),[],'several members can hold grants for one shared sender');
  assert.deepEqual(await senderAuthorizationIssues(tx({senders:[sharedSender({ownerConfirmedEmail:null})],grants:[grant()]}),job()),blocked,'reclassified as shared but not confirmed by the mailbox holder');
  assert.deepEqual(await senderAuthorizationIssues(tx({senders:[sharedSender({ownerConfirmedByUserId:A})],grants:[grant()]}),job()),blocked,'a personal owner confirmation never counts as shared confirmation');
  assert.deepEqual(await senderAuthorizationIssues(tx({grants:[grant({kind:'PERSONAL'})]}),job()),blocked,'a PERSONAL grant never opens a shared mailbox');
});

test('legacy, stale or malformed classifications are never authorized, even with a grant',async()=>{
  const cases={legacy:{mailboxType:null,classifiedEmail:null,ownerConfirmedEmail:null},renamed:{classifiedEmail:'old@example.test'},unknownType:{mailboxType:'ROOT'},personalWithoutAssignee:{mailboxType:'PERSONAL',assignedUserId:null}};
  for(const [name,o] of Object.entries(cases))assert.deepEqual(await senderAuthorizationIssues(tx({senders:[sharedSender(o)],grants:[grant()]}),job()),unclassified,name);
  assert.deepEqual(await senderAuthorizationIssues(tx({senders:[sharedSender({workspaceId:B})],grants:[grant()]}),job()),unclassified,'a sender in another workspace is never found');
  assert.deepEqual(await senderAuthorizationIssues(tx({grants:[grant()]}),job({sender:{email:'changed@example.test'}})),unclassified,'job address no longer matches the sender');
});

test('classification helpers',()=>{
  assert.equal(effectiveMailboxType(null),null);assert.equal(effectiveMailboxType(sharedSender()),'SHARED');assert.equal(effectiveMailboxType(personalSender()),'PERSONAL');
  assert.equal(effectiveMailboxType(sharedSender({classifiedEmail:'SALES@example.test'})),null,'classifiedEmail is stored normalized and compared exactly');
  assert.equal(personalOwnerConfirmed(personalSender(),A),true);assert.equal(personalOwnerConfirmed(personalSender(),B),false);assert.equal(personalOwnerConfirmed(sharedSender(),A),false);
  assert.equal(sharedMailboxConfirmed(sharedSender()),true);assert.equal(sharedMailboxConfirmed(personalSender()),false);
});

test('Gmail: only the connecting user may send; a sender grant cannot override that',async()=>{
  const google={workspaceId:W,relayId:R,connectedByUserId:A};
  assert.deepEqual(await senderAuthorizationIssues(tx({google}),job({mode:'GMAIL'})),[]);
  assert.deepEqual(await senderAuthorizationIssues(tx({google,grants:[grant({userId:B})]}),job({mode:'GMAIL',actorUserId:B})),['GOOGLE_CONNECTION_NOT_OWNED']);
  assert.deepEqual(await senderAuthorizationIssues(tx({google:{...google,workspaceId:B}}),job({mode:'GMAIL'})),['GOOGLE_CONNECTION_NOT_OWNED']);
  assert.deepEqual(await senderAuthorizationIssues(tx({google,grants:[grant({userId:B})]}),job({mode:'GMAIL',actorUserId:B})),['GOOGLE_CONNECTION_NOT_OWNED'],'a shared classification and grant cannot authorize a Gmail sender');
});

test('dispatch-start and readiness candidates (no senderId/campaignId) use the loaded sender record',async()=>{
  const candidate={workspaceId:W,campaign:{id:J},relayId:R,actorUserId:A,mode:'SMTP',sender:{id:S,email:'sales@example.test'}};
  assert.deepEqual(await senderAuthorizationIssues(tx({grants:[grant()]}),candidate),[]);
  assert.deepEqual(await senderAuthorizationIssues(tx(),candidate),['SENDER_NOT_AUTHORIZED_FOR_ACTOR']);
});

test('shadow telemetry is identifiers-only, allow-listed and throttled',()=>{
  const lines=[],write=senderAuthorizationTelemetry.write;senderAuthorizationTelemetry.write=e=>lines.push(e);senderAuthorizationTelemetry.seen.clear();
  try{
    const j=job({sender:{email:'secret-person@example.test'}});
    assert.equal(reportShadowAuthorization(j,['SENDER_NOT_AUTHORIZED_FOR_ACTOR','UNEXPECTED_CODE'],1000),true);
    assert.equal(reportShadowAuthorization(j,['SENDER_NOT_AUTHORIZED_FOR_ACTOR','UNEXPECTED_CODE'],2000),false,'repeat within the interval is suppressed');
    assert.equal(reportShadowAuthorization(j,['SENDER_NOT_AUTHORIZED_FOR_ACTOR','UNEXPECTED_CODE'],1000+senderAuthorizationTelemetry.intervalMs),true);
    assert.equal(lines.length,2);const e=lines[0];
    assert.deepEqual(Object.keys(e).sort(),['actorUserId','campaignId','context','event','issues','jobId','mode','outcome','senderId','workspaceId'].sort());
    assert.equal(e.event,'SENDER_AUTHORIZATION_SHADOW');assert.equal(e.outcome,'WOULD_BLOCK');assert.deepEqual(e.issues,['SENDER_NOT_AUTHORIZED_FOR_ACTOR']);assert.equal(e.context,'JOB');
    assert.doesNotMatch(JSON.stringify(lines),/@|secret-person/);
    reportShadowAuthorization(job({workspaceId:'not-a-uuid',actorUserId:'x@y.z'}),['GOOGLE_CONNECTION_NOT_OWNED'],5000);
    assert.equal(lines[2].workspaceId,undefined);assert.equal(lines[2].actorUserId,undefined);
    senderAuthorizationTelemetry.write=()=>{throw Error('sink down');};assert.equal(reportShadowAuthorization(job({id:B}),['GOOGLE_CONNECTION_NOT_OWNED'],9000),false,'telemetry failure never throws');
  }finally{senderAuthorizationTelemetry.write=write;senderAuthorizationTelemetry.seen.clear();}
});

test('new dispatch codes have actionable guidance',()=>{
  const [a,b,c]=dispatchIssues(['SENDER_NOT_AUTHORIZED_FOR_ACTOR','GOOGLE_CONNECTION_NOT_OWNED','SENDER_CLASSIFICATION_REQUIRED']);
  assert.match(a.message,/Owner or Admin to grant you access/);assert.match(b.message,/Only the person who connected this Google account/);assert.match(c.message,/classified as a personal or shared mailbox/);
});

// ---- Phase 2.1 hardening ----
function capture(){const lines=[],write=senderAuthorizationTelemetry.write;senderAuthorizationTelemetry.write=e=>lines.push(e);senderAuthorizationTelemetry.seen.clear();shadowEvaluation.evaluatedAt.clear();return {lines,restore(){senderAuthorizationTelemetry.write=write;senderAuthorizationTelemetry.seen.clear();shadowEvaluation.evaluatedAt.clear();}};}

test('L2: every mode except local CAPTURE requires sender authorization, including future providers',async()=>{
  for(const mode of ['SMTP','RESEND','FUTURE_PROVIDER','',undefined])assert.deepEqual(await senderAuthorizationIssues(tx(),job({mode})),['SENDER_NOT_AUTHORIZED_FOR_ACTOR'],String(mode));
  assert.deepEqual(await senderAuthorizationIssues(tx({grants:[grant()]}),job({mode:'FUTURE_PROVIDER'})),[]);
  assert.deepEqual(await senderAuthorizationIssues(tx(),job({mode:'CAPTURE'})),[]);
});

test('M1: shadow evaluation contains lookup failures (missing table and generic errors) and logs only an error class',async()=>{
  const c=capture();
  try{
    const missing={senderGrant:{findFirst:async()=>{const e=new Error('The table `public.SenderGrant` does not exist for secret-person@example.test');e.code='P2021';throw e;}},googleEmailConnection:{findFirst:async()=>null},senderAddress:senderLookup([sharedSender({email:'secret-person@example.test',classifiedEmail:'secret-person@example.test',ownerConfirmedEmail:'secret-person@example.test'})])};
    const run=evaluateShadowAuthorization(missing,job({sender:{email:'secret-person@example.test'}}));
    assert.ok(run instanceof Promise);await assert.doesNotReject(run);
    const generic={senderGrant:{findFirst:async()=>{throw new TypeError('connection reset by peer 10.0.0.5');}},googleEmailConnection:{findFirst:async()=>null},senderAddress:senderLookup([sharedSender()])};
    await assert.doesNotReject(evaluateShadowAuthorization(generic,job({id:B})));
    const syncThrow={get senderGrant(){throw new Error('client destroyed');},googleEmailConnection:{findFirst:async()=>null},senderAddress:senderLookup([sharedSender()])};
    await assert.doesNotReject(evaluateShadowAuthorization(syncThrow,job({id:S})));
    assert.deepEqual(c.lines.map(l=>[l.outcome,l.errorClass]),[['SHADOW_EVALUATION_FAILED','P2021'],['SHADOW_EVALUATION_FAILED','UNCLASSIFIED'],['SHADOW_EVALUATION_FAILED','UNCLASSIFIED']]);
    assert.doesNotMatch(JSON.stringify(c.lines),/@|does not exist|10\.0\.0\.5|destroyed|secret/);
    assert.deepEqual(Object.keys(c.lines[0]).sort(),['actorUserId','campaignId','context','errorClass','event','jobId','mode','outcome','senderId','workspaceId'].sort());
  }finally{c.restore();}
});

test('M1: shadow evaluation is throttled per job, reports would-block, stays silent when authorized and can be settled',async()=>{
  const c=capture();
  try{
    let lookups=0;const counting={senderGrant:{findFirst:async()=>{lookups++;return null;}},googleEmailConnection:{findFirst:async()=>null},senderAddress:senderLookup([sharedSender()])};
    await evaluateShadowAuthorization(counting,job(),1000);assert.equal(evaluateShadowAuthorization(counting,job(),1000+shadowEvaluation.intervalMs-1),undefined);
    assert.equal(lookups,1);assert.equal(c.lines.length,1);assert.equal(c.lines[0].outcome,'WOULD_BLOCK');
    await evaluateShadowAuthorization(counting,job(),1000+shadowEvaluation.intervalMs);assert.equal(lookups,2);
    await evaluateShadowAuthorization(tx({grants:[grant()]}),job({id:S}));assert.equal(c.lines.length,1,'authorized: no report');
    let release;const slow={senderGrant:{findFirst:()=>new Promise(r=>{release=()=>r(null);})},googleEmailConnection:{findFirst:async()=>null},senderAddress:senderLookup([sharedSender()])};
    evaluateShadowAuthorization(slow,job({id:R}));assert.equal(shadowEvaluation.pending.size,1);let settled=false;const done=settleShadowEvaluations().then(()=>settled=true);
    await new Promise(r=>setTimeout(r,10));assert.equal(settled,false);release();await done;assert.equal(shadowEvaluation.pending.size,0);
  }finally{c.restore();}
});

test('M2: shadow resume telemetry names the resuming user by id only',()=>{
  const c=capture();
  try{assert.equal(reportShadowResume(job(),B),true);assert.equal(reportShadowResume(job(),B),false,'throttled');const e=c.lines[0];
    assert.deepEqual({outcome:e.outcome,issues:e.issues,context:e.context,resumingUserId:e.resumingUserId,actorUserId:e.actorUserId},{outcome:'WOULD_BLOCK',issues:['RESUME_NOT_AUTHORIZED'],context:'RESUME',resumingUserId:B,actorUserId:A});
    reportShadowResume(job({id:B}),'not-a-uuid@example.test');assert.equal(c.lines[1].resumingUserId,undefined);assert.doesNotMatch(JSON.stringify(c.lines),/@/);
  }finally{c.restore();}
});
