require('./local-qa-only.cjs');
require('reflect-metadata');
const {test}=require('node:test'),assert=require('node:assert/strict'),path=require('node:path'),{spawnSync}=require('node:child_process');
const {PrismaClient}=require('@prisma/client'),{NestFactory}=require('@nestjs/core');
test('production invitation delivery, encryption, retry and acceptance in isolated PostgreSQL',{timeout:240000},async t=>{
  const url=new URL(process.env.DATABASE_URL);assert.equal(url.hostname,'127.0.0.1');assert.match(url.pathname,/^\/campaignos_launch_\d{13}_[a-f0-9]{10}$/);
  const root=new PrismaClient(),schema='campaignos_invitation_'+Date.now();await root.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);await root.$disconnect();url.searchParams.set('schema',schema);process.env.DATABASE_URL=url.href;
  const migrated=spawnSync(process.execPath,[require.resolve('prisma/build/index.js'),'migrate','deploy'],{cwd:path.join(__dirname,'..'),env:process.env,encoding:'utf8',windowsHide:true});assert.equal(migrated.status,0,'Isolated QA migration failed');
  const {AppModule}=require('../dist/module'),{Database}=require('../dist/database'),{ApiErrors}=require('../dist/api-errors'),{AuthService}=require('../dist/auth/auth.service'),{TransactionalEmail}=require('../dist/auth/transactional-email'),{hashPassword,digest}=require('../dist/auth/crypto'),{openMail}=require('../dist/auth/security-settings');
  const previous={NODE_ENV:process.env.NODE_ENV,APP_ORIGIN:process.env.APP_ORIGIN};
  Object.assign(process.env,{NODE_ENV:'production',APP_ORIGIN:'https://app.example.test',AUTH_EMAIL_MODE:'resend',AUTH_EMAIL_DELIVERY_ENABLED:'true',AUTH_EMAIL_API_KEY:'synthetic-invitation-provider',AUTH_EMAIL_FROM:'security@example.test'});
  const app=await NestFactory.create(AppModule,{logger:false});app.setGlobalPrefix('api');app.useGlobalFilters(new ApiErrors());await app.listen(0,'127.0.0.1');
  const db=app.get(Database),auth=app.get(AuthService),mail=app.get(TransactionalEmail);await mail.onModuleDestroy();const base=await app.getUrl(),passwordHash=await hashPassword('Isolated invitation passphrase');
  const user=async email=>db.user.create({data:{email,passwordHash,emailVerifiedAt:new Date()}}),owner=await user('owner@example.test'),recipient=await user('recipient@example.test'),stranger=await user('stranger@example.test');
  const workspace=await db.workspace.create({data:{name:'Isolated invitations',slug:'invitation-'+Date.now(),members:{create:{userId:owner.id,role:'OWNER'}}}});
  const tokens=new Map();for(const u of [owner,recipient,stranger])tokens.set(u.id,await auth.issue(db,u,{headers:{}}));
  async function request(u,route,body){const r=await fetch(base+'/api'+route,{method:'POST',headers:{Origin:process.env.APP_ORIGIN,'Content-Type':'application/json',...(u?{Cookie:'saas_session='+tokens.get(u.id)}:{})},body:JSON.stringify(body)});return{status:r.status,data:await r.json()};}
  const route='/workspaces/'+workspace.id+'/invitations';let invitation,job,raw,prepared,key;const calls=[];
  mail.fetcher=async(_url,options)=>{calls.push({key:options.headers['Idempotency-Key'],body:JSON.parse(options.body)});throw Error('synthetic-ambiguous-timeout');};
  try{
    await t.test('only authorized workspace members can create an invitation',async()=>{assert.equal((await request(null,route,{})).status,401);assert.equal((await request(stranger,route,{email:recipient.email,role:'EDITOR'})).status,403);assert.equal(await db.invitation.count(),0);});
    await t.test('production response omits codes and commits an encrypted outbox atomically',async()=>{
      const r=await request(owner,route,{email:recipient.email,role:'EDITOR'});assert.equal(r.status,201);assert.equal(r.data.delivery,'queued');assert.equal('developmentInviteToken' in r.data,false);assert.equal('tokenHash' in r.data,false);
      invitation=await db.invitation.findUniqueOrThrow({where:{id:r.data.id}});job=await db.authMail.findFirstOrThrow({where:{kind:'INVITE'}});const envelope=await db.authMailEnvelope.findUniqueOrThrow({where:{jobId:job.id}});prepared=openMail(job.id,envelope.payloadCiphertext);raw=prepared.message.text.match(/\n([a-f0-9]{64})\n/)[1];assert.equal(digest(raw),invitation.tokenHash);assert.equal(prepared.message.to,recipient.email);assert.ok(!envelope.payloadCiphertext.includes(raw));assert.ok(!JSON.stringify(r.data).includes(raw));assert.match(prepared.message.text,/https:\/\/app\.example\.test/);
    });
    await t.test('ambiguous send retries preserve code and provider idempotency across concurrent workers',async()=>{
      await mail.tick();assert.equal(calls.length,1);assert.equal((await db.authMail.findUniqueOrThrow({where:{id:job.id}})).state,'PENDING');key=calls[0].key;
      await db.authMail.update({where:{id:job.id},data:{nextAttemptAt:new Date(0)}});const other=new TransactionalEmail(db);mail.fetcher=other.fetcher=async(_url,options)=>{calls.push({key:options.headers['Idempotency-Key'],body:JSON.parse(options.body)});return Response.json({id:'mock-provider-message'});};
      await Promise.all([mail.tick(),other.tick()]);assert.equal(calls.length,2);assert.equal(calls[1].key,key);assert.deepEqual(calls[1].body,calls[0].body);assert.equal((await db.authMail.findUniqueOrThrow({where:{id:job.id}})).state,'DONE');assert.equal(openMail(job.id,(await db.authMailEnvelope.findUniqueOrThrow({where:{jobId:job.id}})).payloadCiphertext).message.text,prepared.message.text);
    });
    await t.test('emailed code is bound to recipient and consumed once without changing permissions elsewhere',async()=>{
      assert.equal((await request(stranger,'/invitations/accept',{token:raw})).status,400);assert.equal((await request(recipient,'/invitations/accept',{token:raw})).status,201);assert.equal((await request(recipient,'/invitations/accept',{token:raw})).status,400);assert.equal((await db.membership.findUniqueOrThrow({where:{workspaceId_userId:{workspaceId:workspace.id,userId:recipient.id}}})).role,'EDITOR');assert.equal(await db.membership.count({where:{userId:stranger.id}}),0);
    });
    await t.test('failed encrypted enqueue rolls back invitation and job; API returns no exception details',async()=>{
      const before=await Promise.all([db.invitation.count(),db.authMail.count()]),enqueue=mail.enqueueInvitation;mail.enqueueInvitation=async function(...args){await enqueue.apply(this,args);throw Error('synthetic-private-enqueue-canary');};
      const r=await request(owner,route,{email:stranger.email,role:'ANALYST'});mail.enqueueInvitation=enqueue;assert.equal(r.status,500);assert.ok(!JSON.stringify(r.data).includes('synthetic-private'));assert.deepEqual(await Promise.all([db.invitation.count(),db.authMail.count()]),before);
    });
    await t.test('revoked inviter suppresses queued mail instead of exposing or regenerating its code',async()=>{
      const r=await request(owner,route,{email:stranger.email,role:'ANALYST'});assert.equal(r.status,201);await db.membership.update({where:{workspaceId_userId:{workspaceId:workspace.id,userId:owner.id}},data:{status:'SUSPENDED'}});const before=calls.length;await mail.tick();assert.equal(calls.length,before);assert.equal((await db.authMail.findFirstOrThrow({where:{kind:'INVITE',state:'EXPIRED'}})).state,'EXPIRED');
    });
  }finally{await app.close();for(const [k,v]of Object.entries(previous)){if(v===undefined)delete process.env[k];else process.env[k]=v;}}
});
