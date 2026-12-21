const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const L=require('../dist/legal/legal.js');
const root=path.join(__dirname,'..','..');

test('backend and frontend carry the same legal version, a real calendar date',()=>{
  const front=fs.readFileSync(path.join(root,'frontend/lib/legal.ts'),'utf8').match(/export const LEGAL_VERSION = '([^']+)'/)?.[1];
  assert.equal(front,L.LEGAL_VERSION);
  assert.match(L.LEGAL_VERSION,/^\d{4}-\d{2}-\d{2}$/);
  assert.equal(new Date(L.LEGAL_VERSION+'T00:00:00Z').toISOString().slice(0,10),L.LEGAL_VERSION);
});

test('acceptance needs an explicit true and the exact current version',()=>{
  const status=fn=>{try{fn();return 200;}catch(e){return e.getStatus();}};
  assert.equal(status(()=>L.requireLegalAcceptance(undefined)),400);
  assert.equal(status(()=>L.requireLegalAcceptance({})),400);
  for(const acceptTerms of ['true',1,'yes',null])assert.equal(status(()=>L.requireLegalAcceptance({acceptTerms,legalVersion:L.LEGAL_VERSION})),400);
  assert.equal(status(()=>L.requireLegalAcceptance({acceptTerms:true})),409);
  assert.equal(status(()=>L.requireLegalAcceptance({acceptTerms:true,legalVersion:'2000-01-01'})),409);
  assert.equal(status(()=>L.requireLegalAcceptance({acceptTerms:true,legalVersion:L.LEGAL_VERSION})),200);
});

test('legal state reports when the current version still needs acceptance',()=>{
  const at=new Date('2026-12-20T10:00:00Z');
  assert.deepEqual(L.legalState({legalVersion:null,legalAcceptedAt:null}),{currentVersion:L.LEGAL_VERSION,acceptedVersion:null,acceptedAt:null,acceptanceRequired:true});
  assert.equal(L.legalState({legalVersion:'2000-01-01',legalAcceptedAt:at}).acceptanceRequired,true);
  assert.deepEqual(L.legalState({legalVersion:L.LEGAL_VERSION,legalAcceptedAt:at}),{currentVersion:L.LEGAL_VERSION,acceptedVersion:L.LEGAL_VERSION,acceptedAt:at.toISOString(),acceptanceRequired:false});
});

test('every legal page exists, is linked from signup, and never invents business facts',()=>{
  const slugs=['terms','privacy','refunds','acceptable-use','cookies'];
  const legal=fs.readFileSync(path.join(root,'frontend/lib/legal.ts'),'utf8'),portal=fs.readFileSync(path.join(root,'frontend/components/auth/auth-portal.tsx'),'utf8');
  for(const slug of slugs){
    const page=fs.readFileSync(path.join(root,`frontend/app/legal/${slug}/page.tsx`),'utf8');
    assert.match(page,new RegExp(`<LegalPage slug="${slug}"`));
    assert.doesNotMatch(page,/lorem|TODO|TBD|\[(?:company|address|email)[^\]]*\]|example\.(?:com|test)/i,slug);
    assert.match(legal,new RegExp(`slug: '${slug}'`));
    assert.match(portal,new RegExp(`href="/legal/${slug}"`));
  }
  // Business facts stay null until the owner confirms them: no guessed name, address or email in the pages.
  const facts=legal.slice(legal.indexOf('= {',legal.indexOf('LEGAL_FACTS')),legal.indexOf('};',legal.indexOf('LEGAL_FACTS'))+2);
  for(const line of facts.split('\n').filter(l=>/^\s+\w+:/.test(l)))assert.match(line,/:\s*(null|'[^']+'|\d+),?$/,line);
});
