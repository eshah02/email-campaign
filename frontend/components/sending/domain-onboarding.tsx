'use client';
import { FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { api, errorCode } from '../../lib/api';
import { Dialog } from '../ui/dialog';
import { Badge, Icon } from '../ui/primitives';
import { ViewPlans } from '../billing/subscription-prompt';
import { ago, checkText, friendlyError, groupLabel, isBusyMessage, providerErrors, recordKind, stage, type RecordCheck } from './domain-setup/copy';
import { initialProvider, ProviderGuide } from './domain-setup/provider-guide';
import { ReadinessSummary } from './domain-setup/readiness-summary';
import { RecordCard } from './domain-setup/record-card';
import { SpfMergePanel } from './domain-setup/spf-merge';
import { useAutoCheck } from './domain-setup/use-auto-check';

// Phase 7B guided setup: eight steps inside the existing dialog. Every success state
// (ownership, authentication, readiness, mailbox) comes from the server; the client
// only chooses which step to show and maps codes to plain words.
const STEPS=['Add your domain','Verify ownership','Email authentication','Check your records','Domain summary','Sender email','Confirm your mailbox','Complete'];

export function DomainOnboarding({workspaceId,domainId,onClose,onChange}:{workspaceId:string;domainId?:string;onClose:()=>void;onChange:()=>Promise<void>}){
  const base=`/workspaces/${workspaceId}/sending`;
  const setError=(text:string,cause?:unknown)=>{setErrorText(text);setErrCode(cause?errorCode(cause):undefined)};
  const failText=(e:unknown)=>{const code=errorCode(e);return (code&&providerErrors[code])||friendlyError((e as Error).message)};
  const [config,setConfig]=useState<any>(null),[data,setData]=useState<any>(null),[busy,setBusy]=useState(false),[error,setErrorText]=useState(''),[errCode,setErrCode]=useState<string|undefined>(),[notice,setNotice]=useState(''),[copied,setCopied]=useState(''),[nextCheck,setNextCheck]=useState(0),[clock,setClock]=useState(Date.now()),[step,setStep]=useState(0),[hint,setHint]=useState(''),[providerChoice,setProviderChoice]=useState<string|undefined>(undefined);
  const panel=useRef<HTMLDivElement>(null),stageRef=useRef<string>('');
  const done=progress(data);
  const reachable=(i:number)=>!!data&&(i<=4||i===5&&!!data.relayId&&data.phase==='ACTIVE'&&!!data.ownershipVerified||i===6&&data.senders?.length>0||i===7&&!!data.domainAuthenticated);
  const show=(next:any,jump=true)=>{setData(next);if(jump){const d=progress(next),i=d.findIndex(x=>!x);setStep(Math.max(1,i<0?7:i))}};
  useEffect(()=>{let alive=true;
    api(base+'/onboarding').then(v=>{if(alive)setConfig(v)}).catch(e=>{if(alive)setError(failText(e),e)});
    if(domainId)api(base+'/onboarding/'+encodeURIComponent(domainId)).then(v=>{if(alive)show(v)}).catch(e=>{if(alive)setError(failText(e),e)});
    const timer=setInterval(()=>setClock(Date.now()),1000);return()=>{alive=false;clearInterval(timer)};
  // eslint-disable-next-line react-hooks/exhaustive-deps
  },[base,domainId]);
  useEffect(()=>{panel.current?.focus()},[step]);
  // `busy` covers only the wizard's own request. The dashboard behind the dialog refreshes afterwards:
  // holding `busy` through that refresh left controls looking ready while they ignored Enter and clicks.
  async function run(work:()=>Promise<void>){if(busy)return;setBusy(true);setError('');setNotice('');let ok=false;try{await work();ok=true}catch(e){setError(failText(e),e)}finally{setBusy(false)}if(ok)await onChange().catch(e=>setError(failText(e),e))}
  async function start(e:FormEvent<HTMLFormElement>){e.preventDefault();const domain=String(new FormData(e.currentTarget).get('domain')||'');await run(async()=>show(await api(base+'/onboarding',{method:'POST',body:JSON.stringify({domain})})));}
  // Shared by the manual button and automatic checks; never throws.
  const check=useCallback(async()=>{
    if(!data)return;setError('');
    try{const next=await api(base+'/onboarding/'+data.id+'/check',{method:'POST',body:'{}'});setData(next);setNextCheck(Date.now()+15000);setNotice('');
      if(stageRef.current!==next.stage){stageRef.current=next.stage;await onChange().catch(()=>undefined)}}
    catch(e){const m=(e as Error).message;if(isBusyMessage(m))setNotice('A check is already running. Results will appear shortly.');else setError(failText(e),e)}
  },[base,data,onChange]);
  const autoActive=step===3&&!!data&&!data.domainAuthenticated&&data.state!=='SUPPORT_REQUIRED'&&!data.lastError?.includes('RECONCILIATION');
  const auto=useAutoCheck({active:autoActive,run:check});
  // Keyboard users: never strand focus outside the dialog when a control becomes unavailable.
  useEffect(()=>{if(busy||auto.checking)return;const d=panel.current?.closest('[role="dialog"]'),a=document.activeElement;if(panel.current&&d&&(!a||a===document.body||!d.contains(a)))panel.current.focus()},[busy,auto.checking,data]);
  async function refresh(){await run(async()=>setData(await api(base+'/onboarding/'+data.id)))}
  async function copy(value:string,label:string){try{await navigator.clipboard.writeText(value);setCopied(label)}catch{setError('Copy is unavailable in this browser. Select the displayed value and copy it manually.')}}
  async function sender(e:FormEvent<HTMLFormElement>){e.preventDefault();const f=new FormData(e.currentTarget);await run(async()=>{await api(base+'/identities',{method:'POST',body:JSON.stringify({email:String(f.get('email')),displayName:String(f.get('displayName')),postalAddress:String(f.get('postalAddress')),sendingDomainId:data.id,relayId:data.relayId})});setData(await api(base+'/onboarding/'+data.id));setStep(6);setNotice('Sender saved. Next, confirm you can open this mailbox. No email has been sent yet.')})}
  async function confirm(id:string){await run(async()=>{await api(base+'/identities/'+id+'/verify',{method:'POST',body:'{}'});setNotice('Confirmation submitted. Open that mailbox and use the link, then choose Refresh sender status. Submission is not proof of delivery.')})}
  const wait=Math.max(0,Math.ceil((nextCheck-clock)/1000)),checkBlocked=busy||auto.checking||wait>0||data?.state==='SUPPORT_REQUIRED',checks:Record<string,RecordCheck>=data?.checks||{};
  const records:any[]=data?.records||[],ownership=records.find(r=>r.key==='ownership'||r.purpose==='Domain ownership'),others=records.filter(r=>r!==ownership);
  const groups=(['needs_fixing','waiting','couldnt_check','ok'] as const).map(g=>({g,items:records.map((r,i)=>({r,i,c:checks[r.key]})).filter(x=>x.c?.group===g)}));
  const st=stage(data?.stage),go=(i:number)=>{if(reachable(i)){setError('');setNotice('');setStep(i)}};
  const nav=(back:number|null,next:number|null,label='Continue')=><div className="onboarding-actions onboarding-step-nav">{back!==null&&<button type="button" className="button button-quiet" onClick={()=>go(back)}>Back</button>}{next!==null&&<button type="button" className="button button-primary onboarding-primary" disabled={!reachable(next)} onClick={()=>go(next)}>{label}</button>}</div>;
  const recordList=(list:any[])=>list.map(r=><RecordCard key={r.key||r.type+':'+r.name} record={r} index={records.indexOf(r)} check={checks[r.key]} onCopy={(v,l)=>void copy(v,l)}/>);
  const messages=<>{error&&<p role="alert" className="campaign-alert campaign-alert-error">{error}</p>}{error&&<ViewPlans code={errCode}/>}{notice&&<p role="status" className="onboarding-notice">{notice}</p>}{copied&&<p role="status" className="onboarding-copied">Copied {copied}.</p>}</>;
  return <Dialog onClose={onClose} className="domain-onboarding-dialog"><div className="modal-heading"><div><span className="eyebrow">YOUR BUSINESS SENDING DOMAIN</span><h2 id="modal-heading">Set up your sending domain</h2><p className="onboarding-subtitle">{data?<>{data.domain} · <span className="onboarding-stage">{st.label}</span></>:'Prove you own the domain, add its email records, then confirm the mailbox you will send from.'}</p></div><button className="icon-button" aria-label="Close domain setup" onClick={onClose}><Icon name="close"/></button></div>
    <div className="onboarding-content">
    {!config?<>{error?<><p role="alert" className="campaign-alert campaign-alert-error">{error}</p><ViewPlans code={errCode}/></>:<p role="status" className="onboarding-help">Checking setup availability...</p>}</>:!config.available?<p role="status" className="onboarding-notice">Your administrator must configure managed sending before you can continue. No API keys or provider passwords are needed from you.</p>:<>
      <nav aria-label="Setup steps"><ol className="onboarding-steps onboarding-steps-8">{STEPS.map((label,i)=>{const isDone=i===0?!!data:done[i],current=i===step;return <li key={label} className={(isDone?'is-done ':'')+(current?'is-current':'')}><button type="button" className="onboarding-step-button" disabled={!current&&!(i===0&&!data)&&!reachable(i)} aria-current={current?'step':undefined} onClick={()=>go(i)}><span className="onboarding-step-index" aria-hidden="true">{isDone?'✓':i+1}</span><span>{label}</span>{isDone&&<span className="sr-only"> (complete)</span>}</button></li>})}</ol></nav>
      <p className="onboarding-step-count" aria-live="polite">Step {step+1} of {STEPS.length}: {STEPS[step]}</p>
      <div ref={panel} tabIndex={-1} className="onboarding-body" aria-busy={busy||auto.checking}>
      {data?.lastError&&<p role="alert" className="onboarding-notice onboarding-notice-warning">{providerErrors[data.lastError]||'Setup needs an administrator to review it.'}</p>}

      {step===0&&(!data?<form onSubmit={start} className="onboarding-form">
        <h3>Connect your sending domain</h3>
        <div className="onboarding-field"><div className="onboarding-label-row"><label htmlFor="onboarding-domain">Business domain</label><span className="onboarding-required" aria-hidden="true">Required</span></div><input id="onboarding-domain" className="onboarding-input" name="domain" aria-label="Business domain" aria-describedby={'onboarding-domain-help'+(hint?' onboarding-domain-hint':'')} required maxLength={253} placeholder="company.com" autoComplete="off" spellCheck={false} disabled={busy} onChange={e=>{const v=e.target.value;setHint(v.includes('@')?'Enter only the part after the @, for example company.com.':/^[a-z]+:\/\//i.test(v)||v.includes('/')?'Enter only the domain, without https:// or a path.':'')}}/><p id="onboarding-domain-help" className="onboarding-help">Enter a domain your business owns, for example company.com or news.company.com. Free email domains like gmail.com cannot be used.</p>{hint&&<p id="onboarding-domain-hint" className="onboarding-help onboarding-hint">{hint}</p>}</div>
        {messages}
        <p className="onboarding-note"><Icon name="shield"/><span>We will guide you through proving ownership and setting up email. You will never need to copy API keys or webhook secrets.</span></p>
        <div className="onboarding-actions"><button className="button button-primary onboarding-primary" disabled={busy}>{busy?'Adding domain...':'Continue with guided setup'}</button></div></form>
        :<section className="onboarding-section" aria-label="Domain added"><h3>Domain added</h3><p><strong>{data.domain}</strong> is saved to this workspace. To use a different domain, close setup and start again.</p>{nav(null,1)}</section>)}

      {data&&step===1&&<section className="onboarding-section" aria-label="Verify ownership"><h3>Verify domain ownership</h3>
        <p>Add this TXT record where you manage your domain’s DNS. It proves you control <strong>{data.domain}</strong> and does not change your website or existing email.</p>
        {ownership&&<section aria-label="Ownership record" className="dns-records">{recordList([ownership])}</section>}
        <ProviderGuide detected={data.provider} value={providerChoice??initialProvider(data.provider)} onSelect={setProviderChoice}/>{messages}
        {nav(0,data.ownershipVerified?2:3,data.ownershipVerified?'Continue':'I’ve added it, check now')}</section>}

      {data&&step===2&&<section className="onboarding-section" aria-label="Email authentication"><h3>Set up email authentication</h3>
        <ul className="auth-explainer"><li><strong>SPF</strong> tells receiving mail servers which services are allowed to send email for your domain.</li><li><strong>DKIM</strong> adds a digital signature to your emails so receivers can confirm they really came from your domain.</li><li><strong>DMARC</strong> tells receiving mail servers what to do with email that fails these checks, and helps protect your domain from spoofing.</li></ul>
        {!data.ownershipVerified&&<p role="status" className="onboarding-notice">The email provider’s SPF and DKIM records appear here after your domain ownership is confirmed.</p>}
        <SpfMergePanel hosts={data.spf||[]} onCopy={(v,l)=>void copy(v,l)}/>
        {others.length>0?<section aria-label="Required domain records" className="dns-records">{recordList(others)}</section>:data.ownershipVerified&&<p className="onboarding-help">Check your records to load the email provider’s records.</p>}
        {data.dmarcPolicy&&<p className="onboarding-help">Existing DMARC policy found at _dmarc.{data.dmarcPolicy.domain}{data.dmarcPolicy.inherited?' (inherited from your main domain)':''}: p={data.dmarcPolicy.policy}. Keep it; do not add a second policy.</p>}
        <p className="onboarding-help">Copy each record exactly. If a host already has an SPF record, edit it instead of adding another. Leave TTL at its default.</p>
        {data.ownershipVerified&&<ProviderGuide detected={data.provider} value={providerChoice??initialProvider(data.provider)} onSelect={setProviderChoice}/>}{messages}
        {nav(1,3)}</section>}

      {data&&step===3&&<section className="onboarding-section" aria-label="Check your records"><h3>Check your records</h3>
        <p className="onboarding-last-checked">{ago(data.lastCheckedAt,clock)}{data.lastCheckedAt&&data.checkFresh===false?' — results are out of date':''}</p>
        <div className="onboarding-actions onboarding-actions-start"><button type="button" className="button button-primary onboarding-primary" aria-disabled={checkBlocked} onClick={()=>{if(!checkBlocked)void auto.checkNow()}}>{auto.checking?'Checking...':wait?'Check again in '+wait+'s':'Check my records'}</button></div>
        <p className="onboarding-help" role="status">{data.domainAuthenticated?'All required records are confirmed.':autoActive&&!auto.stopped?'We will check again automatically every minute while this page is open, for up to 15 minutes.':auto.stopped?'We’ve stopped checking automatically. Check again when you’ve made changes.':''}</p>
        {groups.filter(x=>x.items.length).map(({g,items})=><section key={g} className={'check-group check-group-'+g} aria-label={groupLabel[g].label}><h4><Badge status={groupLabel[g].badge}>{groupLabel[g].label}</Badge> {items.length} record{items.length===1?'':'s'}</h4><ul>{items.map(({r,c}:any)=><li key={r.key}><strong>{recordKind(r)}</strong> <code>{r.relativeHost||r.name}</code>: {checkText[c.code]||'Status not available yet.'}</li>)}</ul></section>)}
        <p className="onboarding-help">DNS changes can take from a few minutes to a few hours to appear. “Waiting for DNS” is normal right after you add a record; “Needs fixing” means the record must be corrected.</p>{messages}
        {nav(2,4,data.domainAuthenticated?'Continue to summary':'See summary')}</section>}

      {data&&step===4&&<section className="onboarding-section" aria-label="Domain summary"><h3>Domain summary</h3><ReadinessSummary data={data}/>{messages}{nav(3,5,'Set up your sender')}</section>}

      {data&&step===5&&<section aria-label="Sender setup" className="onboarding-section"><h3>Choose your sender email</h3>
        <p>Use an existing mailbox on {data.domain} that you can open. EmailGenZ does not create mailboxes. Your business postal address is included in campaign emails.</p>
        {!data.senders?.length&&data.otherSenders?.length>0&&<div className="onboarding-notice" role="note"><strong>Existing sender identities for this domain</strong>{data.otherSenders.map((s:any)=><p key={s.id}>{s.email}: {s.disabled?'disabled':'linked to a different connection'}. Review it in Sender identities instead of creating it again.</p>)}</div>}
        {data.senders?.length?<><ul className="sender-list">{data.senders.map((s:any)=><li className="sender-row" key={s.id}><div className="sender-row-main"><strong>{s.email}</strong><span>{s.displayName||''}</span></div><Badge status={s.verificationStatus==='MAILBOX_CONFIRMED'?'MAILBOX_CONFIRMED':'PENDING'}>{s.verificationStatus==='MAILBOX_CONFIRMED'?'Mailbox confirmed':'Mailbox not confirmed'}</Badge></li>)}</ul>{nav(4,6,'Confirm your mailbox')}</>
        :<form onSubmit={sender} className="onboarding-form"><div className="onboarding-field"><div className="onboarding-label-row"><label htmlFor="onboarding-sender-name">Sender name</label><span className="onboarding-required" aria-hidden="true">Required</span></div><input id="onboarding-sender-name" className="onboarding-input" name="displayName" required maxLength={200} placeholder="Alex at Your Company"/></div>
          <div className="onboarding-field"><div className="onboarding-label-row"><label htmlFor="onboarding-sender-email">From email</label><span className="onboarding-required" aria-hidden="true">Required</span></div><input id="onboarding-sender-email" className="onboarding-input" name="email" type="email" required defaultValue={data.suggestedFrom} aria-describedby="onboarding-sender-email-help"/><p id="onboarding-sender-email-help" className="onboarding-help">Must end with @{data.domain} and be a mailbox you can open.</p></div>
          <div className="onboarding-field"><div className="onboarding-label-row"><label htmlFor="onboarding-sender-address">Business postal address</label><span className="onboarding-required" aria-hidden="true">Required</span></div><input id="onboarding-sender-address" className="onboarding-input" name="postalAddress" required maxLength={500} placeholder="Company, street, city, postal code, country"/></div>
          {messages}
          <div className="onboarding-actions"><button type="button" className="button button-quiet" onClick={()=>go(4)}>Back</button><button className="button button-primary onboarding-primary" disabled={busy}>Save sender address</button></div></form>}
        {data.senders?.length>0&&messages}</section>}

      {data&&step===6&&<section aria-label="Confirm your sender mailbox" className="onboarding-section"><h3>Confirm your sender mailbox</h3>
        <p className="onboarding-notice" role="note">This only proves you can open this mailbox. It does not test SPF, DKIM or DMARC, and it does not make your domain authenticated. Testing domain authentication with a real message will be added later.</p>
        <ul className="sender-list">{(data.senders||[]).map((s:any)=>{const confirmed=s.verificationStatus==='MAILBOX_CONFIRMED',suspended=!confirmed&&(!!s.disabled||s.verificationStatus==='SUSPENDED');return <li className="sender-row" key={s.id}><div className="sender-row-main"><strong>{s.email}</strong><span>{confirmed?'Mailbox confirmed.':suspended?'This sender is suspended. Review it in Sender identities.':'Open this mailbox to confirm it belongs to you.'}</span></div><Badge status={confirmed?'MAILBOX_CONFIRMED':suspended?'SUSPENDED':'PENDING'}>{confirmed?'Confirmed':suspended?'Suspended':'Pending'}</Badge>{!confirmed&&!suspended&&<button className="button button-secondary sender-row-action" disabled={busy||!data.confirmationAvailable} onClick={()=>void confirm(s.id)}>Email me a confirmation link</button>}</li>})}</ul>
        {!data.confirmationAvailable&&(data.senders||[]).some((s:any)=>s.verificationStatus!=='MAILBOX_CONFIRMED')&&<p className="onboarding-help">Confirmation emails are unavailable while sending is paused or not yet authorized. Your sender is saved.</p>}
        {messages}
        <div className="onboarding-actions onboarding-step-nav"><button type="button" className="button button-quiet" onClick={()=>go(5)}>Back</button><button className="button button-quiet" disabled={busy} onClick={()=>void refresh()}>Refresh sender status</button><button type="button" className="button button-primary onboarding-primary" disabled={!reachable(7)} onClick={()=>go(7)}>Continue</button></div></section>}

      {data&&step===7&&<section aria-label="Setup complete" className="onboarding-section onboarding-complete">
        {data.readyToSend?<><h3>Your sending domain is ready!</h3><p>{data.domain} passed every required check. Each campaign still needs its own approval and consenting recipients. Authentication results on a real delivered message are not tested yet.</p><div className="onboarding-actions onboarding-actions-start"><a className="button button-primary onboarding-primary" href="#campaigns" onClick={onClose}>Create a campaign</a></div></>
        :data.domainAuthenticated?<><h3>Your domain is set up</h3><p>Sending is currently paused by your administrator or platform. Nothing will be sent until every requirement below is met.</p><ul className="readiness-blockers">{(data.blockers||[]).map((b:any)=><li key={b.code}>{b.message}</li>)}</ul><div className="onboarding-actions onboarding-actions-start"><button type="button" className="button button-primary onboarding-primary" disabled aria-describedby="onboarding-complete-reason">Create a campaign</button></div><p id="onboarding-complete-reason" className="onboarding-help">Campaign creation unlocks for sending once the items above are resolved.</p></>
        :<><h3>Not finished yet</h3><p>Your domain is not authenticated yet. Return to the summary to see what is missing.</p>{nav(4,null)}</>}{messages}</section>}
      </div></>}
    </div>
  </Dialog>;
}

// Completion per step, from server fields only. Mailbox confirmation (step 7) never
// contributes to steps 2–5; "authenticated" comes only from domainAuthenticated.
export function progress(data:any):boolean[]{
  if(!data)return [false,false,false,false,false,false,false,false];
  const checks=data.checks||{},auth=(data.records||[]).filter((r:any)=>r.key!=='ownership'&&r.purpose!=='Domain ownership');
  const recordsOk=auth.length>0&&auth.every((r:any)=>checks[r.key]?checks[r.key].group==='ok':r.status==='verified');
  const confirmed=(data.senders||[]).some((s:any)=>s.verificationStatus==='MAILBOX_CONFIRMED');
  return [true,!!data.ownershipVerified,recordsOk,!!data.domainAuthenticated,!!data.domainAuthenticated,(data.senders||[]).length>0,confirmed,!!data.readyToSend];
}
