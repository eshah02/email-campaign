// Creates and controls ONLY a new disposable cluster. Never reads .env or
// connects to port 5432. initdb's generated QA password file is private and
// removed immediately; no application or production credentials are accessed.
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process'),crypto=require('node:crypto'),net=require('node:net'),assert=require('node:assert/strict');
// Profile: Windows operator machine (default, unchanged) or explicit linux-ci (GitHub Actions).
const P=require('../test/disposable-postgres-guard.cjs').profile();
const backend=path.resolve(__dirname,'..'),bin=P.bin,port=55432;
const parent=P.parent,suffix=Date.now()+'-'+crypto.randomBytes(6).toString('hex'),root=parent+'/webhook-qa-'+suffix,data=root+'/data';
const db='campaignos_launch_'+Date.now()+'_'+crypto.randomBytes(5).toString('hex'),role='campaignos_qa_'+crypto.randomBytes(12).toString('hex'),owner='qa_owner';
const adminSecret=crypto.randomBytes(40).toString('hex'),testSecret=crypto.randomBytes(40).toString('hex'),token=crypto.randomBytes(32).toString('hex');
const secrets=[adminSecret,testSecret,token],report={checks:[],productionConnections:0,originalClusterConnections:0,retained:true,port,directory:data,database:db};
const cleanEnv={SystemRoot:process.env.SystemRoot,PATH:process.env.PATH,USERPROFILE:process.env.USERPROFILE,APPDATA:process.env.APPDATA,LOCALAPPDATA:process.env.LOCALAPPDATA,TEMP:P.temp,TMP:P.temp,TMPDIR:P.temp,npm_config_cache:P.name==='windows'?'D:/DevTools/npm-cache':'/tmp/npm-cache',...(P.name==='windows'?{}:{HOME:process.env.HOME,CI:'true',CAMPAIGNOS_QA_PROFILE:'linux-ci',PG_BIN:P.bin})};
let startAttempted=false,ourPid;
function redact(s){for(const x of secrets)s=s.split(x).join('[withheld]');return s.replace(/postgres(?:ql)?:\/\/[^\s"']+/g,'[connection withheld]').replace(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g,'[session withheld]')}
function save(){fs.writeFileSync(root+'/result.json',JSON.stringify(report,null,2))}
function native(exe,args,input,extra={}){
 // pg_ctl's Windows server child can retain inherited output pipes. Use a
 // private file for that command, rather than waiting on a server-held pipe.
 const log=exe==='pg_ctl.exe'?root+'/pgctl-'+crypto.randomBytes(6).toString('hex')+'.log':null,fd=log?fs.openSync(log,'wx'):null;let r;
 try{r=cp.spawnSync(bin+'/'+exe.replace(/\.exe$/,'')+P.ext,args,{input,env:{...cleanEnv,...extra},encoding:'utf8',windowsHide:true,timeout:120000,maxBuffer:32*1024**2,...(log?{stdio:['ignore',fd,fd]}:{})});}
 finally{if(fd!==null)fs.closeSync(fd)}
 if(log){r.stdout=fs.readFileSync(log,'utf8');r.stderr=''}
 assert.ok(!r.error,'Native QA command failed: '+(r.error?.code||'unknown'));return r;
}
function sql(database,q,asOwner=true){assert.ok(['postgres',db].includes(database));const r=native('psql.exe',['-X','-w','-At','-v','ON_ERROR_STOP=1','-d',database],q,{PGHOST:'127.0.0.1',PGPORT:String(port),PGUSER:asOwner?owner:role,PGPASSWORD:asOwner?adminSecret:testSecret,PGCONNECT_TIMEOUT:'5',PGOPTIONS:'-c statement_timeout=120000 -c lock_timeout=5000'});assert.equal(r.status,0,'Isolated SQL failed: '+redact(r.stderr||r.error?.code||''));return r.stdout.trim()}
function identity(database){const a=JSON.parse(sql(database,"SELECT json_build_object('database',current_database(),'address',host(inet_server_addr()),'port',inet_server_port(),'version',current_setting('server_version'),'directory',current_setting('data_directory'),'systemIdentifier',(SELECT system_identifier::text FROM pg_catalog.pg_control_system()));"));assert.equal(a.database,database);assert.equal(a.address,'127.0.0.1');assert.equal(a.port,port);assert.equal(a.directory.replaceAll('\\','/').toLowerCase(),data.toLowerCase());assert.match(a.version,P.version);assert.notEqual(a.systemIdentifier,'7611277419541852576');return a}
function run(args,env,label){const began=Date.now(),r=cp.spawnSync(process.execPath,args,{cwd:backend,env,encoding:'utf8',windowsHide:true,timeout:1200000,maxBuffer:32*1024**2}),log=redact((r.stdout||'')+'\n'+(r.stderr||''));fs.writeFileSync(root+'/'+label+'.log',log);const count=k=>Number(log.match(new RegExp('# '+k+' (\\d+)'))?.[1]||0),result={label,exit:r.status,error:r.error?.code,ms:Date.now()-began,tests:count('tests'),passed:count('pass'),failed:count('fail'),skipped:count('skipped')};report.checks.push(result);save();console.log(JSON.stringify(result));assert.equal(r.status,0,label+' failed; no retry/reset. See isolated sanitized log.');assert.equal(result.skipped,0,label+' skipped tests');return log}
async function freePort(){await new Promise((resolve,reject)=>{const s=net.createServer();s.once('error',()=>reject(Error('QA port 55432 unavailable; no fallback permitted')));s.listen(port,'127.0.0.1',()=>s.close(resolve))})}
(async()=>{
 assert.equal(port,55432);assert.notEqual(port,5432);await freePort();assert.ok(Number(fs.statfsSync(P.root).bavail)*Number(fs.statfsSync(P.root).bsize)>P.minFreeBytes,'Not enough free disk space for the QA cluster');
 assert.match(data,P.dir);assert.ok(!fs.existsSync(root));fs.mkdirSync(parent,{recursive:true});assert.equal(fs.realpathSync(parent).replaceAll('\\','/').toLowerCase(),parent.toLowerCase(),'QA parent redirection forbidden');fs.mkdirSync(root);
 if(P.name==='windows'){const who=cp.spawnSync('whoami.exe',['/user','/fo','csv','/nh'],{env:cleanEnv,encoding:'utf8',windowsHide:true});const sid=who.stdout?.match(/S-1-5-[\d-]+/)?.[0];assert.ok(sid,'Could not identify QA directory owner');const acl=cp.spawnSync('icacls.exe',[root,'/inheritance:r','/grant:r','*'+sid+':(OI)(CI)F','*S-1-5-32-544:(OI)(CI)F','*S-1-5-18:(OI)(CI)F'],{env:cleanEnv,encoding:'utf8',windowsHide:true});assert.equal(acl.status,0,'QA directory protection failed');}else fs.chmodSync(root,0o700);save();
 const version=native('initdb.exe',['--version']);assert.equal(version.status,0);assert.match(version.stdout,P.initdb);report.binariesVerified=true;
 const passwordFile=root+'/initdb-qa-password.tmp';fs.writeFileSync(passwordFile,adminSecret+'\n',{flag:'wx'});let init;
 try{init=native('initdb.exe',['-D',data,'--username='+owner,'--auth-host=scram-sha-256','--auth-local=scram-sha-256','--pwfile='+passwordFile,'--encoding=UTF8','--locale=C','--data-checksums']);}
 finally{assert.equal(path.dirname(passwordFile).replaceAll('\\','/'),root);fs.unlinkSync(passwordFile);report.initialPasswordFileRemoved=!fs.existsSync(passwordFile);}
 fs.writeFileSync(root+'/initdb.log',redact((init.stdout||'')+'\n'+(init.stderr||'')));assert.equal(init.status,0,'New-cluster initdb failed; existing clusters untouched');
 startAttempted=true;const start=native('pg_ctl.exe',['-D',data,'-l',root+'/postgres.log','-o',`-p ${port} -h 127.0.0.1 -c shared_buffers=64MB -c max_connections=40 -c log_statement=none -c log_min_error_statement=panic${P.name==='windows'?'':' -k '+root}`,'-w','-t','30','start']);fs.writeFileSync(root+'/start.log',redact((start.stdout||'')+'\n'+(start.stderr||'')));assert.equal(start.status,0,'Fresh QA cluster startup failed; no retry');
 const pid=fs.readFileSync(data+'/postmaster.pid','utf8').split(/\r?\n/);ourPid=Number(pid[0]);assert.ok(ourPid>0&&ourPid!==5800);assert.equal(pid[1].replaceAll('\\','/').toLowerCase(),data.toLowerCase());
 report.identity=identity('postgres');
 sql('postgres',`CREATE ROLE "${role}" LOGIN PASSWORD '${testSecret}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT; GRANT pg_read_all_settings TO "${role}" WITH INHERIT TRUE; CREATE DATABASE "${db}" OWNER "${role}" TEMPLATE template0;`);
 sql(db,`GRANT EXECUTE ON FUNCTION pg_catalog.pg_control_system() TO "${role}";`);
 const proof={...identity(db),role,tokenDigest:crypto.createHash('sha256').update(token).digest('hex')};report.identity=proof;delete report.identity.tokenDigest; // attestation holds the digest, not credentials
 const attestation={...proof,tokenDigest:crypto.createHash('sha256').update(token).digest('hex')};fs.writeFileSync(root+'/attestation.json',JSON.stringify(attestation,null,2));
 const u=new URL('postgresql://127.0.0.1:'+port+'/'+db);u.username=role;u.password=testSecret;u.search='?schema=public&connection_limit=3&pool_timeout=10&connect_timeout=5';
 const env={...cleanEnv,DATABASE_URL:u.href,CAMPAIGNOS_DISPOSABLE_QA:'true',CAMPAIGNOS_QA_PORT:String(port),CAMPAIGNOS_QA_ATTESTATION:root+'/attestation.json',CAMPAIGNOS_QA_TOKEN:token,CAMPAIGNOS_ISOLATED_DATABASE:db,AUTH_QA_SCHEMA_MIGRATIONS_APPROVED:'true',CAMPAIGNOS_QA_SIMULATION:'true',AUTH_QA_EVIDENCE_DIR:root+'/evidence',NODE_OPTIONS:'--require '+JSON.stringify(path.join(backend,'test/disposable-postgres-preload.cjs')),NODE_ENV:'test',APP_ORIGIN:'http://localhost:3000',JWT_SECRET:crypto.randomBytes(40).toString('hex'),AUTH_EMAIL_MODE:'capture',AUTH_EMAIL_CAPTURE_ENABLED:'true',AUTH_EMAIL_DELIVERY_ENABLED:'false',AUTH_SECURITY_EXTENSIONS_ENABLED:'true',AUTH_EMAIL_KEYS:JSON.stringify({qa:crypto.randomBytes(32).toString('base64')}),AUTH_EMAIL_ACTIVE_KEY_ID:'qa',AUTH_MFA_KEYS:JSON.stringify({qa:crypto.randomBytes(32).toString('base64')}),AUTH_MFA_ACTIVE_KEY_ID:'qa',AUTH_REGISTRATION_MODE:'closed',AUTH_TRUST_PROXY_HOPS:'0',VERIFY_SMTP_ENABLED:'false',ENABLE_CAMPAIGN_SENDING:'false',CAMPAIGN_SENDING_SUSPENDED:'true',ENABLE_SMTP_PROBING:'false',SMTP_PROBING_ENABLED:'false',AUTOMATION_ENGINE_ENABLED:'false',EXPERIMENT_ENGINE_ENABLED:'false',GOOGLE_GMAIL_SENDING_ENABLED:'false',ENABLE_ENGAGEMENT_TRACKING:'false',ENABLE_POSTMASTER:'false',ANALYTICS_WORKER_ENABLED:'false',ANALYTICS_AUTOMATIC_ENABLED:'false'};fs.mkdirSync(env.AUTH_QA_EVIDENCE_DIR,{recursive:true});save();console.log(JSON.stringify({directory:data,port,database:db,systemIdentifier:proof.systemIdentifier,originalClusterAccessed:false}));
 const cli=path.join(backend,'node_modules/prisma/build/index.js');run([cli,'migrate','deploy'],env,'migrate');run([cli,'migrate','status'],env,'migration-status');
 report.migrations=Number(sql(db,'SELECT count(*) FROM public."_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL;'));report.publicTables=Number(sql(db,"SELECT count(*) FROM pg_tables WHERE schemaname='public';"));assert.equal(report.migrations,20);assert.equal(report.publicTables,86);
 const before=sql(db,'SELECT (SELECT count(*) FROM public."User")::text||\',\'||(SELECT count(*) FROM public."Workspace")::text||\',\'||(SELECT count(*) FROM public."Campaign")::text;');assert.equal(before,'0,0,0');
 const all=['managed-webhook-recovery-postgres','domain-onboarding-postgres','domain-setup-postgres','resend-campaign-postgres','dispatch-activation-postgres','scheduled-dispatch-postgres','sender-authorization-postgres','member-admin-postgres','auth-integration'];
 const args=process.argv.slice(2);assert.ok(args.length===0||args.length===2&&args[0]==='--suite'&&all.includes(args[1]),'Unsupported test selection');
 for(const suite of args.length?[args[1]]:all)run(['--test','--test-reporter=tap','test/'+suite+'.cjs'],env,suite);
 assert.equal(sql(db,'SELECT (SELECT count(*) FROM public."User")::text||\',\'||(SELECT count(*) FROM public."Workspace")::text||\',\'||(SELECT count(*) FROM public."Campaign")::text;'),before);report.publicBaselineUnchanged=true;report.passed=true;
})().catch(e=>{report.passed=false;report.blocker=redact(e.message||'Isolated runner failure');console.error(JSON.stringify({passed:false,blocker:report.blocker,artifacts:root}));process.exitCode=1}).finally(()=>{
 if(startAttempted&&fs.existsSync(data+'/postmaster.pid')){
  const lines=fs.readFileSync(data+'/postmaster.pid','utf8').split(/\r?\n/),pid=Number(lines[0]);
  if(pid===5800||!pid||lines[1]?.replaceAll('\\','/').toLowerCase()!==data.toLowerCase()||ourPid&&pid!==ourPid){report.stopBlocked=true;process.exitCode=1;}
  else{const stopped=native('pg_ctl.exe',['-D',data,'-m','fast','-w','-t','30','stop']);fs.writeFileSync(root+'/stop.log',redact((stopped.stdout||'')+'\n'+(stopped.stderr||'')));report.disposableInstanceStopped=stopped.status===0;if(stopped.status!==0)process.exitCode=1;}
 }
 if(fs.existsSync(root)){save();console.log(JSON.stringify({passed:!!report.passed&&process.exitCode!==1,disposableInstanceStopped:report.disposableInstanceStopped||false,artifacts:root,retained:true}))}
});
