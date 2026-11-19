// Anonymous, non-executing public HTTP inspection. No forms, cookies or provider APIs.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const dir=path.resolve(__dirname,'../../.tmp/launch-readiness');fs.mkdirSync(dir,{recursive:true});
const front='https://email-campaign-five.vercel.app',api='https://email-campaign-production-0b690c2e.up.railway.app';
const digest=value=>crypto.createHash('sha256').update(value).digest('hex');
function safeUrl(value,base){try{const u=new URL(value,base);return{origin:u.origin,path:u.pathname,queryPresent:!!u.search};}catch{return{invalid:true};}}
async function inspect(url){
  const r=await fetch(url,{redirect:'manual',credentials:'omit',signal:AbortSignal.timeout(20000),headers:{'User-Agent':'CampaignOS-read-only-security-review'}});
  const bytes=Buffer.from(await r.arrayBuffer());if(bytes.length>8*1024*1024)throw Error('Oversized public response');
  const body=bytes.toString('utf8'),type=r.headers.get('content-type')||'';
  const item={url,status:r.status,type,bytes:bytes.length,sha256:digest(bytes),headers:Object.fromEntries(['content-security-policy','x-frame-options','x-content-type-options','referrer-policy','permissions-policy','strict-transport-security','cache-control','x-powered-by'].map(k=>[k,r.headers.get(k)]))};
  if(r.headers.has('location'))item.redirect=safeUrl(r.headers.get('location'),url);
  if(type.includes('text/html')){
    item.title=body.match(/<title>([^<]{0,200})<\/title>/i)?.[1];
    item.scripts=[...body.matchAll(/<script[^>]+src=["']([^"']+)["']/gi)].map(m=>safeUrl(m[1],url));
    item.embedded=[...body.matchAll(/<(?:iframe|embed|object)[^>]+(?:src|data)=["']([^"']+)["']/gi)].map(m=>safeUrl(m[1],url));
    item.formActions=[...body.matchAll(/<form[^>]+action=["']([^"']+)["']/gi)].map(m=>safeUrl(m[1],url));
    item.rawCredentialPatternPresent=/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|\bre_[A-Za-z0-9]{24,}\b|postgres(?:ql)?:\/\/[^\s"<>]+@/.test(body);
    item.downloadLinks=[...body.matchAll(/<a[^>]+(?:download|href=["'][^"']+\.(?:exe|msi|dmg|apk))/gi)].length;
  }
  if(type.includes('json')){try{const data=JSON.parse(body);if(url.endsWith('/api/auth/config'))item.authConfig=Object.fromEntries(['registrationMode','emailDeliveryAvailable','mfaAvailable','workspaceMfaPolicyAvailable'].filter(k=>k in data).map(k=>[k,data[k]]));else if(url.endsWith('/api/health'))item.healthOk=data.ok===true;}catch{item.invalidJson=true;}}
  if(type.includes('javascript')){
    item.staticReferenceOrigins=[...new Set([...body.matchAll(/https?:\/\/[^\s"'`<>\\)\]}]+/g)].map(m=>safeUrl(m[0],url).origin).filter(Boolean))];
    item.rawCredentialPatternPresent=/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|\bre_[A-Za-z0-9]{24,}\b|postgres(?:ql)?:\/\/[^\s"<>]+@/.test(body);
    const local=path.resolve(__dirname,'../../frontend/.next',new URL(url).pathname.replace('/_next/',''));
    item.sameFilenameInLocalBuild=fs.existsSync(local);if(item.sameFilenameInLocalBuild)item.localBuildHashMatches=digest(fs.readFileSync(local))===item.sha256;
  }
  return item;
}
(async()=>{
  const results=[];
  for(const url of [front+'/',front+'/auth/login',front+'/auth/signup',front+'/auth/forgot-password',front+'/api/health',front+'/api/auth/config',api+'/api/health']){
    try{results.push(await inspect(url));}catch(error){results.push({url,errorCode:error.cause?.code||error.name});}
  }
  const scripts=[...new Set(results.flatMap(r=>r.scripts||[]).filter(u=>u.origin===front&&u.path.startsWith('/_next/static/')&&!u.queryPresent).map(u=>u.origin+u.path))].slice(0,12);
  const assets=[];
  for(const url of scripts){try{const a=await inspect(url);assets.push({url,status:a.status,sha256:a.sha256,bytes:a.bytes,staticReferenceOrigins:a.staticReferenceOrigins,rawCredentialPatternPresent:a.rawCredentialPatternPresent,sameFilenameInLocalBuild:a.sameFilenameInLocalBuild,localBuildHashMatches:a.localBuildHashMatches});}catch(error){assets.push({url,errorCode:error.cause?.code||error.name});}}
  const report={observedAt:new Date().toISOString(),anonymous:true,scriptsExecuted:false,formsSubmitted:false,redirectsFollowed:false,safeBrowsingClearanceVerified:false,results,assets};
  fs.writeFileSync(path.join(dir,'public-review.json'),JSON.stringify(report,null,2));
  console.log(JSON.stringify(report,null,2));if(results.every(r=>r.errorCode))process.exitCode=1;
})().catch(()=>{console.error('Public review failed; no credentials or forms were used');process.exitCode=1;});
