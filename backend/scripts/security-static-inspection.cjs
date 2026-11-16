// Fetch JavaScript as inert text. Never evaluate it or follow redirects.
const fs=require('node:fs'),path=require('node:path'),{createHash}=require('node:crypto');
const directory='D:/campaign-os.logs/security-investigation';
(async()=>{
  const evidence=JSON.parse(fs.readFileSync(path.join(directory,'public-http.json')));
  const scripts=evidence.results.find(r=>r.route==='/').scripts;
  const results=[];
  for(const script of scripts){
    if(script.origin!=='https://email-campaign-five.vercel.app'||!/^\/_next\/static\/chunks\/[a-zA-Z0-9/_.-]+\.js$/.test(script.path))throw Error('Unexpected script destination');
    const response=await fetch(script.origin+script.path,{redirect:'manual',signal:AbortSignal.timeout(15000)});
    let body='',bytes=0;for await(const chunk of response.body??[]){bytes+=chunk.length;if(bytes>4*1024*1024)throw Error('Response limit');body+=Buffer.from(chunk).toString('utf8');}
    const origins=new Set();for(const match of body.matchAll(/https?:\/\/[^\s"'<>`\\)]+/g)){try{origins.add(new URL(match[0]).origin);}catch{}}
    const local=path.resolve(__dirname,'../../frontend/.next',script.path.replace('/_next/',''));
    results.push({path:script.path,status:response.status,bytes,sha256:createHash('sha256').update(body).digest('hex'),localArtifactIdentical:fs.existsSync(local)?fs.readFileSync(local,'utf8')===body:null,urlOrigins:[...origins].sort(),privateKeyMarker:/BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY/.test(body),awsKeyFormat:/AKIA[0-9A-Z]{16}/.test(body),htmlInjectionApi:body.includes('dangerouslySetInnerHTML')});
  }
  fs.writeFileSync(path.join(directory,'served-scripts.json'),JSON.stringify({observedAt:new Date().toISOString(),scriptsExecuted:false,results},null,2));console.log(JSON.stringify(results,null,2));
})().catch(e=>{console.error(JSON.stringify({failed:true,code:e.cause?.code??e.code??e.name}));process.exitCode=1;});
