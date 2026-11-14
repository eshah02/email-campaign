const {test}=require('node:test');const assert=require('node:assert/strict');
const {HttpsDnsResolver}=require('../dist/verification/dns-transport');
const {queryDomain}=require('../dist/verification/verification-core');
test('HTTPS DNS parses MX TTL, Null MX and negative status codes with bounded responses',async()=>{
  const original=global.fetch;const requests=[];
  try{
    global.fetch=async url=>{requests.push(String(url));return new Response(JSON.stringify({Status:0,Answer:[{type:15,TTL:42,data:'10 mx.example.test.'}]}));};
    const mx=await queryDomain('example.test',100,new HttpsDnsResolver());assert.equal(mx.ttl,42);assert.equal(mx.mx[0].exchange,'mx.example.test');assert.ok(requests[0].startsWith('https://dns.google/resolve?name=example.test'));assert.ok(!requests[0].includes('@'));
    global.fetch=async()=>new Response(JSON.stringify({Status:0,Answer:[{type:15,TTL:60,data:'0 .'}]}));assert.equal((await queryDomain('example.test',100,new HttpsDnsResolver())).nullMx,true);
    global.fetch=async()=>new Response(JSON.stringify({Status:3}));assert.equal((await queryDomain('example.test',100,new HttpsDnsResolver())).error,'NXDOMAIN');
    global.fetch=async()=>new Response(JSON.stringify({Status:2}));assert.equal((await queryDomain('example.test',100,new HttpsDnsResolver())).domainExists,null);
    global.fetch=async()=>new Response('x'.repeat(70000));await assert.rejects(()=>new HttpsDnsResolver().resolveMx('example.test'),/DNS_RESPONSE_LIMIT/);
  }finally{global.fetch=original;}
});
