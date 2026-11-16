// Read-only schema investigation. Never connects to Railway or executes archive SQL.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{spawnSync}=require('node:child_process');
const root=path.resolve(__dirname,'../..'),bin='C:/Program Files/PostgreSQL/18/bin';
const backupDir=path.join(root,'.checkpoints/auth75-native-1794767975259-0404f346e920');
const dir=path.join(backupDir,'schema-investigation-'+Date.now());fs.mkdirSync(dir);
const hash=x=>crypto.createHash('sha256').update(x).digest('hex');
const report={startedAt:new Date().toISOString(),readOnly:true,migrationApplied:false,productionTouched:false,evidenceDirectory:dir};
function check(ok,message){if(!ok)throw Error(message);}
function run(tool,args,{input,defaultEncoding=false}={}){const env={...baseEnv};if(defaultEncoding)delete env.PGCLIENTENCODING;const start=Date.now();const r=spawnSync(path.join(bin,tool+'.exe'),args,{env,input,timeout:180000,maxBuffer:128*1024*1024,windowsHide:true});check(r.status===0&&!r.error,`Native ${tool} failed: exit ${r.status}, ${r.error?.code||'details withheld'}`);report.timings=report.timings||[];report.timings.push({tool,elapsedMs:Date.now()-start});return r.stdout;}
let baseEnv;
const legacy=s=>s.replace(/^\\(?:un)?restrict .*\r?\n/gm,'').replace(/^-- Dumped (?:from|by).*\r?\n/gm,'');
const canonical=s=>legacy(s.replace(/\r\n/g,'\n').replace(/^\uFEFF/,''));
function json(sql){return JSON.parse(run('psql',['-X','-w','-q','-A','-t','-v','ON_ERROR_STOP=1'],{input:sql}).toString('utf8').trim());}
try{
 const envPath=path.join(root,'backend/.env'),initialHash=hash(fs.readFileSync(envPath));const backup=JSON.parse(fs.readFileSync(path.join(backupDir,'manifest.json')));
 const vars=require('node:util').parseEnv(fs.readFileSync(envPath,'utf8')),u=new URL(vars.DATABASE_URL);
 check(['localhost','127.0.0.1','[::1]'].includes(u.hostname)&&Number(u.port||5432)===5432&&decodeURIComponent(u.pathname.slice(1))==='email_saas'&&(u.searchParams.get('schema')||'public')==='public'&&!['host','hostaddr','service'].some(k=>u.searchParams.has(k)),'Target not approved local database');
 check(initialHash===backup.configurationHash,'Configuration differs from backup rehearsal');
 baseEnv={SystemRoot:process.env.SystemRoot,PATH:process.env.PATH,TEMP:'D:/DevTools/temp',TMP:'D:/DevTools/temp',TMPDIR:'D:/DevTools/temp',PGHOST:'127.0.0.1',PGPORT:'5432',PGDATABASE:'email_saas',PGUSER:decodeURIComponent(u.username),PGPASSWORD:decodeURIComponent(u.password),PGCLIENTENCODING:'UTF8',PGCONNECT_TIMEOUT:'10',PGAPPNAME:'campaignos-auth75-schema-readonly',PGPASSFILE:path.join(dir,'no-password-file'),PGSERVICEFILE:path.join(dir,'no-service-file'),PGOPTIONS:'-c default_transaction_read_only=on -c statement_timeout=120000 -c lock_timeout=5000'};
 report.identity=json("SELECT json_build_object('database',current_database(),'address',host(inet_server_addr()),'port',inet_server_port(),'version',current_setting('server_version'),'dataDirectory',current_setting('data_directory'),'cluster',(SELECT system_identifier::text FROM pg_control_system()),'readOnly',current_setting('default_transaction_read_only'),'serverEncoding',current_setting('server_encoding'),'clientEncoding',current_setting('client_encoding')); ");
 const i=report.identity;check(i.database==='email_saas'&&i.address==='127.0.0.1'&&i.port===5432&&i.version==='18.6'&&/^d:[/\\]PostgreSQL[/\\]18[/\\]data$/i.test(i.dataDirectory)&&i.cluster===backup.identity.cluster&&i.readOnly==='on','Database identity/read-only mismatch');
 report.tools={};for(const t of ['psql','pg_dump','pg_restore']){report.tools[t]=run(t,['--version']).toString('utf8').trim();check(report.tools[t].includes('18.6'),'Unexpected native version');}
 const archive=path.join(backupDir,'email_saas_before_auth75.dump');check(hash(fs.readFileSync(archive))===backup.backupSha256,'Backup checksum mismatch');report.backupChecksumVerified=true;
 const dumpArgs=['--no-password','--schema-only','--no-owner','--no-privileges'];
 const file=path.join(dir,'current-utf8-file.sql');run('pg_dump',[...dumpArgs,'--file',file]);
 fs.writeFileSync(path.join(dir,'current-utf8-stdout.sql'),run('pg_dump',dumpArgs));
 fs.writeFileSync(path.join(dir,'current-default-stdout.sql'),run('pg_dump',dumpArgs,{defaultEncoding:true}));
 run('pg_restore',[...dumpArgs,'--file',path.join(dir,'archive-schema.sql'),archive]);
 const original=fs.readFileSync(path.join(backupDir,'source-schema.sql'),'utf8');
 const texts={original,currentFile:fs.readFileSync(file,'utf8'),currentStdout:fs.readFileSync(path.join(dir,'current-utf8-stdout.sql'),'utf8'),failedSettingsStdout:fs.readFileSync(path.join(dir,'current-default-stdout.sql'),'utf8'),archive:fs.readFileSync(path.join(dir,'archive-schema.sql'),'utf8')};
 report.dumps={};for(const [name,s] of Object.entries(texts)){report.dumps[name]={bytes:Buffer.byteLength(s),crlf:(s.match(/\r\n/g)||[]).length,loneLf:(s.match(/(?<!\r)\n/g)||[]).length,rawHash:hash(s),legacyHash:hash(legacy(s)),canonicalHash:hash(canonical(s)),clientEncoding:s.match(/^SET client_encoding = ([^;]+);/m)?.[1]};}
 report.equal={fileToOriginal:canonical(texts.currentFile)===canonical(original),stdoutToOriginal:canonical(texts.currentStdout)===canonical(original),failedSettingsToOriginal:canonical(texts.failedSettingsStdout)===canonical(original),archiveToOriginal:canonical(texts.archive)===canonical(original),legacyFileToOriginal:legacy(texts.currentFile)===legacy(original),legacyFailedSettingsToOriginal:legacy(texts.failedSettingsStdout)===legacy(original)};
 function blocks(s){const result=new Map();const re=/^--\n-- Name: (.*); Type: (.*); Schema: (.*); Owner: (.*)\n--\n/gm;const source=canonical(s),found=[...source.matchAll(re)];for(let j=0;j<found.length;j++){const f=found[j],key=f[2]+'|'+f[3]+'|'+f[1];check(!result.has(key),'Duplicate schema block key');result.set(key,{type:f[2],body:source.slice(f.index+f[0].length,found[j+1]?.index||source.length).trim()});}return result;}
 const a=blocks(original),b=blocks(texts.currentFile),counts={};const diffs=[];for(const [key,x]of a){counts[x.type]=(counts[x.type]||0)+1;const y=b.get(key);if(!y)diffs.push({object:key,change:'missing'});else if(x.body!==y.body)diffs.push({object:key,change:'definition differs'});}for(const key of b.keys())if(!a.has(key))diffs.push({object:key,change:'added'});
 report.definitionBlocks={original:a.size,current:b.size,counts,differences:diffs};
 // Catalog definitions are retained privately, with no row data or credential values.
 const catalogSql=fs.readFileSync(path.join(__dirname,'auth-schema-catalog.sql'),'utf8');report.catalog=json(catalogSql);fs.writeFileSync(path.join(dir,'current-catalog.json'),JSON.stringify(report.catalog,null,2));
 report.history=json('SELECT coalesce(json_agg(x ORDER BY migration_name),\'[]\'::json) FROM (SELECT migration_name,checksum,finished_at,rolled_back_at FROM public."_prisma_migrations") x;');
 report.historyMatchesBackup=JSON.stringify(report.history)===JSON.stringify(backup.history);check(report.history.length===13&&report.history.every(r=>r.finished_at&&!r.rolled_back_at),'Unexpected migration history');
 for(const r of report.history)check(hash(fs.readFileSync(path.join(root,'backend/prisma/migrations',r.migration_name,'migration.sql')))===r.checksum,'Historical migration checksum mismatch');
 const names=fs.readdirSync(path.join(root,'backend/prisma/migrations')).filter(n=>fs.existsSync(path.join(root,'backend/prisma/migrations',n,'migration.sql')));report.pending=names.filter(n=>!report.history.some(r=>r.migration_name===n));
 report.configurationUnchanged=hash(fs.readFileSync(envPath))===initialHash;check(report.configurationUnchanged,'Configuration changed during inspection');
 report.completedAt=new Date().toISOString();fs.writeFileSync(path.join(dir,'report.json'),JSON.stringify(report,null,2));
 const summary={...report,catalog:undefined,history:undefined,timings:report.timings};console.log(JSON.stringify(summary,null,2));
}catch(e){report.blocker=String(e.message).replace(/postgres(?:ql)?:\/\/[^\s"']+/g,'[connection withheld]');fs.writeFileSync(path.join(dir,'report.json'),JSON.stringify(report,null,2));console.error(JSON.stringify({stopped:true,blocker:report.blocker,evidenceDirectory:dir}));process.exitCode=1;}
