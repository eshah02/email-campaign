'use client';
import { Badge } from '../../ui/primitives';
import { checkText, groupLabel, purposeHelp, recordKind, type RecordCheck } from './copy';

// One DNS record: what it is for, the host in the provider's short form and in full,
// the value, copy buttons and its current status (from the server's check groups).
export function RecordCard({record,index,check,onCopy}:{record:any;index:number;check?:RecordCheck;onCopy:(value:string,label:string)=>void}){
  const kind=recordKind(record),help=purposeHelp[kind]||purposeHelp['Email authentication'];
  const fallback:RecordCheck=record.status==='verified'?{group:'ok',code:'PROVIDER_VERIFIED'}:record.status==='failed'?{group:'needs_fixing',code:'PROVIDER_FAILED'}:{group:'waiting',code:'PROVIDER_PENDING'};
  const c=check||fallback,g=groupLabel[c.group]||groupLabel.waiting;
  // Legacy badge words kept for status values reported without a server check.
  const label=check?g.label:record.status==='verified'?'Verified':record.status==='failed'?'Needs attention':'Waiting for verification';
  const short=record.relativeHost&&record.relativeHost!==(record.host||record.name)?record.relativeHost:null;
  return <article className={'dns-record dns-record-'+c.group} aria-labelledby={'dns-record-title-'+index}>
    <header className="dns-record-head"><h4 id={'dns-record-title-'+index}>{help.title}<span className="dns-record-purpose">{record.purpose!==kind&&kind!=='DMARC'?' · '+record.purpose:''}</span></h4><Badge status={check?g.badge:record.status==='verified'?'VERIFIED':record.status==='failed'?'FAILED':'PENDING'}>{label}</Badge></header>
    <p className="dns-record-help">{help.help}</p>
    <dl className="dns-record-grid"><div><dt>Type</dt><dd><span className="dns-type">{record.type}</span></dd></div>{record.priority!==null&&record.priority!==undefined&&<div><dt>Priority</dt><dd>{record.priority}</dd></div>}<div><dt>TTL</dt><dd>Default</dd></div>
      <div className="dns-record-wide"><dt>Name</dt><dd className="dns-value-row"><span className="dns-host"><code className="dns-value">{short||record.name}</code>{short&&<small className="dns-host-full">Full name: <code>{record.host}</code></small>}</span><button type="button" className="button button-secondary dns-copy" aria-label={'Copy record '+(index+1)+' name'} onClick={()=>onCopy(short||record.name,'Name '+(index+1))}>Copy name</button></dd></div>
      <div className="dns-record-wide"><dt>Value</dt><dd className="dns-value-row"><details className="dns-value-toggle"><summary>Show value</summary><code className="dns-value">{record.value}</code></details><button type="button" className="button button-secondary dns-copy" aria-label={'Copy record '+(index+1)+' value'} onClick={()=>onCopy(record.value,'Value '+(index+1))}>Copy value</button></dd></div></dl>
    {check&&<p className={'dns-record-status dns-record-status-'+c.group} role={c.group==='needs_fixing'?'note':undefined}>{checkText[c.code]||'Status not available yet. Check again shortly.'}</p>}
  </article>;
}
