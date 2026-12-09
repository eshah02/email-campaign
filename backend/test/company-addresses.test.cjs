const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {addressStatus,ADDRESS_STATUS_TEXT}=require('../dist/company/addresses.service.js');
const base={email:'news@acme.example',disabledAt:null,verificationStatus:'MAILBOX_CONFIRMED',verifiedAt:new Date(),confirmationHash:null,confirmationExpiresAt:null,classifiedEmail:'news@acme.example',ownerConfirmedByUserId:null,ownerConfirmedEmail:'news@acme.example',mailboxType:'SHARED',assignedUserId:null};

test('address status follows the sending engine confirmation rules',()=>{
  assert.equal(addressStatus(base),'READY');
  assert.equal(addressStatus({...base,disabledAt:new Date()}),'OFF');
  assert.equal(addressStatus({...base,ownerConfirmedEmail:null}),'NEEDS_CONFIRMATION','a shared mailbox must be confirmed after classification');
  assert.equal(addressStatus({...base,verifiedAt:null,verificationStatus:'PENDING',confirmationHash:'h',confirmationExpiresAt:new Date(Date.now()+60000)}),'WAITING_FOR_CONFIRMATION');
  assert.equal(addressStatus({...base,verifiedAt:null,verificationStatus:'PENDING',confirmationHash:'h',confirmationExpiresAt:new Date(Date.now()-60000)}),'NEEDS_CONFIRMATION','an expired link needs a new confirmation');
  assert.equal(addressStatus({...base,mailboxType:null}),'NEEDS_CONFIRMATION','unclassified addresses are never ready');
  const personal={...base,email:'jane@acme.example',classifiedEmail:'jane@acme.example',mailboxType:'PERSONAL',assignedUserId:'u1',ownerConfirmedByUserId:'u1',ownerConfirmedEmail:'jane@acme.example'};
  assert.equal(addressStatus(personal),'READY');
  assert.equal(addressStatus({...personal,ownerConfirmedByUserId:'admin'}),'NEEDS_CONFIRMATION','only the employee can confirm their own address');
  for(const v of Object.values(ADDRESS_STATUS_TEXT))assert.doesNotMatch(v.title+' '+v.detail,/\b(sender identity|grant|relay|workspace|classif)/i);
});

test('Phase C: company senders hold grants through the standard sender roles; company Editors and Analysts never do',()=>{
  const src=fs.readFileSync(path.join(__dirname,'../src/sending/sender-authorization.ts'),'utf8');
  assert.match(src,/if \(!SENDER_GRANT_ROLES\.includes\(member\.role\)\) fail\(/,'no company exception: Campaign Managers are already sender roles');
  assert.doesNotMatch(src,/member\.role === 'EDITOR'/,'the pre-Phase C company Employee (EDITOR) exception is gone');
  assert.match(src,/export const SENDER_GRANT_ROLES = \['OWNER', 'ADMIN', 'CAMPAIGN_MANAGER'\];/,'the role list itself is unchanged');
});
