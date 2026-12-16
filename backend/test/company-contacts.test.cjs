const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const C=require('../dist/company/contacts.service.js');
const {companyListOwner,companyDispatchRule}=require('../dist/sending/company-rules.js');
const {compileRules}=require('../dist/audience/rules.js');
const {plainMessage}=require('../dist/company/plain-errors.js');
const {ACTIVITY_TEXT}=require('../dist/company/activity.js');
const {companyCopy,DISPATCH_TEXT,dispatchText}=require('../dist/company/copy.js');
const W='00000000-0000-4000-8000-0000000000c1',U='00000000-0000-4000-8000-0000000000d1';
const JARGON=/\b(workspace|segment|ownerKey|tag|suppression|SMTP|Resend|DNS|uuid|null|undefined|JSON|API)\b|[A-Z]{3,}_[A-Z_]+/i;

test('the owner rule limits a list to one member’s private contacts and rejects anything else',()=>{
  assert.deepEqual(compileRules({field:'owner',operator:'equals',value:U},W),{workspaceId:W,ownerKey:U});
  const both=compileRules({logic:'AND',conditions:[{field:'owner',operator:'equals',value:U},{field:'status',operator:'equals',value:'SUBSCRIBED'}]},W);
  assert.deepEqual(both,{workspaceId:W,AND:[{ownerKey:U},{status:'SUBSCRIBED'}]});
  for(const value of ['',' ','not-a-user',42,null,{}]) assert.throws(()=>compileRules({field:'owner',operator:'equals',value},W),e=>e.getStatus()===400);
  assert.throws(()=>compileRules({field:'owner',operator:'contains',value:U},W),e=>e.getStatus()===400);
});

test('the sending engine recognises only lists limited to one member',()=>{
  const owned={logic:'AND',conditions:[{field:'owner',operator:'equals',value:U},{field:'status',operator:'equals',value:'SUBSCRIBED'}]};
  assert.equal(companyListOwner(owned),U);
  assert.equal(companyListOwner({field:'owner',operator:'equals',value:U}),U);
  assert.equal(companyListOwner({field:'status',operator:'equals',value:'SUBSCRIBED'}),null,'a list of the whole company is refused');
  assert.equal(companyListOwner({logic:'OR',conditions:owned.conditions}),null,'an OR group could reach other people’s contacts');
  assert.equal(companyListOwner({logic:'AND',conditions:[{logic:'AND',conditions:owned.conditions}]}),null,'the rule must be at the top level');
  assert.equal(companyListOwner(null),null);assert.equal(companyListOwner(undefined),null);
});

test('the company rule blocks a send whose frozen list is not limited to one member',async()=>{
  const tx={subscription:{findMany:async()=>[]},workspace:{findUnique:async()=>({kind:'COMPANY'})},companyEntitlementGrant:{findFirst:async()=>({features:['company.access','company.sending'],expiresAt:new Date(Date.now()+86400000),revokedAt:null,dailySendLimit:100,monthlySendLimit:1000,maxDomains:3,maxPeople:10})},
    workspaceSubscription:{findUnique:async()=>null},companyMemberSettings:{findUnique:async()=>({canSend:true,requiresApproval:false})},companySendingPolicy:{findUnique:async()=>null},membership:{findUnique:async()=>({role:'OWNER'})},sendRateBucket:{findUnique:async()=>null}};
  const job=(audienceFilter)=>({workspaceId:W,actorUserId:U,snapshot:{audienceFilter}});
  const scoped=await companyDispatchRule(tx,job({logic:'AND',conditions:[{field:'owner',operator:'equals',value:U}]}),false);
  assert.ok(!scoped.errors.includes('COMPANY_LIST_UNSCOPED'),JSON.stringify(scoped.errors));
  const open=await companyDispatchRule(tx,job({field:'status',operator:'equals',value:'SUBSCRIBED'}),false);
  assert.ok(open.errors.includes('COMPANY_LIST_UNSCOPED'));
  assert.ok(DISPATCH_TEXT.COMPANY_LIST_UNSCOPED&&dispatchText('COMPANY_LIST_UNSCOPED')===DISPATCH_TEXT.COMPANY_LIST_UNSCOPED);
});

test('manual lists are found by their internal tag; other lists are not manual',()=>{
  const tag=C.LIST_TAG_PREFIX+'1b2c3d4e-0000-4000-8000-000000000001';
  assert.equal(C.manualListTag({logic:'AND',conditions:[{field:'owner',operator:'equals',value:U},{field:'tag',operator:'equals',value:tag}]}),tag);
  assert.equal(C.manualListTag({logic:'AND',conditions:[{field:'owner',operator:'equals',value:U},{field:'tag',operator:'equals',value:'winter'}]}),null);
  assert.equal(C.manualListTag({field:'status',operator:'equals',value:'SUBSCRIBED'}),null);assert.equal(C.manualListTag(null),null);
});

test('file columns are suggested from common headings',()=>{
  assert.deepEqual(C.suggestMapping(['Email','First name','Last name']),{email:'Email',firstName:'First name',lastName:'Last name'});
  assert.deepEqual(C.suggestMapping(['E-mail address','given_name','Surname','Phone']),{email:'E-mail address',firstName:'given_name',lastName:'Surname'});
  assert.deepEqual(C.suggestMapping(['Name','Work mail']),{email:'Work mail',firstName:'Name'});
  assert.deepEqual(C.suggestMapping(['Phone','City']),{});
});

test('contact transfer moves only the departing member’s contacts and re-points their lists',async()=>{
  const calls=[];const lists=[{id:'l1',filterJson:{logic:'AND',conditions:[{field:'owner',operator:'equals',value:'from'},{field:'status',operator:'equals',value:'SUBSCRIBED'}]}},{id:'l2',filterJson:{logic:'AND',conditions:[{field:'owner',operator:'equals',value:'other'}]}},{id:'l3',filterJson:null}];
  const tx={$executeRaw:async(strings,...values)=>{calls.push({sql:strings.join('?'),values});return 7;},segment:{findMany:async()=>lists,update:async(a)=>{calls.push(a);}}};
  assert.equal(await C.transferContacts(tx,W,'from','to'),7);
  assert.match(calls[0].sql,/UPDATE "Contact" SET "ownerKey"/);assert.match(calls[0].sql,/NOT IN \(SELECT "normalizedEmail"/,'an address the new owner already has stays put (no duplicate is created)');
  assert.deepEqual(calls[0].values,['to',W,'from',W,'to']);
  assert.equal(calls.length,2,'only the departing member’s list changes');
  assert.deepEqual(calls[1],{where:{id:'l1'},data:{filterJson:{logic:'AND',conditions:[{field:'owner',operator:'equals',value:'to'},{field:'status',operator:'equals',value:'SUBSCRIBED'}]}}});
});

test('file import messages from the shared file reader are rewritten in plain words',()=>{
  for(const m of ['Choose a CSV or XLSX file','Invalid file encoding or file over 5 MB','File must be between 1 byte and 5 MB','CSV must be UTF-8 text','CSV contains binary data','Maximum 10,000 rows','File requires a header and 1–10,000 rows','Maximum 100 columns','Use 1–100 unique, nonempty column headers','A data row has more columns than the header','Malformed CSV quoting','Unterminated quoted field','Cell exceeds 10,000 characters','Formula cells are not accepted; upload values only','Invalid XLSX archive','Unable to read XLSX workbook','Invalid or encrypted workbook','Expanded workbook exceeds 20 MB','Invalid owner','Invalid tags']){
    const p=plainMessage(m);assert.ok(p,m);assert.doesNotMatch(p,/XLSX archive|workbook|nonempty|UTF-8 text/i,m);
  }
});

test('contact, list and do-not-email copy is plain, and every new action has an activity sentence',()=>{
  const keys=['noContactPermission','contactOwnerInvalid','contactNotFound','contactEmailInvalid','contactNameInvalid','contactExists','contactLimitReached','contactLimitInvalid','contactAdded','contactAddedButBlocked','consentRequired','consentSourceInvalid','chooseContacts','importMappingInvalid','importRowEmailInvalid','importRowEmailMissing','importRowNameTooLong','importRowRepeated','importOverLimit','suppressionAdded','suppressionRemoved','suppressionNotFound','suppressionPermanent','listInvalid','listKindInvalid','listShareAdminOnly','listShareOwnOnly','manualListOnly'];
  for(const k of keys){assert.ok(companyCopy[k],k);assert.doesNotMatch(companyCopy[k],JARGON,k);}
  for(const t of [...Object.values(C.CONTACT_STATUS_TEXT),...Object.values(C.SUPPRESSION_REASON_TEXT),C.DO_NOT_EMAIL_TEXT]) assert.doesNotMatch(t,JARGON,t);
  const src=['contacts.service.ts','campaigns.service.ts','employees.service.ts'].map(f=>fs.readFileSync(path.join(__dirname,'../src/company',f),'utf8')).join('\n');
  const actions=[...src.matchAll(/audit\([^,]+, [^,]+, [^,]+, (?:add [?] )?'([a-z_.]+)'(?: : '([a-z_.]+)')?/g)].flatMap(m=>[m[1],m[2]]).filter(a=>a&&!a.endsWith('.'));
  for(const a of ['contact.added','contact.removed','contact.imported','list.contacts_added','list.contacts_removed','suppression.added','suppression.removed']) assert.ok(actions.includes(a),'audited: '+a);
  const names={person:()=>'Jane',address:()=>'a@b.c'};
  for(const a of actions){const f=ACTIVITY_TEXT['company.'+a];assert.ok(f,'activity sentence for '+a);const line=f('Sam',{count:3,added:2,name:'Winter'},names);assert.match(line,/^Sam .*\.$/,a);assert.doesNotMatch(line,JARGON,a);}
});

test('employees cannot share lists, and a list is always limited to its creator',()=>{
  const src=fs.readFileSync(path.join(__dirname,'../src/company/campaigns.service.ts'),'utf8');
  assert.match(src,/\{ field: 'owner', operator: 'equals', value: c\.userId \}/,'every company list starts with the owner rule');
  assert.match(src,/visibility === 'COMPANY' && !c\.isAdmin\) bad\(companyCopy\.listShareAdminOnly/);
  assert.match(src,/async setListVisibility\(c: CompanyContext, id: unknown, input: unknown\) \{\n    requireAdmin\(c\);/);
});
