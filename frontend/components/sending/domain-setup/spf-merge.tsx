'use client';

const refusal:Record<string,string>={
  TOO_MANY_LOOKUPS:'Combining these records would exceed the SPF limit of 10 DNS lookups. Ask whoever manages your domain to simplify the existing record first.',
  TOO_LONG:'The combined record would be too long for one DNS string. Ask whoever manages your domain to combine them.',
  REDIRECT_PRESENT:'Your existing record uses a redirect, so it cannot be combined safely here. Ask whoever manages your domain to add the entries below.',
  NOT_SINGLE_RECORD:'Combine all SPF records at this host into one record that includes the entries below.',
  NOTHING_TO_ADD:'Your existing record already includes what is needed.',
};

// Existing-SPF guidance (read-only). EmailGenZ never writes DNS: this explains what
// to change in the customer's existing record, and never suggests a second record.
export function SpfMergePanel({hosts,onCopy}:{hosts:any[];onCopy:(value:string,label:string)=>void}){
  const conflicts=(hosts||[]).filter(h=>['SPF_MERGE_REQUIRED','SPF_MULTIPLE'].includes(h.classification));
  if(!conflicts.length)return null;
  return <section className="spf-merge" aria-label="Existing SPF record found">{conflicts.map((h,i)=>{
    const required=String(h.required||'').split(/\s+/).filter((t:string)=>t&&t!=='v=spf1'&&!/^[+?~-]?all$/i.test(t));
    return <div key={h.host} className="spf-merge-item">
      <h4>{h.classification==='SPF_MULTIPLE'?'More than one SPF record found':'An SPF record already exists'}</h4>
      <p>{h.classification==='SPF_MULTIPLE'?'This host has more than one SPF record, which makes all of them fail. Combine them into a single record.':'This host already has an SPF record. Edit that record; do not add a second one.'} Host: <code>{h.host}</code></p>
      <dl className="spf-merge-grid">
        <div><dt>Existing record{h.existing.length>1?'s':''}</dt><dd>{h.existing.map((v:string)=><code key={v} className="dns-value">{v}</code>)}</dd></div>
        <div><dt>Must be included</dt><dd><code className="dns-value">{required.join(' ')}</code></dd></div>
        {h.suggestion?.ok?<div><dt>Suggested combined record</dt><dd className="dns-value-row"><code className="dns-value">{h.suggestion.value}</code><button type="button" className="button button-secondary dns-copy" aria-label={'Copy suggested SPF record '+(i+1)} onClick={()=>onCopy(h.suggestion.value,'suggested SPF record')}>Copy</button></dd></div>
          :<div><dt>Suggested combined record</dt><dd>{refusal[h.suggestion?.reason]||refusal.NOT_SINGLE_RECORD}</dd></div>}
      </dl>
      {h.suggestion?.ok&&<p className="onboarding-help">Check this with whoever manages your domain before saving. We only count the DNS lookups written directly in this record; records it includes can add more, and SPF allows 10 in total.</p>}
      <ol className="spf-merge-steps"><li>Open the existing TXT record that starts with <code>v=spf1</code> at this host.</li><li>Add the entries under “Must be included” just before <code>~all</code> or <code>-all</code>. Keep everything else.</li><li>Save the record. Do not create a second SPF record.</li><li>Come back here and check your records.</li></ol>
    </div>})}</section>;
}
