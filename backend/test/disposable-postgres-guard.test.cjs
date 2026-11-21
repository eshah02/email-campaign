const {test}=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const {validate}=require('./disposable-postgres-guard.cjs');
function fixture(){const token='a'.repeat(64),proof={directory:'D:/campaign-os.tmp/webhook-qa-1795290000000-abcdef123456/data',database:'campaignos_launch_1795290000000_abcdef1234',systemIdentifier:'9999999999999999999',version:'18.6',port:55432,role:'synthetic_qa',tokenDigest:crypto.createHash('sha256').update(token).digest('hex')};const env={CAMPAIGNOS_DISPOSABLE_QA:'true',AUTH_QA_SCHEMA_MIGRATIONS_APPROVED:'true',CAMPAIGNOS_QA_PORT:'55432',CAMPAIGNOS_ISOLATED_DATABASE:proof.database,CAMPAIGNOS_QA_TOKEN:token,DATABASE_URL:'postgresql://synthetic_qa:synthetic_only@127.0.0.1:55432/'+proof.database+'?schema=public'};return {env,proof}}
test('disposable target accepts only the attested fresh loopback cluster',()=>{const f=fixture();assert.equal(validate(f.env,f.proof).port,'55432')});
for(const [name,change] of [
 ['original port',f=>f.env.DATABASE_URL=f.env.DATABASE_URL.replace(':55432/',':5432/')],
 ['production host',f=>f.env.DATABASE_URL=f.env.DATABASE_URL.replace('127.0.0.1','database.railway.internal')],
 ['application database',f=>f.env.DATABASE_URL=f.env.DATABASE_URL.replace(f.proof.database,'email_saas')],
 ['original directory',f=>f.proof.directory='D:/PostgreSQL/18/data'],
 ['original system identifier',f=>f.proof.systemIdentifier='7611277419541852576'],
 ['missing approval',f=>delete f.env.AUTH_QA_SCHEMA_MIGRATIONS_APPROVED],
 ['missing port',f=>delete f.env.CAMPAIGNOS_QA_PORT],
 ['missing token',f=>delete f.env.CAMPAIGNOS_QA_TOKEN],
 ['wrong attestation',f=>f.proof.tokenDigest='b'.repeat(64)],
 ['unexpected schema',f=>f.env.DATABASE_URL=f.env.DATABASE_URL.replace('schema=public','schema=customer_data')]
])test('disposable target rejects '+name+' before a connection can be attempted',()=>{const f=fixture();change(f);assert.throws(()=>validate(f.env,f.proof))});
