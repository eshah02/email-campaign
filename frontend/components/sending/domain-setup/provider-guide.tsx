'use client';
import { useState } from 'react';

// Static "Where do I add this?" guidance. No automatic connection to any provider.
// Menu names change over time, so the text says so and stays general.
const guides:Record<string,{name:string;steps:string[];host:string;notes:string[]}>={
  cloudflare:{name:'Cloudflare',steps:['Sign in and open your domain.','Go to DNS, then Records.','Choose Add record and pick the record type shown below.'],host:'Enter the short name. Cloudflare adds your domain for you. Use @ for the domain itself.',notes:['For CNAME records, set Proxy status to “DNS only” (grey cloud).','Paste TXT values without extra quotes.','Leave TTL on Auto.']},
  godaddy:{name:'GoDaddy',steps:['Sign in and open My Products, then Domains.','Select the domain and open DNS (Manage DNS).','Choose Add New Record.'],host:'Enter the short name in Name. GoDaddy adds your domain for you. Use @ for the domain itself.',notes:['Leave TTL at its default.','Edit an existing SPF record instead of adding a second one.']},
  namecheap:{name:'Namecheap',steps:['Sign in and open Domain List.','Choose Manage next to the domain, then Advanced DNS.','Choose Add New Record.'],host:'Enter the short name in Host. Namecheap adds your domain for you. Use @ for the domain itself.',notes:['Leave TTL on Automatic.','If your domain uses other nameservers, add the records wherever those point.']},
  hostinger:{name:'Hostinger',steps:['Sign in to hPanel and open Domains.','Select the domain and open DNS / Nameservers.','Add a new record under Manage DNS records.'],host:'Enter the short name. Hostinger adds your domain for you. Use @ for the domain itself.',notes:['Leave TTL at its default.']},
  route53:{name:'Amazon Route 53',steps:['Open Route 53, then Hosted zones.','Select the hosted zone for your domain.','Choose Create record.'],host:'Enter the short name in Record name; the console shows your domain after it.',notes:['Wrap TXT values in double quotes.','Long TXT values may need to be split into quoted strings of 255 characters or fewer.']},
  vercel:{name:'Vercel',steps:['Open your Vercel dashboard, then Domains.','Select the domain and open DNS Records.','Add the record.'],host:'Enter the short name. Vercel adds your domain for you. Leave it empty or use @ for the domain itself.',notes:['Leave TTL at its default.']},
  squarespace:{name:'Squarespace Domains (formerly Google Domains)',steps:['Sign in and open Domains.','Select the domain and open DNS, then DNS settings.','Under Custom records, add the record.'],host:'Enter the short name in Host. Squarespace adds your domain for you. Use @ for the domain itself.',notes:['Leave TTL at its default.']},
  other:{name:'Other provider',steps:['Sign in where you manage your domain (often where you bought it).','Look for DNS, DNS records, DNS zone or Zone editor.','Add a new record of the type shown below.'],host:'Most providers want only the short name and add your domain for you. If yours asks for the full name, use the full name shown under each record.',notes:['Never enter your domain twice (for example send.company.com.company.com).','Leave TTL at its default unless your administrator advises otherwise.','Ask whoever manages your website if you do not have access.']},
};
const order=['cloudflare','godaddy','namecheap','hostinger','route53','vercel','squarespace','other'];

export const initialProvider=(detected?:{id?:string}|null)=>detected?.id&&guides[detected.id]?detected.id:'other';
// Manual selection is the fallback when detection fails (or is wrong). The wizard may own
// the choice so it is kept between steps; otherwise the component keeps its own.
export function ProviderGuide({detected,value,onSelect}:{detected?:{id:string;name:string;url:string|null}|null;value?:string;onSelect?:(id:string)=>void}){
  const [own,setOwn]=useState(initialProvider(detected));
  const id=value&&guides[value]?value:own,setId=(v:string)=>{setOwn(v);onSelect?.(v)};
  const g=guides[id];
  return <section className="provider-guide" aria-label="Where do I add this?">
    <div className="provider-guide-head"><h4>Where do I add this?</h4>
      <label className="provider-guide-select"><span>DNS provider</span><select value={id} onChange={e=>setId(e.target.value)} aria-label="DNS provider">{order.map(k=><option key={k} value={k}>{guides[k].name}{k!=='other'&&k===detected?.id?' (detected)':''}</option>)}</select></label></div>
    <p className="onboarding-help">{detected?.id&&detected.id!=='other'?'We detected '+detected.name+' from your domain’s nameservers.':'We could not identify your DNS provider. Pick it from the list, or follow the general steps.'} Menus change from time to time; look for the closest match.</p>
    <ol className="provider-guide-steps">{g.steps.map(s=><li key={s}>{s}</li>)}</ol>
    <p><strong>Host / Name: </strong>{g.host}</p>
    <ul className="onboarding-checklist">{g.notes.map(n=><li key={n}>{n}</li>)}</ul>
    {detected?.url&&id===detected.id&&<a href={detected.url} target="_blank" rel="noopener noreferrer" className="button button-secondary onboarding-provider-link">Open {detected.name}</a>}
  </section>;
}
