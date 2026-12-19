// Synthetic repository double. No PrismaClient, .env, network provider or database.
const {randomUUID}=require('node:crypto');
function memoryDatabase(){
  const names=['user','membership','workspace','authSession','authToken','authRecoveryCode','authRateBucket','authMail','authMailEnvelope','authPasswordHistory','workspaceAuthPolicy','authSecurityEvent','legalAcceptance'];
  let data=Object.fromEntries(names.map(name=>[name,[]])),tail=Promise.resolve();
  const db={rows:name=>data[name],$executeRaw:async()=>1,$queryRaw:async(strings,...values)=>{
    if(strings.join('').includes('pg_tables'))return[{count:3n}];
    const [id,expiresAt]=values;let row=data.authRateBucket.find(r=>r.id===id);
    if(!row){row={id,count:0,expiresAt};data.authRateBucket.push(row);}
    if(row.expiresAt<new Date()){row.count=0;row.expiresAt=expiresAt;}row.count++;return[{count:row.count}];
  }};
  const matches=(row,where={})=>Object.entries(where).every(([key,value])=>{
    if(key==='OR')return value.some(w=>matches(row,w));
    if(key==='AND')return value.every(w=>matches(row,w));
    if(key==='workspaceId_userId')return matches(row,value);
    if(value===null)return row[key]==null;
    if(value&&typeof value==='object'&&!(value instanceof Date))return Object.entries(value).every(([op,v])=>{
      if(op==='in')return v.includes(row[key]);if(op==='lt')return row[key]<v;if(op==='lte')return row[key]<=v;if(op==='gt')return row[key]>v;if(op==='gte')return row[key]>=v;
      if(op==='some')return (row[key]||[]).some(r=>matches(r,v));return matches(row[key]||{},value);
    });return row[key]===value;
  });
  const enrich=(name,row)=>name==='membership'?{...row,user:data.user.find(u=>u.id===row.userId),workspace:data.workspace.find(w=>w.id===row.workspaceId)}:name==='workspaceAuthPolicy'?{...row,workspace:{members:data.membership.filter(m=>m.workspaceId===row.workspaceId)}}:row;
  function select(row,fields){if(!row)return null;if(!fields)return structuredClone(row);return Object.fromEntries(Object.entries(fields).filter(([,v])=>v).map(([k,v])=>[k,typeof v==='object'?select(row[k],v.select):structuredClone(row[k])]));}
  const apply=(row,fields)=>{for(const [k,v]of Object.entries(fields))row[k]=v&&typeof v==='object'&&'increment'in v?(row[k]||0)+v.increment:v;return row;};
  for(const name of names){
    const many=({where,select:fields,orderBy,take,skip=0,include}={})=>{
      let rows=data[name].map(r=>enrich(name,r)).filter(r=>matches(r,where));
      const order=orderBy?(Array.isArray(orderBy)?orderBy:[orderBy]):[];
      rows.sort((a,b)=>{for(const clause of order){const [key,direction]=Object.entries(clause)[0];if(a[key]<b[key])return direction==='desc'?1:-1;if(a[key]>b[key])return direction==='desc'?-1:1;}return 0;});
      return rows.slice(skip,take===undefined?undefined:skip+take).map(row=>{const result=select(row,fields);if(include?.user)result.user=structuredClone(data.user.find(u=>u.id===row.userId));return result;});
    };
    db[name]={findMany:async args=>many(args),findFirst:async args=>many(args)[0]||null,findUnique:async args=>many(args)[0]||null,findUniqueOrThrow:async args=>{const row=many(args)[0];if(!row)throw Error('Fixture unavailable');return row;},count:async args=>many(args).length,
      create:async({data:fields,select:fieldsToSelect}={})=>{const row={id:randomUUID(),createdAt:new Date(),lastSeenAt:new Date(),authVersion:0,emailVerifiedAt:null,legacyAccount:true,mfaEnabledAt:null,mfaLastStep:-1n,consumedAt:null,revokedAt:null,count:0,state:'PENDING',attempts:0,nextAttemptAt:new Date(),leaseUntil:null,...structuredClone(fields)};data[name].push(row);return select(row,fieldsToSelect);},
      createMany:async({data:rows})=>{for(const row of rows)await db[name].create({data:row});return{count:rows.length};},
      updateMany:async({where,data:fields})=>{const rows=data[name].filter(r=>matches(enrich(name,r),where));rows.forEach(row=>apply(row,fields));return{count:rows.length};},
      update:async({where,data:fields})=>{const row=data[name].find(r=>matches(r,where));if(!row)throw Error('Fixture unavailable');return structuredClone(apply(row,fields));},
      upsert:async({where,create,update})=>{const row=data[name].find(r=>matches(r,where));return row?structuredClone(apply(row,update)):db[name].create({data:create});}
    };
  }
  db.$transaction=async action=>{const before=tail;let release;tail=new Promise(resolve=>{release=resolve;});await before;const snapshot=structuredClone(data);try{return await action(db);}catch(error){data=snapshot;throw error;}finally{release();}};
  return db;
}
module.exports={memoryDatabase};
