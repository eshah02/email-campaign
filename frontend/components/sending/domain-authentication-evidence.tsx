'use client';

const human=(value:string)=>value.toLowerCase().replaceAll('_',' ');
export function DomainAuthenticationEvidence({domain}:{domain:any}) {
  const connections=domain.authentication?.connections||[];
  const policy=domain.dnsEvidence?.dmarcPolicy;
  return <div className="sending-evidence" aria-label="Domain authentication evidence">
    <p><strong>Ownership: </strong>{domain.status==='VERIFIED'&&!domain.disabledAt?'Ownership verified':'Needs attention — verify your Campaign Genz ownership TXT record'}</p>
    <p>DNS probes show publication only. SPF at the From domain is not a universal provider requirement. Do not add a second SPF record.</p>
    {policy&&<p>DMARC policy: {policy.policy} at _dmarc.{policy.domain}{policy.inherited?' (inherited)':''}. SPF alignment: {policy.spfAlignment==='s'?'strict':'relaxed'}; DKIM alignment: {policy.dkimAlignment==='s'?'strict':'relaxed'}. Actual message alignment: not evaluated.</p>}
    {!connections.length&&<p>Provider verification: not evaluated. Connect and test your sending provider.</p>}
    {connections.map((c:any)=><div key={c.relayId}>
      <p><strong>{c.provider}: {human(c.status)}</strong></p>
      <p>Provider verification: {human(c.providerVerification)}. Authentication: {human(c.authentication)}. Message alignment: not evaluated.</p>
      <p>{c.message}</p>
      {!!c.providerRecords?.length&&<p>Provider-reported records: {c.providerRecords.map((r:any)=>`${r.purpose} ${r.type} at ${r.name}: ${r.status}`).join('; ')}.</p>}
      <p>{c.campaignReadiness}</p>
    </div>)}
  </div>;
}
