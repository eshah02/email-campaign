// NODE_OPTIONS preload inherited by test and Prisma CLI children. No external
// network, port-5432 fallback, or development environment-file loading.
const fs=require('node:fs'),path=require('node:path'),net=require('node:net');
const proof=require('./disposable-postgres-guard.cjs').verify();
const backend=path.resolve(__dirname,'..'),workspace=path.dirname(backend);
process.loadEnvFile=function(file){
 if(path.resolve(file||'.env')===path.join(backend,'.env'))return;
 throw Error('Environment-file loading prohibited in disposable QA');
};
const loopback=h=>['localhost','127.0.0.1','::1','[::1]'].includes(h);
const connect=net.Socket.prototype.connect;
net.Socket.prototype.connect=function(...args){
 const first=args[0],o=Array.isArray(first)?first[0]:first;
 if(o&&typeof o==='object'){if(o.path||!loopback(o.host||'localhost')||Number(o.port)===5432)throw Error('Unsafe network target in disposable QA');}
 else if(typeof o==='string'&&!/^\d+$/.test(o)||Number(o)===5432||typeof args[1]==='string'&&!loopback(args[1]))throw Error('Unsafe socket in disposable QA');
 return connect.apply(this,args);
};
const fetch=global.fetch;
global.fetch=function(input,...args){const u=new URL(typeof input==='string'||input instanceof URL?input:input.url);if(!loopback(u.hostname)||u.port==='5432')throw Error('External delivery prohibited in disposable QA');return fetch(input,...args)};
const write=fs.writeFileSync;
fs.writeFileSync=function(file,...args){if(typeof file==='string'){const resolved=path.resolve(file),prefix=path.join(workspace,'docs/evidence')+path.sep;if(resolved.startsWith(prefix)){file=path.join(process.env.AUTH_QA_EVIDENCE_DIR,'legacy',path.relative(path.join(workspace,'docs/evidence'),resolved));fs.mkdirSync(path.dirname(file),{recursive:true})}}return write.call(fs,file,...args)};
// Safe classifications only; never query arguments, connection URLs or bodies.
const {ApiErrors}=require('../dist/api-errors'),original=ApiErrors.prototype.catch;
ApiErrors.prototype.catch=function(error,...args){if(typeof error?.getStatus!=='function')console.log(JSON.stringify({isolatedError:{code:/^P\d{4}$/.test(error?.code||'')?error.code:null,tags:[...new Set(String(error?.message).match(/P\d{4}|timeout|transaction|deadlock/gi)||[])]}}));return original.call(this,error,...args)};
if(process.env.CAMPAIGNOS_QA_PORT!==String(proof.port))throw Error('QA port changed');
