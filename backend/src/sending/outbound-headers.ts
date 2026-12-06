import type { SendMailOptions } from 'nodemailer';
// Phase 7D (K-S8): the dispatch worker passes the campaign recipient's ID to the provider adapters in
// this header, so the Resend adapter can bind its submission envelope to the recipient. It is an
// in-process carrier only: it exposed an internal ID (and the old product name) to every recipient.
// Every adapter removes it before a message leaves the process. Provider correlation does not use
// it: SMTP and Gmail correlate by Message-ID, Resend by its tags and email ID.
export const RECIPIENT_CONTEXT_HEADER='X-CampaignOS-Recipient-ID';
const isInternal=(name:string)=>name.toLowerCase()===RECIPIENT_CONTEXT_HEADER.toLowerCase();
/** The recipient ID carried by the message, if any. */
export function recipientContext(message:SendMailOptions):string|undefined{
  const h=message.headers;if(!h||typeof h!=='object'||Array.isArray(h))return undefined;
  for(const [k,v] of Object.entries(h))if(isInternal(k)&&typeof v==='string')return v;return undefined;
}
/** Plain header map without internal headers (undefined when nothing remains). */
export function outboundHeaders(headers:SendMailOptions['headers']):Record<string,string>|undefined{
  if(!headers||typeof headers!=='object'||Array.isArray(headers))return undefined;
  const out:Record<string,string>={};for(const [k,v] of Object.entries(headers))if(!isInternal(k)&&typeof v==='string')out[k]=v;
  return Object.keys(out).length?out:undefined;
}
/** The message as it may leave the process. */
export function outboundMessage(message:SendMailOptions):SendMailOptions{
  if(!message.headers)return message;const headers=outboundHeaders(message.headers);const {headers:_,...rest}=message;return headers?{...rest,headers}:rest;
}
