const assert=require('node:assert/strict');
module.exports=async function campaignScenarios({t,db,request,good,ws,other}){
  const prefix=`/workspaces/${ws}`,otherPrefix=`/workspaces/${other}`;let c,template,firstRevision,segment,verifiedSender;
  const {starterDocument}=require('../dist/campaigns/email-document');
  await t.test('campaign CRUD, original templates, metadata validation, tenant isolation and contributor roles',async()=>{
    const library=await good('analyst',prefix+'/templates');assert.equal(library.system.length,8);assert.equal(library.items.length,0);
    for(const route of ['/campaigns','/templates','/campaigns/senders','/campaigns/settings'])assert.equal((await request('stranger',prefix+route)).status,403);
    assert.equal((await request('analyst',prefix+'/campaigns','POST',{name:'No permission'})).status,403);
    c=await good('editor',prefix+'/campaigns','POST',{name:'QA editorial campaign',subject:'Hello {{first_name}}',preheader:'A useful update',document:starterDocument()});assert.equal(c.status,'DRAFT');assert.equal(c.version,1);assert.equal(c.createdBy,(await db.user.findUnique({where:{email:'editor@example.test'}})).id);assert.equal(c.updatedBy,c.createdBy);assert.ok(c.content.html.includes('<table'));
    firstRevision=(await good('owner',prefix+`/campaigns/${c.id}/revisions`)).items[0];assert.equal(firstRevision.version,1);
    assert.equal((await request('stranger',otherPrefix+`/campaigns/${c.id}`)).status,404);
    assert.equal((await request('editor',prefix+`/campaigns/${c.id}/approve`,'POST',{version:c.version})).status,403);
    for(const b of [{createdBy:'spoofed-actor'},{subject:'bad\r\nBcc: x@y.test'},{subject:'{{process.env}}'},{preheader:'{{unknown}}'},{status:'APPROVED'},{replyTo:'not-an-email'},{document:{...starterDocument(),html:'<script>'}}])assert.equal((await request('editor',prefix+`/campaigns/${c.id}`,'PATCH',{version:c.version,...b})).status,400);
    const foreign=await good('stranger',otherPrefix+'/segments','POST',{name:'Foreign campaign audience',filter:{logic:'AND',conditions:[{field:'status',operator:'equals',value:'SUBSCRIBED'}]}});
    assert.equal((await request('editor',prefix+`/campaigns/${c.id}`,'PATCH',{version:c.version,segmentId:foreign.id})).status,404);
  });
  await t.test('draft autosave revisions, concurrent conflict protection, restore and duplicate',async()=>{
    c=await good('editor',prefix+`/campaigns/${c.id}`,'PATCH',{version:c.version,preheader:'Autosaved preview'});assert.equal(c.version,2);
    const responses=await Promise.all([request('editor',prefix+`/campaigns/${c.id}`,'PATCH',{version:c.version,subject:'Concurrent A'}),request('owner',prefix+`/campaigns/${c.id}`,'PATCH',{version:c.version,subject:'Concurrent B'})]);assert.deepEqual(responses.map(r=>r.status).sort(),[200,409]);c=responses.find(r=>r.status===200).data;
    assert.equal((await good('owner',prefix+`/campaigns/${c.id}/revisions`)).total,3);
    c=await good('editor',prefix+`/campaigns/${c.id}/restore`,'POST',{version:c.version,revisionId:firstRevision.id});assert.equal(c.version,4);assert.equal(c.subject,'Hello {{first_name}}');
    const copy=await good('editor',prefix+`/campaigns/${c.id}/duplicate`,'POST');assert.notEqual(copy.id,c.id);assert.equal(copy.status,'DRAFT');assert.equal(copy.version,1);assert.equal(copy.content.document.blocks.length,c.content.document.blocks.length);
    const filtered=await good('analyst',prefix+'/campaigns?search=QA%20editorial&pageSize=1&sort=name&direction=asc');assert.equal(filtered.items.length,1);assert.equal(filtered.total,2);assert.ok(filtered.counts.DRAFT>=2);
  });
  await t.test('workspace templates create, duplicate, rename, optimistic updates and ownership restrictions',async()=>{
    template=await good('editor',prefix+'/templates','POST',{name:'QA welcome template',category:'Welcome email',description:'Original test content',document:c.content.document});assert.equal(template.version,1);
    assert.equal((await request('analyst',prefix+'/templates','POST',{name:'No',category:'Custom',document:c.content.document})).status,403);
    const ownedByOwner=await good('owner',prefix+'/templates','POST',{name:'Owner template',category:'Custom',document:c.content.document});
    assert.equal((await request('editor',prefix+`/templates/${ownedByOwner.id}`,'PATCH',{version:1,name:'Hijacked'})).status,403);
    assert.equal((await request('editor',prefix+`/templates/${ownedByOwner.id}`,'DELETE',{version:1})).status,403);
    const copy=await good('editor',prefix+'/templates','POST',{name:template.name+' copy',category:template.category,document:template.document});assert.notEqual(copy.id,template.id);
    template=await good('editor',prefix+`/templates/${template.id}`,'PATCH',{version:1,name:'Renamed QA template'});assert.equal(template.version,2);
    assert.equal((await request('editor',prefix+`/templates/${template.id}`,'PATCH',{version:1,name:'Stale'})).status,409);
    assert.equal((await request('stranger',otherPrefix+`/templates/${template.id}`,'DELETE',{version:2})).status,404);
    const rendered=await good('analyst',prefix+'/templates/preview','POST',{document:template.document});assert.match(rendered.html,/<table/);
    await good('editor',prefix+`/templates/${copy.id}`,'DELETE',{version:1});assert.ok(await db.emailTemplate.findUnique({where:{id:copy.id}}));
  });
  await t.test('campaign audience requires consent evidence, subscription and no suppression independently of verification',async()=>{
    const consent={source:'Campaign QA opt-in',occurredAt:new Date(Date.now()-2000).toISOString(),proof:'Isolated consent fixture'};
    for(const [name,status,recordConsent]of [['eligible','SUBSCRIBED',true],['suppressed','SUBSCRIBED',true],['pending','PENDING',false],['legacy','PENDING',false]])await good('owner',prefix+'/contacts','POST',{email:`campaign-${name}@example.test`,company:'Campaign QA',...(recordConsent?{status,consent}:{})});
    await good('owner',prefix+'/suppressions','POST',{email:'campaign-suppressed@example.test',reason:'manual'});
    await db.contact.updateMany({where:{workspaceId:ws,normalizedEmail:'campaign-legacy@example.test'},data:{status:'SUBSCRIBED',consentAt:new Date(),consentSource:'Legacy field without consent event',verificationStatus:'VALID'}});
    await db.contact.updateMany({where:{workspaceId:ws,normalizedEmail:'campaign-eligible@example.test'},data:{verificationStatus:'RISKY'}});
    segment=await good('editor',prefix+'/segments','POST',{name:'Campaign QA consented audience',filter:{logic:'AND',conditions:[{field:'company',operator:'equals',value:'Campaign QA'}]}});
    c=await good('editor',prefix+`/campaigns/${c.id}`,'PATCH',{version:c.version,segmentId:segment.id,senderName:'Campaign QA'});
    const audience=await good('analyst',prefix+`/campaigns/${c.id}/audience`);assert.equal(audience.matched,4);assert.equal(audience.eligible,1);assert.equal(audience.risky,1);assert.equal(audience.sample[0].email,'campaign-eligible@example.test');
    c=await good('editor',prefix+`/campaigns/${c.id}`,'PATCH',{version:c.version,verificationFilter:'VALID'});assert.equal((await good('owner',prefix+`/campaigns/${c.id}/audience`)).eligible,0);
    c=await good('editor',prefix+`/campaigns/${c.id}`,'PATCH',{version:c.version,verificationFilter:''});
    const ready=await good('owner',prefix+`/campaigns/${c.id}/validate`,'POST');assert.equal(ready.contentReady,true);assert.equal(ready.sendingReady,false);assert.equal(ready.deliveryEngineEnabled,false);assert.ok(ready.errors.some(e=>e.code==='SENDER_UNVERIFIED'));assert.ok(ready.errors.some(e=>e.code==='APPROVAL_REQUIRED'));
  });
  await t.test('approval binds exact revision, enforces roles and separation of duties, and records reviewer comments',async()=>{
    await good('owner',prefix+'/campaigns/settings','PATCH',{campaignSeparationOfDuties:true});
    assert.equal((await request('manager',prefix+'/campaigns/settings','PATCH',{campaignSeparationOfDuties:false})).status,403);
    c=await good('editor',prefix+`/campaigns/${c.id}/request-approval`,'POST',{version:c.version,comments:'Please review'});assert.equal(c.status,'IN_REVIEW');
    assert.equal((await request('editor',prefix+`/campaigns/${c.id}/approve`,'POST',{version:c.version})).status,403);
    assert.equal((await request('manager',prefix+`/campaigns/${c.id}/reject`,'POST',{version:c.version})).status,400);
    c=await good('manager',prefix+`/campaigns/${c.id}/reject`,'POST',{version:c.version,comments:'Please adjust the subject'});assert.equal(c.status,'CHANGES_REQUESTED');
    c=await good('owner',prefix+`/campaigns/${c.id}/request-approval`,'POST',{version:c.version});assert.equal((await request('owner',prefix+`/campaigns/${c.id}/approve`,'POST',{version:c.version})).status,403);
    c=await good('manager',prefix+`/campaigns/${c.id}/approve`,'POST',{version:c.version,comments:'Approved content'});assert.equal(c.status,'APPROVED');
    const history=await good('analyst',prefix+`/campaigns/${c.id}/history`);assert.equal(history.approvals.filter(a=>a.status==='APPROVED').length,1);assert.ok(history.approvals[0].reviewedBy);assert.ok(history.approvals[0].revisionId);
    assert.equal((await request('owner',prefix+`/campaigns/${c.id}/schedule`,'POST',{version:c.version,localDateTime:'2027-01-15T12:00',timezone:'UTC'})).status,400);
  });
  await t.test('verified sender gating, UTC schedule snapshots, reschedule and unschedule never send',async()=>{
    const domain=await db.sendingDomain.create({data:{workspaceId:ws,domain:'campaign-qa.example.test',status:'PENDING'}});verifiedSender=await db.senderAddress.create({data:{workspaceId:ws,sendingDomainId:domain.id,email:'updates@campaign-qa.example.test'}});
    const foreignDomain=await db.sendingDomain.create({data:{workspaceId:other,domain:'foreign-campaign-qa.example.test'}});const foreignSender=await db.senderAddress.create({data:{workspaceId:other,sendingDomainId:foreignDomain.id,email:'hello@foreign-campaign-qa.example.test'}});
    assert.equal((await request('editor',prefix+`/campaigns/${c.id}`,'PATCH',{version:c.version,senderAddressId:foreignSender.id})).status,404);
    c=await good('editor',prefix+`/campaigns/${c.id}`,'PATCH',{version:c.version,senderAddressId:verifiedSender.id});assert.equal(c.status,'DRAFT');
    c=await good('editor',prefix+`/campaigns/${c.id}/request-approval`,'POST',{version:c.version});c=await good('manager',prefix+`/campaigns/${c.id}/approve`,'POST',{version:c.version});
    assert.equal((await request('owner',prefix+`/campaigns/${c.id}/schedule`,'POST',{version:c.version,localDateTime:'2027-01-15T12:00',timezone:'Asia/Karachi'})).status,400);
    // Only isolated QA identities are marked verified to exercise the readiness path.
    await db.sendingDomain.update({where:{id:domain.id},data:{status:'VERIFIED',dnsVerifiedAt:new Date()}});await db.senderAddress.update({where:{id:verifiedSender.id},data:{verifiedAt:new Date()}});
    assert.equal((await request('editor',prefix+`/campaigns/${c.id}/schedule`,'POST',{version:c.version,localDateTime:'2027-01-15T12:00',timezone:'UTC'})).status,403);
    for(const local of ['2027-03-14T02:30','2027-11-07T01:30'])assert.equal((await request('manager',prefix+`/campaigns/${c.id}/schedule`,'POST',{version:c.version,localDateTime:local,timezone:'America/New_York'})).status,400);
    c=await good('manager',prefix+`/campaigns/${c.id}/schedule`,'POST',{version:c.version,localDateTime:'2027-01-15T12:00',timezone:'Asia/Karachi'});assert.equal(c.status,'SCHEDULED');assert.equal(c.scheduledAt,'2027-01-15T07:00:00.000Z');
    let h=await good('owner',prefix+`/campaigns/${c.id}/history`);assert.equal(h.schedules[0].snapshot.deliveryEngineEnabled,false);assert.equal(h.schedules[0].snapshot.estimatedRecipients,1);assert.ok(h.schedules[0].snapshot.html);
    c=await good('manager',prefix+`/campaigns/${c.id}/schedule`,'POST',{version:c.version,localDateTime:'2027-01-16T12:00',timezone:'UTC'});h=await good('owner',prefix+`/campaigns/${c.id}/history`);assert.equal(h.schedules.filter(s=>s.status==='SCHEDULED').length,1);assert.equal(h.schedules.filter(s=>s.status==='CANCELLED').length,1);
    c=await good('manager',prefix+`/campaigns/${c.id}/unschedule`,'POST',{version:c.version});assert.equal(c.status,'APPROVED');assert.equal(c.scheduledAt,null);assert.equal(await db.deliveryEvent.count({where:{workspaceId:ws}}),0);
  });
  await t.test('edits invalidate approval and schedules, cancellation requires explicit restoration and new review',async()=>{
    c=await good('owner',prefix+`/campaigns/${c.id}/schedule`,'POST',{version:c.version,localDateTime:'2027-01-15T12:00',timezone:'UTC'});
    c=await good('editor',prefix+`/campaigns/${c.id}`,'PATCH',{version:c.version,preheader:'New editorial change'});assert.equal(c.status,'DRAFT');assert.equal(c.approvedAt,null);assert.equal(c.scheduledAt,null);const h=await good('owner',prefix+`/campaigns/${c.id}/history`);assert.equal(h.approvals.filter(a=>a.status==='APPROVED').length,0);assert.equal(h.schedules.filter(s=>s.status==='SCHEDULED').length,0);
    assert.equal((await request('owner',prefix+`/campaigns/${c.id}/schedule`,'POST',{version:c.version,localDateTime:'2027-01-15T12:00',timezone:'UTC'})).status,409);
    c=await good('owner',prefix+`/campaigns/${c.id}/cancel`,'POST',{version:c.version});assert.equal(c.status,'CANCELLED');assert.equal((await request('editor',prefix+`/campaigns/${c.id}`,'PATCH',{version:c.version,name:'Bypass'})).status,409);
    assert.equal((await request('owner',prefix+`/campaigns/${c.id}/request-approval`,'POST',{version:c.version})).status,409);
    c=await good('editor',prefix+`/campaigns/${c.id}/restore`,'POST',{version:c.version,revisionId:firstRevision.id});assert.equal(c.status,'DRAFT');assert.equal((await good('owner',prefix+`/campaigns/${c.id}/validate`,'POST')).preparationReady,false);
  });
  await t.test('personalized sandbox preview and immutable local capture never claim external delivery',async()=>{
    const sample=await db.contact.findFirst({where:{workspaceId:ws,normalizedEmail:'campaign-eligible@example.test'}});await db.contact.update({where:{id:sample.id},data:{firstName:'<script>QA</script>'}});
    const preview=await good('analyst',prefix+`/campaigns/${c.id}/preview`,'POST',{contactId:sample.id});assert.equal(preview.externallySent,false);assert.equal(preview.subject,'Hello <script>QA</script>');assert.ok(preview.html.includes('&lt;script&gt;QA&lt;/script&gt;'));assert.ok(!preview.html.includes('<script>QA'));
    const foreign=await db.contact.findFirst({where:{workspaceId:other}});assert.equal((await request('owner',prefix+`/campaigns/${c.id}/preview`,'POST',{contactId:foreign.id})).status,404);
    const capture=await good('editor',prefix+`/campaigns/${c.id}/captures`,'POST',{version:c.version,contactId:sample.id,recipient:'qa@example.test'});assert.equal(capture.externallySent,false);assert.match(capture.label,/not sent/);assert.ok(capture.validation.errors.some(e=>e.code==='APPROVAL_REQUIRED'));
    const oldHtml=capture.html;c=await good('editor',prefix+`/campaigns/${c.id}`,'PATCH',{version:c.version,subject:'Changed after capture'});assert.equal((await good('owner',prefix+`/campaigns/${c.id}/history`)).captures[0].html,oldHtml);
    assert.equal((await request('analyst',prefix+`/campaigns/${c.id}/captures`,'POST',{version:c.version,recipient:'qa@example.test'})).status,403);
  });
  await t.test('campaign archive retains content, revisions, approval audit and customer data',async()=>{
    const contactsBefore=await db.contact.count({where:{workspaceId:ws}});assert.equal((await request('editor',prefix+`/campaigns/${c.id}`,'DELETE',{version:c.version})).status,403);await good('owner',prefix+`/campaigns/${c.id}`,'DELETE',{version:c.version});assert.equal((await request('owner',prefix+`/campaigns/${c.id}`)).status,404);assert.ok(await db.campaign.findUnique({where:{id:c.id}}));assert.ok(await db.campaignContent.findUnique({where:{campaignId:c.id}}));assert.ok(await db.campaignRevision.count({where:{campaignId:c.id}}));assert.equal(await db.contact.count({where:{workspaceId:ws}}),contactsBefore);assert.ok(await db.auditEvent.count({where:{workspaceId:ws,action:'campaign.archived'}}));
  });
};
