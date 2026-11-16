// Local-only native backup/restore rehearsal. Never applies migrations or edits configuration.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{spawnSync}=require('node:child_process');
const root=path.resolve(__dirname,'../..'),bin='C:/Program Files/PostgreSQL/18/bin';
const mode=process.argv[2],dir=process.argv[3]&&path.resolve(process.argv[3]);
if(!dir||!dir.startsWith(path.join(root,'.checkpoints')+path.sep)||!/^auth75-native-\d{13}-[a-f0-9]{12}$/.test(path.basename(dir)))throw Error('A unique workspace checkpoint directory is required');
const envFile=path.join(root,'backend/.env'),configHash=()=>crypto.createHash('sha256').update(fs.readFileSync(envFile)).digest('hex');
const initialHash=configHash(),vars=require('node:util').parseEnv(fs.readFileSync(envFile,'utf8')),url=new URL(vars.DATABASE_URL);
if(!['localhost','127.0.0.1','[::1]'].includes(url.hostname)||Number(url.port||5432)!==5432||decodeURIComponent(url.pathname.slice(1))!=='email_saas'||(url.searchParams.get('schema')||'public')!=='public'||['host','hostaddr','service'].some(k=>url.searchParams.has(k)))throw Error('Expected local email_saas on port 5432 only');
const baseEnv={SystemRoot:process.env.SystemRoot,PATH:process.env.PATH,TEMP:'D:/DevTools/temp',TMP:'D:/DevTools/temp',TMPDIR:'D:/DevTools/temp',PGHOST:'127.0.0.1',PGPORT:'5432',PGUSER:decodeURIComponent(url.username),PGPASSWORD:decodeURIComponent(url.password),PGCONNECT_TIMEOUT:'10',PGAPPNAME:'campaignos-auth75-backup-rehearsal',PGCLIENTENCODING:'UTF8',PGPASSFILE:path.join(dir,'no-password-file'),PGSERVICEFILE:path.join(dir,'no-service-file')};
const manifestPath=path.join(dir,'manifest.json');
let m=fs.existsSync(manifestPath)?JSON.parse(fs.readFileSync(manifestPath)):{startedAt:new Date().toISOString(),localOnly:true,sourceDatabase:'email_saas',migrationApplied:false,configurationHash:initialHash,restoreDatabase:'campaignos_auth75_restore_'+Date.now()+'_'+crypto.randomBytes(6).toString('hex')};
if(m.configurationHash!==initialHash)throw Error('Configuration changed since this rehearsal began');
function save(){fs.writeFileSync(manifestPath,JSON.stringify(m,null,2));}
function native(tool,args,{database='email_saas',write=false,input,timeout=240000,label}={}){
 const start=Date.now();const r=spawnSync(path.join(bin,tool+'.exe'),args,{env:{...baseEnv,PGDATABASE:database,PGOPTIONS:`-c statement_timeout=120000 -c lock_timeout=5000 -c default_transaction_read_only=${write?'off':'on'}`},input,encoding:'utf8',timeout,maxBuffer:128*1024*1024,windowsHide:true});
 m.timings=m.timings||[];m.timings.push({tool,label,elapsedMs:Date.now()-start,exit:r.status,error:r.error?.code});save();
 if(r.status!==0||r.error){const err=Error(`${tool} failed: exit ${r.status}; ${r.error?.code||'native tool error'} (raw output withheld)`);err.safe=true;throw err;}
 return r.stdout;
}
function sql(text,options={}){return native('psql',['-X','--no-password','--no-psqlrc','--quiet','--tuples-only','--no-align','--set','ON_ERROR_STOP=1'],{label:text.includes('pg_database_size')?'database-size':text.includes('pg_settings')?'settings':text.includes('\\gexec')?'representative-counts':'SQL',...options,input:text});}
function json(text,options){return JSON.parse(sql(text,options).trim());}
function identity(database='email_saas'){
 const i=json("SELECT json_build_object('database',current_database(),'address',host(inet_server_addr()),'port',inet_server_port(),'version',current_setting('server_version'),'dataDirectory',current_setting('data_directory'),'inRecovery',pg_is_in_recovery(),'cluster',(SELECT system_identifier::text FROM pg_control_system()));",{database});
 if(i.database!==database||!['127.0.0.1','::1'].includes(i.address)||i.port!==5432||!/^18\./.test(i.version)||!/^d:[/\\]PostgreSQL[/\\]18[/\\]data$/i.test(i.dataDirectory)||i.inRecovery)throw Error('Unexpected native server identity');
 if(m.identity&&i.cluster!==m.identity.cluster)throw Error('Cluster identity changed');return i;
}
const historySql=`SELECT coalesce(json_agg(x ORDER BY migration_name),'[]'::json) FROM (SELECT migration_name,checksum,finished_at,rolled_back_at FROM public."_prisma_migrations") x;`;
const countsSql=`SELECT format('SELECT json_build_object(''table'',%L,''count'',count(*)::text) FROM %I.%I;',table_schema||'.'||table_name,table_schema,table_name) FROM information_schema.tables WHERE table_type='BASE TABLE' AND (table_schema='public' OR table_name IN ('User','Workspace','Campaign','_prisma_migrations')) AND table_schema NOT IN ('pg_catalog','information_schema') ORDER BY table_schema,table_name
\\gexec
`;
function counts(database){return sql(countsSql,{database,timeout:600000}).trim().split(/\r?\n/).filter(Boolean).map(x=>JSON.parse(x));}
function schema(database,file){native('pg_dump',['--no-password','--schema-only','--no-owner','--no-privileges','--file',file],{database,timeout:600000});let s=fs.readFileSync(file,'utf8').replace(/^\\(?:un)?restrict .*\r?\n/gm,'').replace(/^-- Dumped (?:from|by).*\r?\n/gm,'');return crypto.createHash('sha256').update(s).digest('hex');}
function fingerprint(database){
 const tables=['User','Workspace','Membership','Invitation','Campaign','CampaignRevision','SmtpRelayConnection','GoogleEmailConnection'];
 const statements=tables.map(t=>`SELECT json_build_object('table','${t}','count',count(*)::text,'digest',md5(coalesce(string_agg(md5(to_jsonb(t)::text),'' ORDER BY md5(to_jsonb(t)::text)),''))) FROM public."${t}" t;`).join('\n');
 return sql(statements,{database}).trim().split(/\r?\n/).filter(Boolean).map(x=>JSON.parse(x));
}
async function main(){
 if(mode==='diagnostics'){
  identity();
  m.diagnostics={at:new Date().toISOString(),serverSettings:json("SELECT json_object_agg(name,json_build_object('setting',setting,'source',source)) FROM pg_settings WHERE name IN ('statement_timeout','transaction_timeout','idle_in_transaction_session_timeout','log_timezone','log_statement','log_min_duration_statement','log_min_error_statement','logging_collector','log_directory');"),fileTimeouts:json("SELECT coalesce(json_agg(x),'[]') FROM (SELECT name,setting,applied,error IS NOT NULL AS has_error FROM pg_file_settings WHERE name IN ('statement_timeout','transaction_timeout','idle_in_transaction_session_timeout')) x;")};
  const logDir='D:/PostgreSQL/18/data/log';const logs=fs.readdirSync(logDir).filter(n=>/^postgresql-.*\.log$/.test(n));
  const summary={files:logs.length,bytes:0,relevantDayErrorLines:0,relevantDayTimeoutLines:0,relevantDayCorruptionMarkers:0,sizeQueryMentions:0,rawStatementsRecorded:false};
  for(const file of logs){const s=fs.readFileSync(path.join(logDir,file),'utf8');summary.bytes+=Buffer.byteLength(s);summary.sizeQueryMentions+=(s.match(/pg_database_size/g)||[]).length;for(const line of s.split(/\r?\n/)){if(!line.startsWith('2026-11-15'))continue;if(/ERROR:|FATAL:|PANIC:/.test(line))summary.relevantDayErrorLines++;if(/timeout|timed out|statement timeout/i.test(line))summary.relevantDayTimeoutLines++;if(/invalid page|checksum verification failed|could not read block|corrupt/i.test(line))summary.relevantDayCorruptionMarkers++;}}
  m.diagnostics.logSummary=summary;
 }else if(mode==='inspect'){
  for(const tool of ['psql','pg_dump','pg_restore']){const v=native(tool,['--version']).trim();if(!v.includes('18.6'))throw Error('Expected installed PostgreSQL 18.6 binaries');m.tools=m.tools||{};m.tools[tool]=v;}
  m.identity=identity();m.history=json(historySql);if(m.history.length!==13||m.history.some(r=>!r.finished_at||r.rolled_back_at))throw Error('Unexpected migration history');
  const names=fs.readdirSync(path.join(root,'backend/prisma/migrations')).filter(n=>fs.existsSync(path.join(root,'backend/prisma/migrations',n,'migration.sql')));
  for(const row of m.history){if(crypto.createHash('sha256').update(fs.readFileSync(path.join(root,'backend/prisma/migrations',row.migration_name,'migration.sql'))).digest('hex')!==row.checksum)throw Error('Historical migration checksum mismatch');}
  m.pending=names.filter(n=>!m.history.some(r=>r.migration_name===n));if(m.pending.join()!=='20261115140000_auth_security')throw Error('Unexpected pending migrations');
  m.serverSettings=json("SELECT json_object_agg(name,setting) FROM pg_settings WHERE name IN ('statement_timeout','transaction_timeout','idle_in_transaction_session_timeout','log_destination','logging_collector','log_directory','log_filename','log_min_error_statement','log_statement','log_min_duration_statement');");
  m.databaseBytes=json('SELECT to_json(pg_database_size(current_database())::text);');
  m.schemaCount=json("SELECT to_json(count(*)::int) FROM pg_namespace WHERE nspname NOT LIKE 'pg_%' AND nspname<>'information_schema';");
  m.capabilities=json("SELECT json_build_object('canCreateDatabase',rolcreatedb OR rolsuper,'isSuperuser',rolsuper) FROM pg_roles WHERE rolname=current_user;");
  m.activeSessions=json("SELECT coalesce(json_agg(s),'[]') FROM (SELECT state,count(*)::int AS count FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid() GROUP BY state) s;");
  m.sourceCounts=counts('email_saas');m.sourceFingerprints=fingerprint('email_saas');m.sourceSchemaHash=schema('email_saas',path.join(dir,'source-schema.sql'));m.inspected=true;
 }else if(mode==='backup'){
  if(!m.inspected||!m.capabilities.canCreateDatabase)throw Error('Inspection and restore privileges required');identity();
  const free=Number(native('psql',['--version']).length)&&Number(process.env.CAMPAIGNOS_D_FREE_BYTES);if(!Number.isFinite(free)||free<Number(m.databaseBytes)*3+5*1024**3)throw Error('Insufficient verified D: space for backup and full restore');
  m.backup=path.join(dir,'email_saas_before_auth75.dump');if(fs.existsSync(m.backup))throw Error('Refusing to overwrite backup');
  native('pg_dump',['--no-password','--format=custom','--lock-wait-timeout=5000','--file',m.backup],{timeout:1800000});
  m.backupBytes=fs.statSync(m.backup).size;m.backupSha256=crypto.createHash('sha256').update(fs.readFileSync(m.backup)).digest('hex');
  const listing=native('pg_restore',['--list',m.backup]);fs.writeFileSync(path.join(dir,'archive-list.txt'),listing);m.archiveListed=true;
  const after=fingerprint('email_saas');if(JSON.stringify(after)!==JSON.stringify(m.sourceFingerprints))throw Error('Original data changed while taking backup');
 }else if(mode==='restore'){
  if(!m.archiveListed||!m.backupBytes)throw Error('Listed backup required');identity();
  if(!/^campaignos_auth75_restore_\d{13}_[a-f0-9]{12}$/.test(m.restoreDatabase)||m.restoreDatabase==='email_saas')throw Error('Invalid restore identity');
  if(json(`SELECT to_json(count(*)::int) FROM pg_database WHERE datname='${m.restoreDatabase}';`)!==0)throw Error('Restore database collision');
  sql(`CREATE DATABASE "${m.restoreDatabase}" TEMPLATE template0;`,{write:true});m.restoreCreated=true;save();
  m.restoreIdentity=identity(m.restoreDatabase);
  native('pg_restore',['--no-password','--exit-on-error','--dbname',m.restoreDatabase,m.backup],{database:m.restoreDatabase,write:true,timeout:1800000});m.restoreCompleted=true;
 }else if(mode==='verify'){
  if(!m.restoreCompleted)throw Error('Full restore required');identity();identity(m.restoreDatabase);
  m.restoredHistory=json(historySql,{database:m.restoreDatabase});m.restoredCounts=counts(m.restoreDatabase);m.restoredFingerprints=fingerprint(m.restoreDatabase);m.restoredSchemaHash=schema(m.restoreDatabase,path.join(dir,'restored-schema.sql'));
  m.verification={schema:m.restoredSchemaHash===m.sourceSchemaHash,history:JSON.stringify(m.history)===JSON.stringify(m.restoredHistory),counts:JSON.stringify(m.sourceCounts)===JSON.stringify(m.restoredCounts),sensitiveRows:JSON.stringify(m.sourceFingerprints)===JSON.stringify(m.restoredFingerprints),sourceUnchanged:JSON.stringify(m.sourceFingerprints)===JSON.stringify(fingerprint('email_saas')),configurationUnchanged:configHash()===initialHash};
  m.verified=Object.values(m.verification).every(Boolean);if(!m.verified)throw Error('Restore verification mismatch');
 }else if(mode==='cleanup'){
  if(!m.verified||!m.restoreCreated||!/^campaignos_auth75_restore_\d{13}_[a-f0-9]{12}$/.test(m.restoreDatabase)||m.restoreDatabase==='email_saas')throw Error('Cleanup safety checks failed');
  identity();identity(m.restoreDatabase);
  if(json(`SELECT to_json(count(*)::int) FROM pg_stat_activity WHERE datname='${m.restoreDatabase}';`)!==0)throw Error('Restore database still has active sessions; no forced termination');
  sql(`DROP DATABASE "${m.restoreDatabase}";`,{write:true});m.restoreDropped=json(`SELECT to_json(count(*)::int) FROM pg_database WHERE datname='${m.restoreDatabase}';`)===0;
  m.finalHistory=json(historySql);m.sourceStillUnchanged=JSON.stringify(m.sourceFingerprints)===JSON.stringify(fingerprint('email_saas'));m.sourceCountsStillUnchanged=JSON.stringify(m.sourceCounts)===JSON.stringify(counts('email_saas'));if(!m.sourceStillUnchanged||!m.sourceCountsStillUnchanged||JSON.stringify(m.history)!==JSON.stringify(m.finalHistory))throw Error('Source preservation check failed');
 }else throw Error('Unknown operation');
 m.configurationUnchanged=configHash()===initialHash;if(!m.configurationUnchanged)throw Error('Configuration changed');delete m.failure;m.lastOperation=mode;m.updatedAt=new Date().toISOString();save();
 console.log(JSON.stringify({operation:mode,ok:true,directory:dir,identity:m.identity,databaseBytes:m.databaseBytes,schemaCount:m.schemaCount,historyCount:m.history?.length,pending:m.pending,backup:m.backup,backupBytes:m.backupBytes,archiveListed:m.archiveListed,restoreDatabase:m.restoreDatabase,verification:m.verification,restoreDropped:m.restoreDropped,migrationApplied:false},null,2));
}
main().catch(e=>{m.failure={operation:mode,code:e.code||null,message:e.message.startsWith('psql failed')||e.message.startsWith('pg_')?e.message:'Safety check failed: '+e.message,at:new Date().toISOString()};save();console.error(JSON.stringify(m.failure));process.exitCode=1;});
