// Campaign Genz branding of account emails. Mocked provider (fetcher) and in-memory database only;
// no network, no real email. Branding must not change tokens, links, sender or idempotency keys.
const {test}=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const {memoryDatabase}=require('./auth-memory.cjs');
const {TransactionalEmail,authEmailSubjects}=require('../dist/auth/transactional-email');
const {AuthService}=require('../dist/auth/auth.service');
const c=require('../dist/auth/crypto'),sealed=require('../dist/auth/security-settings');
const OLD=/campaign\s*os/i,FROM='security@notify.example.test';
async function settings(action){const saved={...process.env};try{Object.assign(process.env,{NODE_ENV:'test',APP_ORIGIN:'https://app.example.test',AUTH_SECURITY_EXTENSIONS_ENABLED:'true',AUTH_EMAIL_MODE:'resend',AUTH_EMAIL_DELIVERY_ENABLED:'true',AUTH_EMAIL_API_KEY:'synthetic-not-a-provider-key',AUTH_EMAIL_FROM:FROM,AUTH_EMAIL_KEYS:JSON.stringify({test:crypto.randomBytes(32).toString('base64')}),AUTH_EMAIL_ACTIVE_KEY_ID:'test',AUTH_MFA_KEYS:JSON.stringify({test:crypto.randomBytes(32).toString('base64')}),AUTH_MFA_ACTIVE_KEY_ID:'test',JWT_SECRET:crypto.randomBytes(40).toString('hex')});await action();}finally{for(const key of Object.keys(process.env))if(!(key in saved))delete process.env[key];Object.assign(process.env,saved);}}
const req={headers:{},ip:'127.0.0.1',socket:{}};
async function setup({verified}){
 const db=memoryDatabase(),user=await db.user.create({data:{email:'synthetic@example.test',passwordHash:await c.hashPassword('Original fixture passphrase'),emailVerifiedAt:verified?new Date():null}});
 const mail=new TransactionalEmail(db),auth=new AuthService(db,mail),sent=[];
 mail.fetcher=async(url,options)=>{assert.equal(url,'https://api.resend.com/emails');sent.push({key:options.headers['Idempotency-Key'],body:JSON.parse(options.body)});return Response.json({id:'mock-'+sent.length});};
 return {db,user,mail,auth,sent};
}
const due=db=>{for(const row of db.rows('authMail'))row.nextAttemptAt=new Date(0);};
function expectBranded(body,subject){
 assert.equal(body.subject,subject);assert.doesNotMatch(body.subject,OLD);assert.doesNotMatch(body.text,OLD);
 assert.match(body.text,/Campaign Genz/);assert.match(body.text,/\n\n— Campaign Genz$/);
 assert.equal(body.from,FROM);assert.equal(body.html,undefined); // plain-text only, as before
 assert.deepEqual(Object.keys(body).sort(),['from','subject','text','to']);
}

test('subjects use consistent Campaign Genz capitalization',()=>{
 assert.deepEqual({...authEmailSubjects},{VERIFY:'Verify your Campaign Genz email',RESET:'Reset your Campaign Genz password',SECURITY:'Campaign Genz account security changed',INVITE:'Your Campaign Genz workspace invitation'});
});

test('registration verification email is branded and its link still verifies the account',()=>settings(async()=>{
 const {db,user,mail,auth,sent}=await setup({verified:false});
 await mail.enqueue(db,user.id,'VERIFY'); // the exact call signup() makes inside its transaction
 await mail.tick();assert.equal(sent.length,1);const [{key,body}]=sent;
 expectBranded(body,'Verify your Campaign Genz email');assert.deepEqual(body.to,['synthetic@example.test']);
 assert.match(body.text,/^Verify your Campaign Genz email within 23 hours:\nhttps:\/\/app\.example\.test\/auth\/verify-email#token=[\w-]{43}\n\nIf you did not request this, ignore this message\. Never share this link\.\n\n— Campaign Genz$/);
 const job=db.rows('authMail')[0];assert.equal(key,'campaignos-auth/'+job.id);assert.equal(job.state,'DONE');
 const raw=body.text.match(/#token=([\w-]{43})/)[1],token=db.rows('authToken')[0];
 assert.equal(c.digest(raw),token.tokenHash);assert.equal(token.purpose,'VERIFY');
 const ttl=token.expiresAt-job.createdAt;assert.ok(ttl<=23*3600000&&ttl>23*3600000-60000);
 await auth.consumeToken(req,{token:raw},'VERIFY');assert.ok(db.rows('user')[0].emailVerifiedAt instanceof Date);assert.ok(token.consumedAt instanceof Date);
}));

test('resend verification uses the same branding, keeps earlier links valid and is skipped once verified',()=>settings(async()=>{
 const {db,user,mail,auth,sent}=await setup({verified:false});
 await mail.enqueue(db,user.id,'VERIFY');await mail.tick();
 await auth.requestEmail(req,'synthetic@example.test','VERIFY');await mail.tick();
 assert.equal(sent.length,2);for(const s of sent)expectBranded(s.body,'Verify your Campaign Genz email');
 assert.notEqual(sent[0].key,sent[1].key);const [first,second]=db.rows('authToken');assert.equal(db.rows('authToken').length,2);
 assert.equal(first.consumedAt,null);assert.notEqual(first.tokenHash,second.tokenHash);
 const firstRaw=sent[0].body.text.match(/#token=([\w-]{43})/)[1];await auth.consumeToken(req,{token:firstRaw},'VERIFY');
 await auth.requestEmail(req,'synthetic@example.test','VERIFY');assert.equal(db.rows('authMail').length,2); // verified: nothing new queued
}));

test('password reset email is branded; link, 30-minute expiry and reset behaviour unchanged',()=>settings(async()=>{
 const {db,mail,auth,sent}=await setup({verified:true});
 await auth.requestEmail(req,'synthetic@example.test','RESET');await mail.tick();
 assert.equal(sent.length,1);const {body}=sent[0];expectBranded(body,'Reset your Campaign Genz password');
 assert.match(body.text,/^Reset your Campaign Genz password within 30 minutes:\nhttps:\/\/app\.example\.test\/auth\/reset-password#token=[\w-]{43}\n\nIf you did not request this, ignore this message\. Never share this link\.\n\n— Campaign Genz$/);
 const token=db.rows('authToken')[0];assert.equal(token.purpose,'RESET');
 const ttl=token.expiresAt-Date.now();assert.ok(ttl<=1800000&&ttl>1800000-60000,'reset links still expire 30 minutes after preparation');
 const raw=body.text.match(/#token=([\w-]{43})/)[1];assert.equal(c.digest(raw),token.tokenHash);
 const before=db.rows('user')[0].authVersion;await auth.consumeToken(req,{token:raw,password:'A brand new fixture passphrase'},'RESET');
 assert.equal(db.rows('user')[0].authVersion,before+1);
 await assert.rejects(auth.consumeToken(req,{token:raw,password:'Another new fixture passphrase'},'RESET'),e=>e.getStatus()===400); // single use
 due(db);await mail.tick();const security=sent.find(s=>s.body.subject!=='Reset your Campaign Genz password');
 if(security)expectBranded(security.body,'Campaign Genz account security changed');
}));

test('security notice and workspace invitation are branded; retries resend the identical payload',()=>settings(async()=>{
 const {db,user,mail,sent}=await setup({verified:true});let fail=true;const base=mail.fetcher;
 mail.fetcher=async(u,o)=>{if(fail){fail=false;throw Error('network');}return base(u,o);};
 await mail.enqueue(db,user.id,'SECURITY');await mail.tick();due(db);await mail.tick();
 assert.equal(sent.length,1);expectBranded(sent[0].body,'Campaign Genz account security changed');
 assert.equal(sent[0].body.text,'Your Campaign Genz password, authenticator or account sessions were changed. If this was not you, recover your account or contact your service administrator. Campaign Genz will never ask for your password by email.\n\n— Campaign Genz');
 const job=await mail.enqueueInvitation(db,user.id,'invitation-fixture','invitee@example.test','invite-code-fixture',new Date(Date.now()+7*86400000));
 const envelope=db.rows('authMailEnvelope').find(e=>e.jobId===job.id),payload=sealed.openMail(job.id,envelope.payloadCiphertext);
 expectBranded(payload.message,'Your Campaign Genz workspace invitation');assert.equal(payload.message.to,'invitee@example.test');assert.equal(payload.invitationId,'invitation-fixture');
 assert.match(payload.message.text,/^You have been invited to a Campaign Genz workspace\. Sign in or create your own account at https:\/\/app\.example\.test\. Open Workspaces and paste this invitation code:\ninvite-code-fixture\n\n/);
}));
