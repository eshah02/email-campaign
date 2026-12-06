import { getDomain } from 'tldts';
// Phase 7D: SPF, DKIM and DMARC are only proven by a message a receiver actually accepted. DNS checks show
// what is published; this evaluates the headers of a delivered test message, as the receiving mailbox
// recorded them in Authentication-Results (RFC 8601).
//
// Trust model: only the topmost Authentication-Results header is used, because it is the one added by the
// receiving mailbox provider; anything below it may have been written by the sender. The headers are
// supplied by the user (copied from their mailbox), so the result is evidence for troubleshooting and for
// the operator's live test. It never gates sending and never changes a domain's verification status.
// Nothing is fetched and the raw headers are never stored: callers keep only the summary returned here.

export const MAX_HEADER_INPUT=100000;
export type ReceivedVerdict='PASS'|'PARTIAL'|'FAIL'|'INCONCLUSIVE'|'WRONG_DOMAIN';
export type ReceivedAuthentication={
  verdict:ReceivedVerdict;reasons:string[];fromDomain:string|null;authservId:string|null;
  spf:{result:string|null;domain:string|null;aligned:boolean};
  dkim:{result:string;domain:string|null;aligned:boolean}[];
  dmarc:{result:string|null;headerFrom:string|null};
  dkimSignatures:{domain:string|null;selector:string|null}[];
};
export class ReceivedHeadersError extends Error{constructor(readonly code:'HEADERS_REQUIRED'|'HEADERS_TOO_LARGE'|'HEADERS_INVALID'){super(code)}}

/** Header section only (up to the first blank line), unfolded, as [lower-case name, value] in order. */
export function parseHeaderSection(raw:string):[string,string][]{
  const section=raw.replace(/^﻿/,'').split(/\r?\n\r?\n/)[0].replace(/\r\n/g,'\n');
  const out:[string,string][]=[];
  for(const line of section.split('\n')){
    if(/^[ \t]/.test(line)&&out.length){out[out.length-1][1]+=' '+line.trim();continue;}
    const m=/^([!-9;-~]+):\s?(.*)$/.exec(line);if(m)out.push([m[1].toLowerCase(),m[2].trim()]);
  }
  return out;
}
const lowerDomain=(v:string|null|undefined)=>{const d=String(v||'').trim().replace(/^.*@/,'').replace(/[>\s;,"].*$/,'').replace(/\.$/,'').toLowerCase();return /^[a-z0-9.-]+\.[a-z0-9-]+$/.test(d)?d:null;};
/** Domain of the single From address, or null. */
export function fromDomain(value:string|undefined):string|null{
  if(!value)return null;const angle=/<([^<>]+)>\s*$/.exec(value);const address=(angle?angle[1]:value).trim();
  if(!angle&&/,/.test(address))return null;return lowerDomain(address.includes('@')?address.split('@').pop():null);
}
/** Strips RFC 5322 comments ("(...)") so they cannot smuggle results into a value. */
const uncomment=(s:string)=>{let out='',depth=0;for(const c of s){if(c==='(')depth++;else if(c===')'&&depth)depth--;else if(!depth)out+=c;}return out;};
type Method={method:string;result:string;props:Record<string,string>};
export function parseAuthenticationResults(value:string):{authservId:string|null;methods:Method[]}{
  const parts=uncomment(value).split(';').map(s=>s.trim()).filter(Boolean);
  const authservId=(parts.shift()||'').split(/\s+/)[0]||null;const methods:Method[]=[];
  for(const p of parts){const tokens=p.split(/\s+/);const m=/^([a-z0-9_-]+)\s*=\s*([a-z]+)$/i.exec(tokens[0]||'');if(!m)continue;
    const props:Record<string,string>={};for(const t of tokens.slice(1)){const kv=/^([a-z0-9_.-]+)=(.+)$/i.exec(t);if(kv)props[kv[1].toLowerCase()]=kv[2].replace(/^"|"$/g,'');}
    methods.push({method:m[1].toLowerCase(),result:m[2].toLowerCase(),props});}
  return {authservId,methods};
}
const org=(d:string)=>getDomain(d,{allowPrivateDomains:true})||d;
const aligned=(a:string|null,b:string|null,mode:'r'|'s')=>!!a&&!!b&&(mode==='s'?a===b:org(a)===org(b));

export function evaluateReceivedMessage(raw:unknown,expectedDomain:string,policy?:{spfAlignment?:'r'|'s';dkimAlignment?:'r'|'s'}|null):ReceivedAuthentication{
  if(typeof raw!=='string'||!raw.trim())throw new ReceivedHeadersError('HEADERS_REQUIRED');
  if(raw.length>MAX_HEADER_INPUT)throw new ReceivedHeadersError('HEADERS_TOO_LARGE');
  const headers=parseHeaderSection(raw);if(!headers.length)throw new ReceivedHeadersError('HEADERS_INVALID');
  const all=(n:string)=>headers.filter(h=>h[0]===n).map(h=>h[1]);
  const froms=all('from'),from=froms.length===1?fromDomain(froms[0]):null,expected=expectedDomain.toLowerCase();
  const ar=all('authentication-results')[0],parsed=ar?parseAuthenticationResults(ar):{authservId:null,methods:[]};
  const spfM=parsed.methods.find(m=>m.method==='spf'),dmarcM=parsed.methods.find(m=>m.method==='dmarc');
  const spfDomain=lowerDomain(spfM?.props['smtp.mailfrom']||spfM?.props['smtp.helo']);
  const spf={result:spfM?.result||null,domain:spfDomain,aligned:spfM?.result==='pass'&&aligned(from,spfDomain,policy?.spfAlignment||'r')};
  const dkim=parsed.methods.filter(m=>m.method==='dkim').map(m=>{const d=lowerDomain(m.props['header.d']||m.props['header.i']);return {result:m.result,domain:d,aligned:m.result==='pass'&&aligned(from,d,policy?.dkimAlignment||'r')};});
  const dmarc={result:dmarcM?.result||null,headerFrom:lowerDomain(dmarcM?.props['header.from'])};
  const dkimSignatures=all('dkim-signature').map(v=>{const t=Object.fromEntries(v.split(';').map(x=>x.trim().split('=')).filter(x=>x.length>=2).map(([k,...r])=>[k.trim().toLowerCase(),r.join('=').trim()]));return {domain:lowerDomain(t.d),selector:typeof t.s==='string'&&/^[a-z0-9._-]{1,63}$/i.test(t.s)?t.s:null};});
  const reasons:string[]=[];let verdict:ReceivedVerdict;
  if(froms.length!==1||!from){verdict='INCONCLUSIVE';reasons.push('The message must have exactly one From address.');}
  else if(from!==expected){verdict='WRONG_DOMAIN';reasons.push(`The message is from ${from}, not ${expected}. Send the test from an address at ${expected}.`);}
  else if(!ar){verdict='INCONCLUSIVE';reasons.push('No Authentication-Results header was found. Copy the complete original headers from the mailbox that received the message.');}
  else{
    const dkimOk=dkim.some(d=>d.aligned),spfOk=spf.aligned,dmarcOk=dmarc.result==='pass';
    if(!dmarcM)reasons.push('The receiver did not record a DMARC result.');else if(!dmarcOk)reasons.push(`DMARC result: ${dmarc.result}.`);
    if(!dkim.length)reasons.push('The receiver did not record a DKIM result.');else if(!dkimOk)reasons.push(dkim.some(d=>d.result==='pass')?'DKIM passed only for a domain that does not align with the From domain.':`DKIM result: ${dkim.map(d=>d.result).join(', ')}.`);
    if(!spfM)reasons.push('The receiver did not record an SPF result.');else if(!spfOk)reasons.push(spf.result==='pass'?`SPF passed for ${spf.domain||'the envelope sender'}, which does not align with the From domain (this is normal when the provider uses its own return path; DKIM alignment is what matters).`:`SPF result: ${spf.result}.`);
    verdict=dmarcOk&&dkimOk?'PASS':dmarcOk?'PARTIAL':'FAIL';
    if(verdict==='PARTIAL')reasons.unshift('DMARC passed through SPF only. Messages forwarded by recipients can fail; aligned DKIM is needed for reliable delivery.');
  }
  return {verdict,reasons,fromDomain:from,authservId:parsed.authservId?.slice(0,120)||null,spf,dkim:dkim.slice(0,10),dmarc,dkimSignatures:dkimSignatures.slice(0,10)};
}
