import { Temporal } from '@js-temporal/polyfill';
import { fail } from '../sending/security';

export const providers=['SMTP','GMAIL','CAPTURE','RESEND'];
export const definitions:Record<string,{label:string;denominator:string|null;source:string;note:string}>={
 TARGETED:{label:'Targeted recipients',denominator:null,source:'Durable recipient queue',note:'Unique prepared target recipients in the selected queued-date cohort. A larger historical segment membership count was not recorded and is not inferred.'},
 ELIGIBLE:{label:'Eligible at preparation',denominator:'TARGETED',source:'Consent/suppression-filtered queue preparation',note:'Queue recipients passed the preparation checks. Eligibility is rechecked at submission; this is not a claim of current consent.'},
 QUEUED:{label:'Queued now',denominator:'TARGETED',source:'Current durable recipient state',note:'Recipients still in QUEUED state within the selected queued-date cohort; deferred retries are shown separately.'},
 SUBMITTED:{label:'Submitted',denominator:'TARGETED',source:'Submission marker / completed transport attempt',note:'Unique recipients with a durable submission marker. An uncertain attempt is included; local capture is excluded.'},
 ACCEPTED_BY_RELAY:{label:'SMTP accepted',denominator:'SUBMITTED',source:'SMTP success response',note:'Relay acceptance is not recipient delivery or inbox placement.'},
 ACCEPTED_BY_PROVIDER:{label:'API accepted',denominator:'SUBMITTED',source:'Provider API success with message ID',note:'API acceptance is not recipient delivery. Gmail send-only access cannot confirm delivery.'},
 DELIVERED:{label:'Confirmed deliveries',denominator:'ACCEPTED',source:'Verified provider event',note:'Only an authenticated supported provider event establishes delivery. This is not inbox placement.'},
 DEFERRED:{label:'Deferred',denominator:'SUBMITTED',source:'Transport or verified provider deferral',note:'Unique recipients ever deferred, including attempts later accepted; does not add retries to recipient totals.'},
 HARD_BOUNCE:{label:'Hard bounces',denominator:'SUBMITTED',source:'Explicit SMTP 5.1.1 or signed provider hard bounce',note:'Permanent mailbox failure; suppression is audited separately.'},
 SOFT_BOUNCE:{label:'Soft bounces',denominator:'SUBMITTED',source:'Explicit temporary-mailbox enhanced code or verified soft-bounce event',note:'Temporary failure; generic policy deferrals do not prove a mailbox problem.'},
 REJECTED:{label:'Rejected',denominator:'SUBMITTED',source:'Explicit provider/API/SMTP rejection',note:'A rejection is not necessarily an invalid mailbox.'},
 FAILED:{label:'Failed',denominator:'TARGETED',source:'Durable failed attempt',note:'May include a failure before submission or a prior attempt that later succeeded.'},
 COMPLAINT:{label:'Confirmed complaints',denominator:'ACCEPTED',source:'Verified recipient-associated provider event',note:'Aggregate Postmaster spam rates are never attributed to a recipient.'},
 UNSUBSCRIBED:{label:'Unsubscribed',denominator:'ACCEPTED',source:'Valid unsubscribe capability or verified provider event',note:'Unique recipients who unsubscribed; separate from delivery and bounce facts.'},
 OPENED:{label:'Observed opens',denominator:'ACCEPTED',source:'Opt-in signed tracking pixel',note:'First non-obvious-bot image request; proxies and preloads cannot prove a human read.'},
 CLICKED:{label:'Observed clicks',denominator:'ACCEPTED',source:'Opt-in signed redirect',note:'First non-obvious-bot link request; automated security scanners may still be present.'},
 CAPTURED:{label:'Local captures',denominator:'TARGETED',source:'Local MIME renderer',note:'Prepared locally with no external submission.'},
 RATE_LIMITED:{label:'Rate limited',denominator:'SUBMITTED',source:'Observed provider rate-limit response',note:'Distinct affected recipients, not a quota-evasion opportunity.'},
 UNKNOWN:{label:'Uncertain outcome',denominator:'SUBMITTED',source:'Transport uncertainty / expired submitted lease',note:'Never automatically resent after possible provider acceptance.'},
};
export function dateRange(q:Record<string,string>,now=Date.now()){
 const timezone=q.timezone||'UTC';let start:Date,end:Date;
 try{const today=Temporal.Instant.fromEpochMilliseconds(now).toZonedDateTimeISO(timezone).toPlainDate();const from=Temporal.PlainDate.from(q.from||today.subtract({days:29}).toString()),to=Temporal.PlainDate.from(q.to||today.toString());start=new Date(from.toZonedDateTime({timeZone:timezone,plainTime:'00:00'}).epochMilliseconds);end=new Date(to.add({days:1}).toZonedDateTime({timeZone:timezone,plainTime:'00:00'}).epochMilliseconds);if(end<=start||end.getTime()-start.getTime()>367*86400000)throw Error();}catch{fail('Choose valid calendar dates, an IANA timezone, and a range no longer than 366 days');}
 const provider=q.provider||'';if(provider&&!providers.includes(provider))fail('Unsupported provider');
 const page=Number(q.page||1),pageSize=Number(q.pageSize||25);if(!Number.isSafeInteger(page)||page<1||page>100000||!Number.isSafeInteger(pageSize)||pageSize<1||pageSize>100)fail('Invalid pagination');
 return {start:start!,end:end!,timezone,provider,campaignId:q.campaignId||'',page,pageSize};
}
export function localDay(date:Date,timezone:string){return Temporal.Instant.fromEpochMilliseconds(date.getTime()).toZonedDateTimeISO(timezone).toPlainDate().toString();}
export function bounceCategory(code?:number|null,enhanced?:string|null,reason?:string|null){
 const value=String(enhanced||''),why=String(reason||'').toUpperCase();
 if(value==='5.1.1')return {category:'INVALID_RECIPIENT',kind:'HARD'};
 if(/^[45]\.2\.2$/.test(value))return {category:'MAILBOX_FULL',kind:value[0]==='4'?'SOFT':'PERMANENT_REJECTION'};
 if(/^4\.2\./.test(value))return {category:'TEMPORARY_MAILBOX',kind:'SOFT'};
 if(/AUTH|CREDENTIAL|5\.7\.[238]/.test(why+' '+value))return {category:'AUTHENTICATION',kind:'POLICY'};
 if(/RATE|QUOTA|THROTTL/.test(why))return {category:'RATE_LIMITED',kind:'POLICY'};
 if(/DNS|DOMAIN|^[45]\.4\./.test(why+' '+value))return {category:'DOMAIN_DNS',kind:'UNKNOWN'};
 if(/^5\.6\./.test(value)||/CONTENT|MESSAGE_REJECTED/.test(why))return {category:'CONTENT_REJECTION',kind:'PERMANENT_REJECTION'};
 if(/^5\.7\./.test(value)||/POLICY|BLOCK/.test(why))return {category:'POLICY_REJECTION',kind:'POLICY'};
 return {category:'UNKNOWN_FAILURE',kind:code&&code>=500?'PERMANENT_REJECTION':code&&code>=400?'TEMPORARY':'UNKNOWN'};
}
export function metricView(counts:Record<string,number>,availability:Record<string,boolean>){return Object.entries(definitions).map(([key,definition])=>{const available=availability[key]!==false,value=available?(counts[key]||0):null;const denominator=definition.denominator==='ACCEPTED'?(counts.ACCEPTED_BY_RELAY||0)+(counts.ACCEPTED_BY_PROVIDER||0):definition.denominator?(counts[definition.denominator]||0):null;return {key,...definition,available,value,numerator:value,denominatorCount:available?(['DELIVERED','COMPLAINT'].includes(key)?counts.SIGNED_ACCEPTED??counts.SMTP_ACCEPTED??0:denominator):null,rate:available&&!['DELIVERED','COMPLAINT'].includes(key)&&denominator&&value!==null&&value<=denominator?value/denominator:null};});}
export function safeCell(value:unknown){const s=String(value??'');return /^[\s]*[=+\-@\t\r]/.test(s)?"'"+s:s;}

export function supportsDeliveryEvents(relay:{mode:string;webhookProvider:string}){return relay.mode==='RESEND'?relay.webhookProvider==='resend':relay.mode==='SMTP'&&['signed','sendgrid'].includes(relay.webhookProvider)}
