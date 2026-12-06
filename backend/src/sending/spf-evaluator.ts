import { isIP } from 'node:net';
// Phase 7C (K-D4): structural SPF evaluation following RFC 7208, using TXT lookups only.
// It walks include: and redirect= recursively and counts every DNS-querying term against the
// 10-lookup limit (section 4.6.4), with a void-lookup limit of 2, a recursion depth limit and
// loop detection. It evaluates the policy *structure*; it does not evaluate a sending IP, so a
// VALID result means "a receiver would not hit a permanent error", never "SPF passes". Only a
// real received message (Authentication-Results) proves SPF.
export type SpfResult='NONE'|'VALID'|'PERMERROR'|'TEMPERROR';
export type SpfEvaluation={result:SpfResult;lookups:number;voidLookups:number;domains:string[];reason:string|null;all:string|null};
type Lookup=(name:string)=>Promise<string[]>;
const MAX_LOOKUPS=10,MAX_VOID=2,MAX_DEPTH=10;
const isSpf=(r:string)=>/^v=spf1(?:\s|$)/i.test(r.trim());
const qualifier=/^[+?~-]/;
const hostname=(v:string)=>v.length<=253&&/^(?=.{1,253}$)(?:[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9])?\.)+[a-z0-9-]{2,63}\.?$/i.test(v);
// Macros (%{...}) are legal but cannot be expanded without a message; they are accepted as
// syntax and their targets are not followed (reported, never treated as a pass).
const target=(v:string)=>v.includes('%')?/^[\x21-\x7e]+$/.test(v):hostname(v);
/** L10: RFC 7208 dual-cidr-length for a/mx: optional "/n" (IPv4, 0-32) then optional "//n" (IPv6,
 *  0-128), so "/24", "//64" and "/24//64" are valid and "/24/64" is not. */
export function validDualCidr(suffix:string|undefined){if(!suffix)return true;const m=/^(?:\/(\d{1,2}))?(?:\/\/(\d{1,3}))?$/.exec(suffix);return !!m&&(m[1]===undefined||Number(m[1])<=32)&&(m[2]===undefined||Number(m[2])<=128);}
function validTerm(term:string){const t=term.replace(qualifier,'');
  if(/^all$/i.test(t))return true;
  if(/^ip4:/i.test(t)){const [a,p,...rest]=t.slice(4).split('/');return !rest.length&&isIP(a)===4&&(p===undefined||/^\d{1,2}$/.test(p)&&Number(p)<=32);}
  if(/^ip6:/i.test(t)){const [a,p,...rest]=t.slice(4).split('/');return !rest.length&&isIP(a)===6&&(p===undefined||/^\d{1,3}$/.test(p)&&Number(p)<=128);}
  if(/^(?:include|exists):/i.test(t))return target(t.slice(t.indexOf(':')+1));
  const m=/^(a|mx|ptr)(?::([^/]+))?(\/.*)?$/i.exec(t);if(m)return (m[2]===undefined||target(m[2]))&&(m[1].toLowerCase()==='ptr'?!m[3]:validDualCidr(m[3]));
  if(/^(?:redirect|exp)=/i.test(term))return target(term.slice(term.indexOf('=')+1));
  return /^[a-z][a-z0-9_.-]*=/i.test(term); // unknown modifiers are ignored (RFC 7208 6)
}
// M1: one overall time budget for the whole walk (each nested lookup is sequential, and a slow
// resolver could otherwise hold a caller for ~10 x the per-lookup timeout). When it runs out the
// result is TEMPERROR; ownership verification and domain status do not depend on SPF.
export const SPF_BUDGET_MS=5000;
export async function evaluateSpf(domain:string,lookup:Lookup,options:{budgetMs?:number}={}):Promise<SpfEvaluation>{
  const state={lookups:0,voidLookups:0,domains:[] as string[]};let topAll:string|null=null;
  const deadline=Date.now()+(options.budgetMs??SPF_BUDGET_MS);
  const out=(result:SpfResult,reason:string|null):SpfEvaluation=>({result,lookups:state.lookups,voidLookups:state.voidLookups,domains:state.domains,reason,all:topAll});
  class Stop extends Error{constructor(readonly result:SpfResult,readonly why:string){super(why)}}
  // role: 'top' (the domain itself), 'include' or 'redirect'. The effective "all" of the policy is
  // the top record's, or the redirect target's when the top record delegates via redirect=.
  async function walk(name:string,depth:number,chain:string[],role:'top'|'include'|'redirect'):Promise<void>{
    const key=name.toLowerCase().replace(/\.$/,'');
    if(chain.includes(key))throw new Stop('PERMERROR','SPF include loop: '+[...chain,key].join(' → '));
    if(depth>MAX_DEPTH)throw new Stop('PERMERROR','SPF includes are nested too deeply.');
    state.domains.push(key);
    const remaining=deadline-Date.now();if(remaining<=0)throw new Stop('TEMPERROR','SPF evaluation took too long (DNS was slow); it will be retried.');
    let timer:NodeJS.Timeout|undefined;const timedOut=new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new Stop('TEMPERROR','SPF evaluation took too long (DNS was slow); it will be retried.')),remaining);});
    let rows:string[];try{rows=await Promise.race([lookup(key),timedOut])}catch(e){if(e instanceof Stop)throw e;throw new Stop('TEMPERROR','A DNS lookup for '+key+' failed; SPF could not be evaluated.')}finally{clearTimeout(timer)}
    if(role!=='top'&&!rows.length){state.voidLookups++;if(state.voidLookups>MAX_VOID)throw new Stop('PERMERROR','Too many SPF lookups return nothing (void lookups).');}
    const found=rows.filter(isSpf);
    if(!found.length){if(role==='top')throw new Stop('NONE','No SPF record found.');throw new Stop('PERMERROR','The SPF record '+(role==='include'?'includes ':'redirects to ')+key+', which has no SPF record.');}
    if(found.length>1)throw new Stop('PERMERROR',(role==='top'?'This domain':key)+' has more than one SPF record. Merge them into one record.');
    const terms=found[0].trim().split(/\s+/).slice(1).filter(Boolean);
    const bad=terms.find(t=>!validTerm(t));if(bad)throw new Stop('PERMERROR','The SPF term "'+bad.slice(0,60)+'" on '+key+' is not valid.');
    const redirects=terms.filter(t=>/^redirect=/i.test(t)),exps=terms.filter(t=>/^exp=/i.test(t));
    if(redirects.length>1||exps.length>1)throw new Stop('PERMERROR','The SPF record on '+key+' repeats a modifier.');
    const all=terms.find(t=>/^[+?~-]?all$/i.test(t));if(role!=='include')topAll=all?(/^[+?~-]/.test(all)?all:'+'+all).toLowerCase():null;
    const count=()=>{state.lookups++;if(state.lookups>MAX_LOOKUPS)throw new Stop('PERMERROR','The SPF record needs more than 10 DNS lookups (including nested includes). Receivers will treat it as an error. Remove or flatten some includes.');};
    for(const t of terms){const b=t.replace(qualifier,'');
      if(/^(?:include:|exists:|a(?:[:/]|$)|mx(?:[:/]|$)|ptr(?:[:/]|$))/i.test(b))count();
      if(/^include:/i.test(b)&&!b.includes('%'))await walk(b.slice(8),depth+1,[...chain,key],'include');
    }
    // redirect= applies only when the record has no "all" mechanism (RFC 7208 6.1).
    if(redirects.length&&!all){const to=redirects[0].slice(9);count();if(!to.includes('%'))await walk(to,depth+1,[...chain,key],'redirect');}
  }
  try{await walk(domain,0,[],'top');return out('VALID',null);}catch(e){if(e instanceof Stop)return out(e.result,e.why);return out('TEMPERROR','SPF evaluation failed unexpectedly.');}
}
/** Whether a given domain is reachable through the evaluated include chain (for example a
 *  provider's SPF domain). Presence in the chain is authorization evidence, not a pass. */
export const spfIncludes=(e:SpfEvaluation,domain:string)=>e.result==='VALID'&&e.domains.includes(domain.toLowerCase());

// DMARC identifier alignment (RFC 7489 3.1). Pure comparison of domains: it states whether a
// message signed/sent with these identifiers *would* align, never that a message did.
export function aligned(fromDomain:string,authDomain:string|null|undefined,mode:'r'|'s',organizational:(d:string)=>string|null){
  if(!authDomain)return false;const a=authDomain.toLowerCase().replace(/\.$/,''),f=fromDomain.toLowerCase().replace(/\.$/,'');
  if(mode==='s')return a===f;const oa=organizational(a),of=organizational(f);return !!oa&&oa===of;
}
