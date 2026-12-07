// QA only. Never imported by application modules. No development .env reads.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process'),crypto=require('node:crypto');
const normalize=p=>p.replaceAll('\\','/').replace(/\/$/,'').toLowerCase();
// Two fixed profiles. Windows (local operator machine) is the default and is unchanged.
// linux-ci (GitHub Actions) applies only on Linux with CI=true AND an explicit opt-in.
function profile(env=process.env){
 if(process.platform==='linux'&&env.CI==='true'&&env.CAMPAIGNOS_QA_PROFILE==='linux-ci')return{name:'linux-ci',bin:env.PG_BIN||'/usr/lib/postgresql/18/bin',ext:'',parent:'/tmp/campaign-os.tmp',temp:'/tmp',root:'/tmp',minFreeBytes:5*1024**3,dir:/^\/tmp\/campaign-os\.tmp\/webhook-qa-\d{13}-[a-f0-9]{12}\/data$/,attestation:/^\/tmp\/campaign-os\.tmp\/webhook-qa-\d{13}-[a-f0-9]{12}\/attestation\.json$/,version:/^18\.\d+(?:\D|$)/,initdb:/PostgreSQL\) 18\.\d+/};
 return{name:'windows',bin:'C:/Program Files/PostgreSQL/18/bin',ext:'.exe',parent:'D:/campaign-os.tmp',temp:'D:/DevTools/temp',root:'D:/',minFreeBytes:15*1024**3,dir:/^D:\/campaign-os\.tmp\/webhook-qa-\d{13}-[a-f0-9]{12}\/data$/i,attestation:/^D:\/campaign-os\.tmp\/webhook-qa-\d{13}-[a-f0-9]{12}\/attestation\.json$/i,version:/^18\.6(?:\D|$)/,initdb:/PostgreSQL\) 18\.6/};
}
function validate(env,proof){
 const p=profile(env);
 assert.equal(env.CAMPAIGNOS_DISPOSABLE_QA,'true','Disposable QA approval missing');
 assert.equal(env.AUTH_QA_SCHEMA_MIGRATIONS_APPROVED,'true');
 assert.match(proof.directory.replaceAll('\\','/'),p.dir);
 assert.match(proof.database,/^campaignos_launch_\d{13}_[a-f0-9]{10}$/);
 assert.match(proof.systemIdentifier,/^\d{10,25}$/);assert.notEqual(proof.systemIdentifier,'7611277419541852576','Original cluster forbidden');
 assert.match(proof.version,p.version);
 assert.ok(Number.isInteger(proof.port)&&proof.port>=1024&&proof.port<=65535&&proof.port!==5432);
 assert.equal(env.CAMPAIGNOS_QA_PORT,String(proof.port));assert.equal(env.CAMPAIGNOS_ISOLATED_DATABASE,proof.database);
 assert.ok(/^[a-f0-9]{64}$/.test(env.CAMPAIGNOS_QA_TOKEN||''));
 assert.equal(crypto.createHash('sha256').update(env.CAMPAIGNOS_QA_TOKEN).digest('hex'),proof.tokenDigest,'Runner attestation mismatch');
 const u=new URL(env.DATABASE_URL||'');assert.equal(u.protocol,'postgresql:');assert.equal(u.hostname,'127.0.0.1');assert.equal(u.port,String(proof.port));assert.equal(u.pathname,'/'+proof.database);assert.equal(decodeURIComponent(u.username),proof.role);assert.ok(u.password);
 assert.match(u.searchParams.get('schema')||'public',/^(?:public|webhook_recovery_\d{13}|onboarding_\d{13}|domain_setup_\d{13}|resend_\d{13}|scheduled_\d{13}|campaignos_dispatch_\d{13}|campaignos_auth75_\d{13}|sender_grants_\d{13}|member_admin_\d{13}|sending_controls_\d{13}|campaignos_test_\d{13}|authdns_\d{13}|failed_reconcile_\d{13}|phase7c_review_\d{13}|company_module_\d{13}|company_phase_b_\d{13})$/);
 return u;
}
function load(){
 const file=process.env.CAMPAIGNOS_QA_ATTESTATION||'';
 assert.match(file.replaceAll('\\','/'),profile().attestation);
 assert.equal(normalize(fs.realpathSync(file)),normalize(file),'Attestation redirection forbidden');
 const proof=JSON.parse(fs.readFileSync(file,'utf8')),u=validate(process.env,proof);
 assert.equal(normalize(path.dirname(proof.directory)),normalize(path.dirname(file)));
 assert.equal(normalize(fs.realpathSync(proof.directory)),normalize(proof.directory),'QA data directory redirection forbidden');
 return {proof,u};
}
function verify(){
 const {proof,u}=load();
 const p=profile();
 const result=cp.spawnSync(p.bin+'/psql'+p.ext,['-X','-w','-At','-v','ON_ERROR_STOP=1','-d',proof.database],{
  input:"SELECT json_build_object('database',current_database(),'port',inet_server_port(),'address',host(inet_server_addr()),'directory',current_setting('data_directory'),'systemIdentifier',(SELECT system_identifier::text FROM pg_catalog.pg_control_system()));",
  env:{SystemRoot:process.env.SystemRoot,PATH:process.env.PATH,TEMP:process.env.TEMP,TMP:process.env.TMP,PGHOST:'127.0.0.1',PGPORT:String(proof.port),PGUSER:decodeURIComponent(u.username),PGPASSWORD:decodeURIComponent(u.password),PGCONNECT_TIMEOUT:'5',PGOPTIONS:'-c default_transaction_read_only=on -c statement_timeout=5000'},encoding:'utf8',windowsHide:true,timeout:15000,maxBuffer:65536
 });
 assert.equal(result.status,0,'Disposable identity probe failed; details withheld, no retry');
 const actual=JSON.parse(result.stdout.trim());assert.equal(actual.database,proof.database);assert.equal(actual.port,proof.port);assert.equal(actual.address,'127.0.0.1');assert.equal(normalize(actual.directory),normalize(proof.directory));assert.equal(actual.systemIdentifier,proof.systemIdentifier);
 return proof;
}
module.exports={validate,load,verify,profile};
