'use client';
import { Badge } from '../../ui/primitives';
import { checkText, groupLabel, recordKind, type RecordCheck } from './copy';

// Step 5: three panels, all driven by server flags. "Authenticated" comes only from
// domainAuthenticated and "Ready to send" only from readyToSend. Mailbox status is
// shown under readiness and never as authentication.
export function ReadinessSummary({data}:{data:any}){
  const checks:Record<string,RecordCheck>=data.checks||{};
  const blockers:any[]=data.blockers||[];
  const own=checks.ownership||{group:data.ownershipVerified?'ok':'waiting',code:data.ownershipVerified?'OWNERSHIP_FOUND':'OWNERSHIP_NOT_VISIBLE'};
  const auth=(data.records||[]).filter((r:any)=>r.key!=='ownership').map((r:any)=>({r,c:checks[r.key]}));
  const row=(label:string,c:RecordCheck|undefined,key:string)=>{const g=groupLabel[c?.group||'waiting'];return <li key={key} className="readiness-row"><span>{label}</span><Badge status={g.badge}>{g.label}</Badge>{c&&<small>{checkText[c.code]||''}</small>}</li>};
  const domainB=blockers.filter(b=>b.group==='domain'),others=blockers.filter(b=>b.group!=='domain');
  return <div className="readiness-summary">
    <section className="readiness-panel" aria-label="Domain ownership"><h4>Domain ownership</h4><ul>{row(data.domain,own,'own')}</ul></section>
    <section className="readiness-panel" aria-label="Email authentication"><h4>Email authentication</h4>
      <p className={'readiness-flag '+(data.domainAuthenticated?'is-on':'')} role="status">{data.domainAuthenticated?'Domain authenticated':data.stage==='NEEDS_FRESH_CHECK'?'Needs a fresh check':'Not authenticated yet'}</p>
      <ul>{auth.map(({r,c}:any,i:number)=>row(recordKind(r)+(r.purpose&&recordKind(r)!==r.purpose&&recordKind(r)!=='DMARC'?' ('+r.purpose+')':''),c,'a'+i))}</ul>
      {domainB.length>0&&<ul className="readiness-blockers">{domainB.map(b=><li key={b.code}>{b.message}</li>)}</ul>}
      <p className="onboarding-help">Based on your published DNS records and the email provider’s verification. Records included inside your SPF record are not checked, and SPF, DKIM and DMARC results on a real delivered message (alignment) are not tested yet.</p>
    </section>
    <section className="readiness-panel" aria-label="Sending readiness"><h4>Sending readiness</h4>
      <p className={'readiness-flag '+(data.readyToSend?'is-on':'')} role="status">{data.readyToSend?'Ready to send':'Not ready to send yet'}</p>
      {others.length>0?<ul className="readiness-blockers">{others.map(b=><li key={b.code}>{b.message}</li>)}</ul>:!data.readyToSend&&domainB.length>0?<p className="onboarding-help">Finish email authentication first.</p>:null}
      <p className="onboarding-help">Each campaign still needs its own approval and consenting recipients.</p>
    </section>
  </div>;
}
