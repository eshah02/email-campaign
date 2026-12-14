import { HttpException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Temporal } from '@js-temporal/polyfill';
const bad=(message:string):never=>{throw new HttpException({message},400);};
export function compileRules(raw:unknown,w:string):Prisma.ContactWhereInput {
 let count=0;const maxRules=Math.min(100,Math.max(1,Number(process.env.SEGMENT_MAX_RULES)||50)),maxDepth=Math.min(8,Math.max(1,Number(process.env.SEGMENT_MAX_DEPTH)||5));
 function visit(x:any,depth:number):Prisma.ContactWhereInput {
  if(!x||typeof x!=='object'||Array.isArray(x)||depth>maxDepth||++count>maxRules)bad('Segment exceeds rule or depth limits');
  if(x.conditions!==undefined){if(Object.keys(x).some(k=>!['logic','conditions'].includes(k))||!['AND','OR'].includes(x.logic??'AND')||!Array.isArray(x.conditions)||!x.conditions.length)bad('Use a nonempty AND/OR group');return {[x.logic??'AND']:x.conditions.map((c:any)=>visit(c,depth+1))};}
  if(Object.keys(x).some(k=>!['field','operator','value'].includes(k))||typeof x.field!=='string'||typeof x.operator!=='string')bad('Invalid rule');
  const {field:f,operator:o,value:v}=x;
  // Company Campaign Sending: private company contacts belong to one member (Contact.ownerKey = user id).
  if(f==='owner'&&o==='equals'){if(typeof v!=='string'||!/^[0-9a-f-]{36}$/i.test(v))bad('Invalid owner');return {ownerKey:v};}
  if(f==='suppressed'&&o==='equals'){if(typeof v!=='boolean')bad('Expected boolean');return {suppressed:v};}
  const string=()=>{if(typeof v!=='string'||v.length>500)bad('Expected a bounded text value');return v as string;};
  if(['email','firstName','lastName','company','country','source','consentSource'].includes(f)&&['equals','contains','not_equals','starts_with'].includes(o)){const s=string(),filter={ [o==='starts_with'?'startsWith':o==='not_equals'?'equals':o]:s,mode:'insensitive'};return o==='not_equals'?{NOT:{[f]:filter}} as any:{[f]:filter} as any;}
  if(f.startsWith('custom.')){const key=f.slice(7);if(!/^[a-zA-Z0-9_-]{1,80}$/.test(key)||['constructor','prototype','__proto__'].includes(key))bad('Invalid custom field key');if(['equals','contains'].includes(o)){string();return {customFields:{path:[key],...(o==='equals'?{equals:v}:{string_contains:v})}};}if(['number_gt','number_lt','boolean_equals'].includes(o)){if(o==='boolean_equals'?typeof v!=='boolean':typeof v!=='number'||!Number.isFinite(v))bad('Invalid custom field type');return {customFields:{path:[key],...(o==='boolean_equals'?{equals:v}:o==='number_gt'?{gt:v}:{lt:v})}};}}
  if(['status','verificationStatus'].includes(f)&&o==='equals'){const allowed=f==='status'?['SUBSCRIBED','UNSUBSCRIBED','PENDING','BOUNCED','COMPLAINED']:['PENDING','VALID','INVALID','RISKY','UNKNOWN','ERROR'];if(!allowed.includes(v))bad('Invalid classification');return {[f]:v};}
  if(['createdAt','updatedAt','consentAt','verifiedAt'].includes(f)&&['before','after','exists'].includes(o)){if(o==='exists'){if(typeof v!=='boolean'||['createdAt','updatedAt'].includes(f))bad('Existence requires a nullable date and boolean');return {[f]:v?{not:null}:null} as any;}const s=string();try{if(/^\d{4}-\d{2}-\d{2}$/.test(s))Temporal.PlainDate.from(s,{overflow:'reject'});else Temporal.Instant.from(s);}catch{bad('Use a valid ISO date with an explicit timezone');}return {[f]:{[o==='before'?'lt':'gt']:new Date(s)}};}
  if(f==='tag'&&['equals','not_equals','any','all'].includes(o)){const values=['any','all'].includes(o)?v:[string()];if(!Array.isArray(values)||!values.length||values.length>30||values.some((s:any)=>typeof s!=='string'||!s.trim()||s.length>120))bad('Invalid tags');const clauses=values.map((s:string)=>({tags:{some:{workspaceId:w,tag:{workspaceId:w,normalizedName:s.trim().toLowerCase()}}}}));return o==='not_equals'?{NOT:clauses[0]}:o==='all'?{AND:clauses}:{OR:clauses};}
  if(f==='staticSegment'&&['member','not_member'].includes(o)){string();const relation={segmentMembers:{some:{workspaceId:w,segmentId:v,segment:{workspaceId:w,filterJson:{equals:Prisma.DbNull}}}}};return o==='member'?relation:{NOT:relation};}
  if(['syntaxValid','mxFound','isDisposable','isRoleBased'].includes(f)&&o==='equals'){if(typeof v!=='boolean')bad('Expected boolean');return {verificationEvidence:{path:[f],equals:v}};}
  if(f==='campaignActivity'&&o==='observed'){if(!v||typeof v!=='object'||typeof v.campaignId!=='string'||!['TARGETED','SUBMITTED','ACCEPTED_BY_PROVIDER','ACCEPTED_BY_RELAY','DELIVERED','HARD_BOUNCE','UNSUBSCRIBED','OPENED','CLICKED'].includes(v.event))bad('Invalid observed campaign event');return {campaignRecipients:{some:{workspaceId:w,job:{workspaceId:w,campaignId:v.campaignId},...(v.event==='TARGETED'?{}:{analyticsEvents:{some:{workspaceId:w,campaignId:v.campaignId,eventType:v.event}}})}}};}
  if(f==='automationActivity'&&o==='observed'){if(!v||typeof v!=='object'||typeof v.workflowId!=='string'||v.workflowId.length>100||!['ENROLLED','COMPLETED','FAILED','REACHED_STEP','TAGGED'].includes(v.event))bad('Invalid automation event');if(v.event==='REACHED_STEP'&&(typeof v.nodeId!=='string'||v.nodeId.length>100))bad('Step required');return {automationEnrollments:{some:{workspaceId:w,workflowId:v.workflowId,...(['COMPLETED','FAILED'].includes(v.event)?{status:v.event}:v.event==='REACHED_STEP'?{executions:{some:{nodeId:v.nodeId,status:'SUCCEEDED'}}}:v.event==='TAGGED'?{executions:{some:{nodeType:'add_tag',status:'SUCCEEDED'}}}:{})}}};}
  return bad('Unsupported field or operator');
 }
 return {workspaceId:w,...visit(raw,1)};
}
