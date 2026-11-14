// Operator-run, fixed upstream URLs. No verification job triggers a download.
const fs=require('node:fs');const path=require('node:path');const {createHash}=require('node:crypto');const {domainToASCII}=require('node:url');
(async()=>{
  const repository='https://api.github.com/repos/disposable-email-domains/disposable-email-domains';
  const response=await fetch(repository+'/commits/main',{headers:{'User-Agent':'CampaignOS-dataset-updater'},signal:AbortSignal.timeout(15000)});if(!response.ok)throw new Error('Unable to resolve dataset version');
  const {sha}=await response.json();if(!/^[0-9a-f]{40}$/.test(sha))throw new Error('Invalid upstream commit');
  const origin=`https://raw.githubusercontent.com/disposable-email-domains/disposable-email-domains/${sha}/`;
  const dataset=await fetch(origin+'disposable_email_blocklist.conf',{signal:AbortSignal.timeout(20000)});if(!dataset.ok)throw new Error('Dataset download failed');
  const text=await dataset.text();if(text.length>5*1024*1024)throw new Error('Dataset exceeds safety size');
  const domains=[...new Set(text.split(/\r?\n/).map(v=>v.trim().toLowerCase()).filter(v=>v&&!v.startsWith('#')))];
  if(domains.length<100||domains.length>200000||domains.some(d=>domainToASCII(d)!==d||!d.includes('.')||!d.split('.').every(l=>/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(l))))throw new Error('Dataset failed validation');
  const target=path.join(__dirname,'../data/disposable-domains.json');
  const data={version:sha,source:'https://github.com/disposable-email-domains/disposable-email-domains',sha256:createHash('sha256').update(text).digest('hex'),domains:domains.sort(),exclusions:[]};
  const license=await fetch(origin+'LICENSE.txt',{signal:AbortSignal.timeout(15000)});if(!license.ok)throw new Error('Upstream license unavailable');
  fs.writeFileSync(path.join(__dirname,'../data/DISPOSABLE-LICENSE.txt'),await license.text());
  fs.writeFileSync(target+'.tmp',JSON.stringify(data,null,2)+'\n');fs.renameSync(target+'.tmp',target);
  console.log(`Updated ${domains.length} exact-match domains at ${sha}. Review the snapshot and restart workers.`);
})().catch(error=>{console.error(error.message);process.exitCode=1;});
