const {test}=require('node:test');const assert=require('node:assert/strict');
const {parseAddress,publicAddress,queryDomain,DomainLists,classify}=require('../dist/verification/verification-core');
const {replyEvidence,smtpConfiguration,resolvePublicHost}=require('../dist/verification/smtp');
const lists=new DomainLists({version:'test',domains:['disposable.test'],exclusions:[]});
const mx={domainExists:true,mxFound:true,nullMx:false,mx:[{exchange:'mx.example.test',priority:10}],fallback:false,ttl:300};
test('verification normalization preserves local-part case and uses IDNA domains',()=>{
  assert.equal(parseAddress(' User+Tag@BÜCHER.de ').email,'User+Tag@xn--bcher-kva.de');
  assert.notEqual(parseAddress('User@example.test').email,parseAddress('user@example.test').email);
  for(const email of ['a..b@example.test','a@localhost','a@example..com','a@-example.com','a@127.0.0.1','a\r\nRCPT TO:<victim@example.test>','Display <a@example.test>'])assert.equal(parseAddress(email).valid,false,email);
  assert.equal(parseAddress('"quoted local"@example.test').valid,true);
  assert.equal(classify(parseAddress('δοκιμή@example.test'),undefined,lists).status,'UNKNOWN');
});
test('DNS handles sorted MX, Null MX, NXDOMAIN and implicit A routing',async()=>{
  const error=code=>Promise.reject(Object.assign(new Error(code),{code}));
  assert.deepEqual((await queryDomain('example.test',50,{resolveMx:async()=>[{exchange:'b.test',priority:20},{exchange:'a.test',priority:10}]})).mx.map(m=>m.exchange),['a.test','b.test']);
  assert.equal((await queryDomain('example.test',50,{resolveMx:async()=>[{exchange:'',priority:0}]})).nullMx,true);
  assert.equal((await queryDomain('example.test',50,{resolveMx:()=>error('ENOTFOUND')})).error,'NXDOMAIN');
  const fallback=await queryDomain('example.test',50,{resolveMx:()=>error('ENODATA'),resolve4:async()=>[{address:'8.8.8.8',ttl:30}],resolve6:()=>error('ENODATA')});assert.equal(fallback.fallback,true);assert.equal(fallback.ttl,30);
});
test('DNS timeout and SERVFAIL remain inconclusive and resolver is cancelled',async()=>{
  let cancelled=false;const timeout=await queryDomain('example.test',10,{resolveMx:()=>new Promise(()=>{}),cancel:()=>cancelled=true});assert.equal(timeout.error,'DNS_TIMEOUT');assert.equal(cancelled,true);
  const failure=await queryDomain('example.test',50,{resolveMx:async()=>{throw Object.assign(new Error(),{code:'ESERVFAIL'});}});assert.equal(failure.domainExists,null);
  assert.equal(failure.ttl,1,'transient DNS cache must expire before the earliest retry');
  assert.equal(classify(parseAddress('a@example.test'),failure,lists).status,'UNKNOWN');
});
test('disposable exact matching, exclusions, and role signals avoid invalidity claims',()=>{
  assert.equal(lists.disposable('disposable.test'),true);assert.equal(lists.disposable('not-disposable.test'),false);assert.equal(lists.disposable('sub.disposable.test'),false);
  assert.equal(new DomainLists({version:'test',domains:['company.test'],exclusions:['company.test']}).disposable('company.test'),false);
  assert.equal(classify(parseAddress('support@example.test'),mx,lists).status,'RISKY');assert.equal(classify(parseAddress('a@disposable.test'),mx,lists).status,'RISKY');
});
test('SMTP codes are classified conservatively and catch-all is never inferred',()=>{
  const evidence=(code,text)=>replyEvidence({code,lines:[text],enhanced:text.match(/\b[245]\.\d\.\d\b/)?.[0]},'rcpt');
  const accepted=evidence(250,'2.1.5 OK');assert.equal(accepted.smtpState,'ACCEPTED');
  assert.equal(evidence(450,'4.2.0 Busy').retryable,true);assert.equal(evidence(252,'Cannot verify').smtpState,'UNKNOWN');
  assert.equal(evidence(550,'5.1.1 No such recipient').smtpState,'REJECTED');assert.equal(evidence(550,'5.7.1 Policy blocked').smtpState,'POLICY_BLOCKED');assert.equal(evidence(550,'Rejected').smtpState,'UNKNOWN');
  assert.equal(classify(parseAddress('a@example.test'),mx,lists,accepted).status,'UNKNOWN');
  assert.equal(classify(parseAddress('a@example.test'),mx,lists,accepted,'NO').status,'VALID');
  assert.equal(classify(parseAddress('a@example.test'),mx,lists,accepted,'YES').status,'RISKY');
  assert.equal(classify(parseAddress('a@example.test'),{...mx,nullMx:true},lists).status,'INVALID');
});
test('SSRF guards reject private/reserved IPv4, mapped IPv4 and non-global IPv6',()=>{
  for(const ip of ['127.0.0.1','10.1.2.3','169.254.169.254','172.16.1.1','192.168.1.1','100.64.0.1','198.18.0.1','192.0.2.1','::1','::ffff:127.0.0.1','::ffff:7f00:1','fc00::1','fe80::1','2001:0db8::1','2002:7f00:1::'])assert.equal(publicAddress(ip),false,ip);
  for(const ip of ['8.8.8.8','1.1.1.1','2606:4700:4700::1111'])assert.equal(publicAddress(ip),true,ip);
});
test('SMTP master switch is off by default and incomplete identities cannot enable it',()=>{
  const previous=process.env.VERIFY_SMTP_ENABLED;delete process.env.VERIFY_SMTP_ENABLED;assert.equal(smtpConfiguration().enabled,false);process.env.VERIFY_SMTP_ENABLED='true';assert.equal(smtpConfiguration().enabled,false);if(previous===undefined)delete process.env.VERIFY_SMTP_ENABLED;else process.env.VERIFY_SMTP_ENABLED=previous;
});
test('SMTP DNS pinning rejects mixed public/private answers before connecting',async()=>{
  await assert.rejects(()=>resolvePublicHost('mx.example.test',50,{resolve4:async()=>['8.8.8.8','127.0.0.1'],resolve6:async()=>[]}),/UNSAFE_TARGET/);
  assert.equal(await resolvePublicHost('mx.example.test',50,{resolve4:async()=>['8.8.8.8'],resolve6:async()=>[]}), '8.8.8.8');
});
