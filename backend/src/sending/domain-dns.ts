import { Resolver } from 'node:dns/promises';
import { createPublicKey } from 'node:crypto';
import { isIP } from 'node:net';
import { equal, hash } from './security';
import { getDomain } from 'tldts';
import { aligned, evaluateSpf, validDualCidr, type SpfEvaluation } from './spf-evaluator';
export async function dnsTxt(name:string):Promise<string[]>{
  const resolver=new Resolver({timeout:1800,tries:1});let timer:ReturnType<typeof setTimeout>|undefined;
  try{return(await Promise.race([resolver.resolveTxt(name),new Promise<string[][]>((_,reject)=>{timer=setTimeout(()=>{resolver.cancel();reject(new Error('DNS_TIMEOUT'));},2200);})])).map(v=>v.join(''));}
  catch(e){if(['ENODATA','ENOTFOUND'].includes((e as any).code))return [];const controller=new AbortController();const abort=setTimeout(()=>controller.abort(),2500);try{const response=await fetch('https://dns.google/resolve?type=16&name='+encodeURIComponent(name),{redirect:'error',signal:controller.signal});if(!response.ok)throw Error('DNS_UNAVAILABLE');const reader=response.body?.getReader();if(!reader)throw Error('DNS_UNAVAILABLE');const chunks:Uint8Array[]=[];let size=0;try{while(true){const v=await reader.read();if(v.done)break;size+=v.value.length;if(size>65536){await reader.cancel();throw Error('DNS_LIMIT');}chunks.push(v.value);}}finally{reader.releaseLock();}const data=JSON.parse(Buffer.concat(chunks).toString('utf8'));if(data.Status===3)return [];if(data.Status!==0||data.TC)throw Error('DNS_UNAVAILABLE');return (data.Answer||[]).filter((r:any)=>r.type===16).slice(0,100).map((r:any)=>{const chunks=String(r.data).match(/"(?:[^"\\]|\\.)*"/g);if(!chunks)throw Error('DNS_MALFORMED');return chunks.map(c=>JSON.parse(c)).join('');});}finally{clearTimeout(abort);}}
  finally{if(timer)clearTimeout(timer);}
}
function tags(record:string){const result:Record<string,string>={};for(const part of record.split(';').map(p=>p.trim()).filter(Boolean)){const at=part.indexOf('=');if(at<1)throw Error();const key=part.slice(0,at).toLowerCase(),value=part.slice(at+1).trim();if(key in result)throw Error();result[key]=value;}return result;}
function validSpfTerm(term:string){const s=term.replace(/^[+?~-]/,'');if(/^ip[46]:/i.test(s)){const family=s.slice(0,3).toLowerCase()==='ip4'?4:6;const [address,prefix,...rest]=s.slice(4).split('/');return !rest.length&&isIP(address)===family&&(prefix===undefined||/^\d{1,3}$/.test(prefix)&&Number(prefix)<=(family===4?32:128));}const am=/^(a|mx)(?::([^/]*))?(\/.*)?$/i.exec(s);if(am)return validDualCidr(am[3]);return true;}
// Phase 7C (K-D4): stricter DMARC tag validation (RFC 7489 6.3). Report URIs must be mailto:
// addresses; numeric and enumerated tags must be well formed.
const dmarcUri=/^mailto:[^\s,!@]+@[^\s,!@]+\.[^\s,!@]+(?:![0-9]+[kmgt]?)?$/i;
function validDmarcExtras(t:Record<string,string>){
  for(const k of ['rua','ruf'])if(t[k]!==undefined&&!t[k].split(',').map(v=>v.trim()).every(v=>dmarcUri.test(v)))return false;
  if(t.ri!==undefined&&!/^\d{1,10}$/.test(t.ri))return false;
  if(t.fo!==undefined&&!t.fo.split(':').every(v=>['0','1','d','s'].includes(v.trim().toLowerCase())))return false;
  if(t.rf!==undefined&&t.rf.toLowerCase()!=='afrf')return false;
  if(t.sp!==undefined&&!['none','quarantine','reject'].includes(t.sp.toLowerCase()))return false;
  return true;
}
/** What the published records allow, never what a message achieved. DKIM: the key published at
 *  <selector>._domainkey.<domain> signs with d=<domain>, which aligns with a From at <domain> in
 *  either mode. SPF: depends on the envelope (return-path) domain, compared under aspf. */
export function alignmentAssessment(domain:string,policy:{spfAlignment:'r'|'s',dkimAlignment:'r'|'s'}|null,dkimKeyPublished:boolean,returnPathDomain?:string|null){
  const org=(d:string)=>getDomain(d,{allowPrivateDomains:true});
  return {dkim:!dkimKeyPublished?'NO_USABLE_KEY':!policy?'NO_POLICY':aligned(domain,domain,policy.dkimAlignment,org)?'WOULD_ALIGN_IF_SIGNED':'WOULD_NOT_ALIGN',
    spf:!returnPathDomain?'DEPENDS_ON_RETURN_PATH':!policy?'NO_POLICY':aligned(domain,returnPathDomain,policy.spfAlignment,org)?'WOULD_ALIGN':'WOULD_NOT_ALIGN',
    messageAlignment:'NOT_EVALUATED' as const,note:'Published records only. Authentication and alignment are proven only by a received message (Authentication-Results).'};
}
export function authenticationReport(ownership:string[],challengeHash:string,spf:string[],dkim:string[],dmarc:string[]){
  const owned=ownership.some(r=>equal(hash(r),challengeHash));
  // Phase 7C (K-D3): a published challenge with the wrong value is a definite, fixable failure;
  // no challenge at all is still pending (not added yet, or not propagated).
  const ownershipState:'VERIFIED'|'MISMATCH'|'MISSING'=owned?'VERIFIED':ownership.some(r=>/^campaignos-domain-verification=/.test(r.trim()))?'MISMATCH':'MISSING';
  const spfRecords=spf.filter(r=>/^v=spf1(?:\s|$)/i.test(r));let spfStatus='MISSING',spfNote='No SPF record found';
  if(spfRecords.length){const mechanisms=spfRecords[0].split(/\s+/).slice(1),lookups=mechanisms.filter(m=>/^[+?~-]?(include:|a(?::|\/|$)|mx(?::|\/|$)|ptr(?::|$)|exists:)|^redirect=/i.test(m)).length;const syntax=mechanisms.length&&mechanisms.every(m=>validSpfTerm(m)&&/^(?:[+?~-]?(?:all|(?:include|ip4|ip6|exists):[^\s]+|(?:a|mx)(?::[^\s/]+)?(?:\/[^\s]*)?|ptr(?::[^\s/]+)?)|(?:redirect|exp)=[^\s]+)$/i.test(m)); /* L10: a/mx CIDR suffixes (incl. "//64") are checked by validSpfTerm */spfStatus=spfRecords.length!==1||!syntax||lookups>10?'INVALID':'PUBLISHED_NOT_EVALUATED';spfNote=spfStatus==='INVALID'?(spfRecords.length!==1?'This domain has more than one SPF record. Merge them into one record.':lookups>10?'The SPF record needs more than 10 DNS lookups.':'The SPF record contains a malformed mechanism.'):'Syntax inspected only. Nested lookups, relay IP authorization, and alignment require provider validation.';}
  let dkimStatus='MISSING',dkimNote='No DKIM key found',dkimKeyType:string|null=null,dkimKeyBits:number|null=null;const keys=dkim.filter(r=>/(?:^|;)\s*p=/i.test(r));if(keys.length){try{if(keys.length!==1)throw Error();const t=tags(keys[0]);if(t.v&&t.v!=='DKIM1'||!t.p||!/^[-+/=a-z0-9\s]+$/i.test(t.p))throw Error();const kind=t.k||'rsa';if(!['rsa','ed25519'].includes(kind))throw Error();const data=Buffer.from(t.p.replace(/\s/g,''),'base64');if(kind==='rsa'){const key=createPublicKey({key:data,type:'spki',format:'der'});if(key.asymmetricKeyType!=='rsa'||(key.asymmetricKeyDetails?.modulusLength||0)<1024)throw Error();dkimKeyBits=key.asymmetricKeyDetails!.modulusLength!;}else if(data.length!==32)throw Error();else dkimKeyBits=256;dkimKeyType=kind;dkimStatus='KEY_PUBLISHED';dkimNote='A usable public key is published; actual signing and From/header coverage are not proven by DNS.';}catch{dkimStatus='INVALID';dkimNote='DKIM key is malformed, revoked, weak, or ambiguous';}}
  let dmarcStatus='MISSING',dmarcNote='No DMARC policy found';const policies=dmarc.filter(r=>/^v=DMARC1(?:;|$)/i.test(r));if(policies.length){try{if(policies.length!==1)throw Error();const t=tags(policies[0]);/* L10: enumerated tag values are case-insensitive (RFC 7489 ABNF); v=DMARC1 must match exactly. */for(const k of ['p','adkim','aspf'])if(t[k]!==undefined)t[k]=t[k].toLowerCase();if(t.v!=='DMARC1'||!['none','quarantine','reject'].includes(t.p)||t.pct!==undefined&&(!/^\d{1,3}$/.test(t.pct)||Number(t.pct)>100)||t.adkim&&!['r','s'].includes(t.adkim)||t.aspf&&!['r','s'].includes(t.aspf)||!validDmarcExtras(t))throw Error();dmarcStatus='POLICY_PUBLISHED';dmarcNote=`Policy ${t.p}; delivery authentication and alignment still depend on the actual message.`;}catch{dmarcStatus='INVALID';dmarcNote='DMARC policy is malformed or ambiguous';}}
  return {owned,ownershipState,spfStatus,dkimStatus,dmarcStatus,spfNote,dkimNote,dmarcNote,dkimKeyType,dkimKeyBits};
}
export async function inspectDomain(domain:string,challengeHash:string,selector:string,lookup=dnsTxt){
  const read=async(name:string)=>{try{return {rows:await lookup(name),unavailable:false}}catch{return {rows:[] as string[],unavailable:true}}};
  const [ownership,spf,dkim,direct]=await Promise.all([read('_campaignos.'+domain),read(domain),read(selector+'._domainkey.'+domain),read('_dmarc.'+domain)]);
  // Ownership must be independently established, even if every provider is verified.
  if(ownership.unavailable)throw Error('OWNERSHIP_DNS_UNAVAILABLE');
  let policy=direct,policyDomain=domain;
  const organizationalDomain=getDomain(domain,{allowPrivateDomains:true});
  // Never hide a malformed/duplicate child policy or a failed lookup by falling back.
  if(!direct.unavailable&&!direct.rows.some(r=>/^v=DMARC1(?:;|$)/i.test(r))&&organizationalDomain&&organizationalDomain!==domain){policy=await read('_dmarc.'+organizationalDomain);policyDomain=organizationalDomain;}
  const report=authenticationReport(ownership.rows,challengeHash,spf.rows,dkim.rows,policy.rows);
  for(const [kind,result] of [['spf',spf],['dkim',dkim],['dmarc',policy]] as const){if(result.unavailable){(report as any)[kind+'Status']='INCONCLUSIVE';(report as any)[kind+'Note']='DNS lookup unavailable; authentication was not evaluated.'}}
  // Phase 7C (K-D4): follow nested includes and redirects against the RFC 7208 limits.
  // VALID means "no permanent error for receivers", never "SPF passes".
  let spfEvaluation:SpfEvaluation|null=null;
  if(report.spfStatus==='PUBLISHED_NOT_EVALUATED'){
    spfEvaluation=await evaluateSpf(domain,name=>name.toLowerCase()===domain.toLowerCase()?Promise.resolve(spf.rows):lookup(name));
    if(spfEvaluation.result==='PERMERROR'){report.spfStatus='INVALID';report.spfNote=spfEvaluation.reason||'The SPF record is invalid.';}
    else if(spfEvaluation.result==='TEMPERROR'){report.spfStatus='INCONCLUSIVE';report.spfNote=spfEvaluation.reason||'A nested SPF lookup failed; SPF was not evaluated.';}
    else report.spfNote=`The SPF record and its ${spfEvaluation.lookups} DNS lookup${spfEvaluation.lookups===1?'':'s'} are within limits. This is not proof that messages pass SPF.`;
  }
  let dmarcPolicy:any=null;
  if(report.dmarcStatus==='POLICY_PUBLISHED'){
    const t=tags(policy.rows.find(r=>/^v=DMARC1(?:;|$)/i.test(r))!);for(const k of ['p','sp','adkim','aspf'])if(t[k]!==undefined)t[k]=t[k].toLowerCase(); // L10
    if(t.sp&&!['none','quarantine','reject'].includes(t.sp)){report.dmarcStatus='INVALID';report.dmarcNote='DMARC subdomain policy is invalid';}
    else dmarcPolicy={discoveryMethod:'RFC7489_PSL',domain:policyDomain,inherited:policyDomain!==domain,policy:policyDomain!==domain?t.sp||t.p:t.p,pct:t.pct!==undefined?Number(t.pct):100,reporting:!!t.rua,spfAlignment:t.aspf||'r',dkimAlignment:t.adkim||'r',messageAlignment:'NOT_EVALUATED'};
  }
  const alignment=alignmentAssessment(domain,dmarcPolicy,report.dkimStatus==='KEY_PUBLISHED');
  return {...report,spfEvaluation,alignment,dmarcPolicy,advisories:authenticationAdvisories(report,dmarcPolicy),probeNames:{spf:domain,dkim:selector+'._domainkey.'+domain,dmarc:'_dmarc.'+policyDomain},checkedAt:new Date().toISOString(),selector};
}
// Phase 7D (K-S9): guidance for records that work but are weaker than recommended. Advisories never block
// sending and never change a status: a 1024-bit DKIM key and a p=none DMARC policy are valid. They tell the
// customer what to improve and how; EmailGenZ never changes DNS itself.
export type AuthenticationAdvisory={code:'DKIM_KEY_1024_BIT'|'DMARC_MONITORING_ONLY'|'DMARC_PARTIAL_ENFORCEMENT'|'DMARC_NO_AGGREGATE_REPORTS';message:string};
export function authenticationAdvisories(report:{dkimStatus:string;dkimKeyType?:string|null;dkimKeyBits?:number|null},policy:{policy?:string;pct?:number;reporting?:boolean;domain?:string}|null):AuthenticationAdvisory[]{
  const out:AuthenticationAdvisory[]=[];
  if(report.dkimStatus==='KEY_PUBLISHED'&&report.dkimKeyType==='rsa'&&(report.dkimKeyBits||0)<2048)out.push({code:'DKIM_KEY_1024_BIT',message:`The DKIM key is ${report.dkimKeyBits}-bit. It works, but 2048-bit keys are recommended. If your email provider offers a 2048-bit key, generate one, publish it, and remove the old key after the provider switches to it.`});
  if(policy){
    if(policy.policy==='none')out.push({code:'DMARC_MONITORING_ONLY',message:`DMARC at _dmarc.${policy.domain} is p=none (monitoring only), so receivers take no action on mail that fails authentication. Once your reports show all legitimate mail passing, change it to p=quarantine, and later to p=reject.`});
    else if(typeof policy.pct==='number'&&policy.pct<100)out.push({code:'DMARC_PARTIAL_ENFORCEMENT',message:`DMARC applies its policy to only ${policy.pct}% of failing mail (pct=${policy.pct}). Raise pct to 100 when you are confident in your setup.`});
    if(!policy.reporting)out.push({code:'DMARC_NO_AGGREGATE_REPORTS',message:'The DMARC record has no rua= address, so you receive no aggregate reports showing who sends as your domain. Add rua=mailto:<an address you read>.'});
  }
  return out;
}
// Phase 7B: read-only SPF detection and merge guidance. EmailGenZ never writes DNS;
// these helpers only describe what the customer should change themselves.
export type SpfClassification='SPF_NOT_FOUND'|'SPF_OK'|'SPF_MERGE_REQUIRED'|'SPF_MULTIPLE'|'SPF_INCONCLUSIVE';
const isSpf=(r:string)=>/^v=spf1(?:\s|$)/i.test(r.trim());
const spfTerms=(r:string)=>r.trim().split(/\s+/).slice(1).filter(Boolean);
const bare=(t:string)=>t.replace(/^\+/,'').toLowerCase();
const isAll=(t:string)=>/^[+?~-]?all$/i.test(t);
const isModifier=(t:string)=>/^(?:redirect|exp)=/i.test(t);
const lookupTerm=(t:string)=>/^[+?~-]?(?:include:|a(?::|\/|$)|mx(?::|\/|$)|ptr(?::|$)|exists:)|^redirect=/i.test(t);
export const spfLookupCount=(record:string)=>spfTerms(record).filter(lookupTerm).length;
function requiredMechanisms(required:string){return spfTerms(required).filter(t=>!isAll(t)&&!isModifier(t));}
export function classifySpf(existing:string[],required:string|null):SpfClassification{
  const spf=existing.filter(isSpf);
  if(!spf.length)return 'SPF_NOT_FOUND';
  if(spf.length>1)return 'SPF_MULTIPLE';
  if(!required)return 'SPF_OK';
  const have=new Set(spfTerms(spf[0]).map(bare));
  return requiredMechanisms(required).every(m=>have.has(bare(m)))?'SPF_OK':'SPF_MERGE_REQUIRED';
}
export type SpfMergeSuggestion={ok:true,value:string,added:string[]}|{ok:false,reason:'NOT_SINGLE_RECORD'|'REDIRECT_PRESENT'|'TOO_MANY_LOOKUPS'|'TOO_LONG'|'NOTHING_TO_ADD'};
// Pure suggestion: keeps the existing qualifier and order, appends only missing
// mechanisms before the final all, removes duplicates and refuses unsafe results.
export function suggestSpfMerge(existing:string,required:string):SpfMergeSuggestion{
  if(!isSpf(existing)||!isSpf(required))return {ok:false,reason:'NOT_SINGLE_RECORD'};
  const terms=spfTerms(existing);
  if(terms.some(t=>/^redirect=/i.test(t)))return {ok:false,reason:'REDIRECT_PRESENT'};
  const seen=new Set<string>(),kept:string[]=[];
  for(const t of terms.filter(t=>!isAll(t)&&!isModifier(t))){if(!seen.has(bare(t))){seen.add(bare(t));kept.push(t)}}
  const added=requiredMechanisms(required).filter(m=>{if(seen.has(bare(m)))return false;seen.add(bare(m));return true});
  if(!added.length)return {ok:false,reason:'NOTHING_TO_ADD'};
  const all=terms.find(isAll);
  const value=['v=spf1',...kept,...added,...terms.filter(isModifier),...(all?[all]:[])].join(' ');
  if(spfLookupCount(value)>10)return {ok:false,reason:'TOO_MANY_LOOKUPS'};
  if(value.length>255)return {ok:false,reason:'TOO_LONG'};
  return {ok:true,value,added};
}
// Provider record names may be relative to the sending domain ("send"), relative to
// the registrable domain ("send.news" for news.company.com) or already absolute.
export function absoluteRecordName(name:string,domain:string){
  const n=name.toLowerCase().replace(/\.$/,''),d=domain.toLowerCase();
  if(n===d||n.endsWith('.'+d))return n;
  const root=getDomain(d,{allowPrivateDomains:true});
  if(root&&root!==d){const prefix=d.slice(0,-root.length-1);if(n===prefix||n.endsWith('.'+prefix))return n+'.'+root;if(n.endsWith('.'+root))return n;}
  return n+'.'+d;
}
