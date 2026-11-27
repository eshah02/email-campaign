// Sender authorization unit tests: pure rules with an in-memory transaction double.
// No database, network, provider or email.
const {test}=require('node:test'),assert=require('node:assert/strict');
const {senderAuthorizationIssues,reportShadowAuthorization,senderAuthorizationTelemetry,senderGrantsEnforced,normalizeSenderEmail}=require('../dist/sending/sender-authorization');
const {dispatchIssues}=require('../dist/sending/dispatch-readiness');

const W='11111111-1111-4111-8111-111111111111',S='22222222-2222-4222-8222-222222222222',A='33333333-3333-4333-8333-333333333333',B='44444444-4444-4444-8444-444444444444',R='55555555-5555-4555-8555-555555555555',J='66666666-6666-4666-8666-666666666666';
function tx({grants=[],google=null}={}){return{
  senderGrant:{findFirst:async({where})=>{const g=grants.find(g=>g.workspaceId===where.workspaceId&&g.senderAddressId===where.senderAddressId&&g.userId===where.userId&&g.revokedAt===null);return g?{kind:g.kind,senderEmail:g.senderEmail,membership:{user:g.user}}:null;}},
  googleEmailConnection:{findFirst:async({where})=>google&&google.workspaceId===where.workspaceId&&google.relayId===where.relayId?{connectedByUserId:google.connectedByUserId}:null},
};}
const job=(o={})=>({id:J,workspaceId:W,campaignId:J,senderId:S,relayId:R,actorUserId:A,mode:'SMTP',sender:{email:'Sales@Example.test'},...o});
const grant=(o={})=>({workspaceId:W,senderAddressId:S,userId:A,kind:'SHARED',senderEmail:'sales@example.test',revokedAt:null,user:{email:'a@example.test',emailVerifiedAt:new Date()},...o});

test('enforcement is off unless SENDER_GRANTS_ENFORCED is exactly "true"',()=>{
  assert.equal(senderGrantsEnforced({}),false);assert.equal(senderGrantsEnforced({SENDER_GRANTS_ENFORCED:'false'}),false);assert.equal(senderGrantsEnforced({SENDER_GRANTS_ENFORCED:'TRUE'}),false);assert.equal(senderGrantsEnforced({SENDER_GRANTS_ENFORCED:'true'}),true);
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

test('PERSONAL grants require the actor to still own the address with a verified account email',async()=>{
  const personal=o=>grant({kind:'PERSONAL',senderEmail:'jane@example.test',user:{email:'jane@example.test',emailVerifiedAt:new Date()},...o});
  const j=job({sender:{email:'jane@example.test'}});
  assert.deepEqual(await senderAuthorizationIssues(tx({grants:[personal()]}),j),[]);
  assert.deepEqual(await senderAuthorizationIssues(tx({grants:[personal({user:{email:'jane@example.test',emailVerifiedAt:null}})]}),j),['SENDER_NOT_AUTHORIZED_FOR_ACTOR']);
  assert.deepEqual(await senderAuthorizationIssues(tx({grants:[personal({user:{email:'renamed@example.test',emailVerifiedAt:new Date()}})]}),j),['SENDER_NOT_AUTHORIZED_FOR_ACTOR']);
});

test('Gmail: only the connecting user may send; a sender grant cannot override that',async()=>{
  const google={workspaceId:W,relayId:R,connectedByUserId:A};
  assert.deepEqual(await senderAuthorizationIssues(tx({google}),job({mode:'GMAIL'})),[]);
  assert.deepEqual(await senderAuthorizationIssues(tx({google,grants:[grant({userId:B})]}),job({mode:'GMAIL',actorUserId:B})),['GOOGLE_CONNECTION_NOT_OWNED']);
  assert.deepEqual(await senderAuthorizationIssues(tx({google:{...google,workspaceId:B}}),job({mode:'GMAIL'})),['GOOGLE_CONNECTION_NOT_OWNED','SENDER_NOT_AUTHORIZED_FOR_ACTOR']);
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
  const [a,b]=dispatchIssues(['SENDER_NOT_AUTHORIZED_FOR_ACTOR','GOOGLE_CONNECTION_NOT_OWNED']);
  assert.match(a.message,/Owner or Admin to grant you access/);assert.match(b.message,/Only the person who connected this Google account/);
});
