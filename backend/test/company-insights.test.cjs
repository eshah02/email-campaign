const {test}=require('node:test'),assert=require('node:assert/strict');
const {technicalText}=require('../dist/company/insights.service.js');
test('engine audit actions get a readable fallback name in the audit log',()=>{
  assert.equal(technicalText('sending.job-created'),'Sending job created.');
  assert.equal(technicalText('workspace.invitation.accepted'),'Workspace invitation accepted.');
  assert.equal(technicalText('company.domain.added'),'Domain added.');
  assert.equal(technicalText(''),'System event.');
  for(const a of ['audience.segment.saved','sending.pause','auth.mfa_enabled'])assert.doesNotMatch(technicalText(a),/_|\.\w/);
});
