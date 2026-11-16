// Explicit reviewed additive local migration only. Never targets Railway, resets data or edits .env.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{spawnSync}=require('node:child_process'),{PrismaClient}=require('@prisma/client');
const migration='20261115140000_auth_security',root=path.resolve(__dirname,'../..');
const protectedFiles=JSON.parse(fs.readFileSync(path.join(root,'.checkpoints/auth-7.5-20261115/protected-digests.json')));
function unchanged(){return protectedFiles.every(item=>crypto.createHash('sha256').update(fs.readFileSync(path.join(root,item.file))).digest('hex')===item.digest);}
async function integrity(db){
  const counts={};for(const model of ['user','workspace','membership','invitation','contact','tag','segment','suppression','campaign','campaignRevision','smtpRelayConnection','googleEmailConnection'])counts[model]=await db[model].count();
  const users=await db.$queryRaw`SELECT md5(COALESCE(string_agg(md5((to_jsonb(u)-ARRAY['authVersion','emailVerifiedAt','legacyAccount','mfaEnabledAt','mfaLastStep','mfaPendingSecret','mfaPendingUntil','mfaSecret'])::text),'' ORDER BY "id"),'')) AS fingerprint FROM "User" u`;
  const smtp=await db.$queryRaw`SELECT md5(COALESCE(string_agg(md5(to_jsonb(s)::text),'' ORDER BY "id"),'')) AS fingerprint FROM "SmtpRelayConnection" s`;
  const google=await db.$queryRaw`SELECT md5(COALESCE(string_agg(md5(to_jsonb(g)::text),'' ORDER BY "id"),'')) AS fingerprint FROM "GoogleEmailConnection" g`;
  return{counts,users:users[0].fingerprint,smtp:smtp[0].fingerprint,google:google[0].fingerprint};
}
(async()=>{
  if(!process.argv.includes('--apply-reviewed-local'))throw Error('Explicit --apply-reviewed-local required');
  if(!unchanged())throw Error('Protected configuration changed; review before proceeding');
  process.loadEnvFile(path.join(root,'backend/.env'));const url=new URL(process.env.DATABASE_URL);
  if(!['localhost','127.0.0.1','[::1]'].includes(url.hostname)||url.searchParams.get('schema')&&url.searchParams.get('schema')!=='public')throw Error('Only the existing local public schema is permitted');
  const sql=fs.readFileSync(path.join(root,'backend/prisma/migrations',migration,'migration.sql'),'utf8');
  if(/^\s*(DROP|TRUNCATE|DELETE|UPDATE|INSERT|DO|EXECUTE)\b/im.test(sql)||/\bDROP\s+(TABLE|COLUMN)|RENAME\s|ALTER COLUMN/i.test(sql))throw Error('Non-additive SQL rejected');
  let db=new PrismaClient();let before;
  try{
    const health=await db.$queryRaw`SELECT current_setting('data_directory') AS directory`;
    if(!/^d:[/\\]PostgreSQL[/\\]18[/\\]data$/i.test(health[0].directory))throw Error('Unexpected PostgreSQL data location');
    const rows=await db.$queryRaw`SELECT migration_name,finished_at,rolled_back_at FROM "_prisma_migrations"`;
    if(rows.some(r=>!r.finished_at&&!r.rolled_back_at))throw Error('Existing failed migration requires review');
    const applied=rows.filter(r=>r.finished_at&&!r.rolled_back_at).map(r=>r.migration_name);
    const pending=fs.readdirSync(path.join(root,'backend/prisma/migrations')).filter(name=>fs.existsSync(path.join(root,'backend/prisma/migrations',name,'migration.sql'))&&!applied.includes(name));
    if(pending.length!==1||pending[0]!==migration)throw Error('Expected only the reviewed authentication migration to be pending');
    before=await integrity(db);
  }finally{await db.$disconnect();}
  const result=spawnSync(process.execPath,[require.resolve('prisma/build/index.js'),'migrate','deploy'],{cwd:path.join(root,'backend'),env:process.env,encoding:'utf8',timeout:60000});
  if(result.status!==0)throw Error('Migration did not complete; no reset, resolution or automatic retry was attempted');
  db=new PrismaClient();
  try{
    const after=await integrity(db),preserved=JSON.stringify(before)===JSON.stringify(after);
    const newAccounts=await db.user.count({where:{OR:[{legacyAccount:false},{emailVerifiedAt:{not:null}}]}});
    const evidence={recordedAt:new Date().toISOString(),migration,localOnly:true,postgresDataPreservedOnD:true,countsBefore:before.counts,countsAfter:after.counts,existingRecordsAndCredentialsUnchanged:preserved,configurationUnchanged:unchanged(),legacyAccountsNotAutomaticallyVerified:newAccounts===0,productionDatabaseTouched:false,prismaVersion:require('prisma/package.json').version};
    fs.writeFileSync('D:/campaign-os.logs/auth-7.5/local-migration.json',JSON.stringify(evidence,null,2));
    console.log(JSON.stringify({...evidence,countsBefore:undefined,countsAfter:undefined},null,2));
    if(!preserved||!evidence.configurationUnchanged)throw Error('Preservation verification failed; inspect evidence without resetting data');
  }finally{await db.$disconnect();}
})().catch(error=>{console.error(JSON.stringify({failed:true,message:String(error.message).replace(/postgres(?:ql)?:\/\/\S+/g,'[connection withheld]').slice(0,250)}));process.exitCode=1;});
