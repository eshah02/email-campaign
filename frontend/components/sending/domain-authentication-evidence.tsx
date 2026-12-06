'use client';
import { useState } from 'react';

const human=(value:string)=>value.toLowerCase().replaceAll('_',' ');
const VERDICT:Record<string,string>={PASS:'passed (DMARC pass with aligned DKIM)',PARTIAL:'partly passed (DMARC passed through SPF only)',FAIL:'failed',INCONCLUSIVE:'inconclusive',WRONG_DOMAIN:'not checked: the test message came from another domain'};
// Phase 7D: message alignment is shown only from a received test message's Authentication-Results; DNS
// records alone never count as authenticated.
function alignmentText(received:any){
  if(!received)return 'not evaluated. Send a test message from this domain and check its headers below.';
  const when=received.checkedAt?new Date(received.checkedAt).toLocaleString():'';
  return `${VERDICT[received.verdict]||human(String(received.verdict))}${when?` (test message checked ${when}; headers supplied by your workspace)`:''}.`;
}
export function DomainAuthenticationEvidence({domain,onCheckMessage}:{domain:any;onCheckMessage?:(headers:string)=>Promise<void>}) {
  const connections=domain.authentication?.connections||[];
  const policy=domain.dnsEvidence?.dmarcPolicy,advisories:any[]=domain.dnsEvidence?.advisories||[],received=domain.dnsEvidence?.receivedMessage;
  const [headers,setHeaders]=useState(''),[checking,setChecking]=useState(false);
  return <div className="sending-evidence" aria-label="Domain authentication evidence">
    <p><strong>Ownership: </strong>{domain.status==='VERIFIED'&&!domain.disabledAt?'Ownership verified':'Needs attention — verify your EmailGenZ ownership TXT record'}</p>
    <p>DNS probes show publication only. SPF at the From domain is not a universal provider requirement. Do not add a second SPF record.</p>
    {policy&&<p>DMARC policy: {policy.policy} at _dmarc.{policy.domain}{policy.inherited?' (inherited)':''}. SPF alignment: {policy.spfAlignment==='s'?'strict':'relaxed'}; DKIM alignment: {policy.dkimAlignment==='s'?'strict':'relaxed'}.</p>}
    <p>Message alignment: {alignmentText(received)}</p>
    {received?.reasons?.length>0&&<ul aria-label="Test message findings">{received.reasons.map((r:string)=><li key={r}>{r}</li>)}</ul>}
    {advisories.length>0&&<div aria-label="Recommended improvements"><p><strong>Recommended improvements</strong> (your domain works without these):</p><ul>{advisories.map(a=><li key={a.code}>{a.message}</li>)}</ul></div>}
    {!connections.length&&<p>Provider verification: not evaluated. Connect and test your sending provider.</p>}
    {connections.map((c:any)=><div key={c.relayId}>
      <p><strong>{c.provider}: {human(c.status)}</strong></p>
      <p>Provider verification: {human(c.providerVerification)}. Authentication: {human(c.authentication)}.</p>
      <p>{c.message}</p>
      {!!c.providerRecords?.length&&<p>Provider-reported records: {c.providerRecords.map((r:any)=>`${r.purpose} ${r.type} at ${r.name}: ${r.status}`).join('; ')}.</p>}
      <p>{c.campaignReadiness}</p>
    </div>)}
    {onCheckMessage&&<button type="button" className="button button-secondary" aria-expanded={checking} onClick={()=>setChecking(v=>!v)}>Check a test message</button>}
    {onCheckMessage&&checking&&<div role="group" aria-label="Check a test message">
      <p>Send a message from an address at {domain.domain} to a mailbox you own, open it, and copy its original headers (Gmail: Show original; Outlook: View message source). Only the receiving mailbox's authentication results are used, and only a summary is saved.</p>
      <label>Message headers<textarea rows={6} maxLength={100000} value={headers} onChange={e=>setHeaders(e.target.value)} spellCheck={false}/></label>
      <button type="button" className="button button-secondary" disabled={!headers.trim()} onClick={()=>void onCheckMessage(headers)}>Check headers</button>
    </div>}
  </div>;
}
