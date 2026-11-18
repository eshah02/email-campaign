const {test}=require('node:test'),assert=require('node:assert/strict'),http=require('node:http'),{createRequire}=require('node:module');
const express=require('express'),multer=createRequire(require.resolve('@nestjs/platform-express/package.json'))('multer');
test('patched Nest multipart dependency retains bounded in-memory uploads and rejects unexpected fields',async()=>{
  const app=express(),upload=multer({storage:multer.memoryStorage(),limits:{files:1,fileSize:1024}}).single('file');
  app.post('/upload',(req,res)=>upload(req,res,error=>res.status(error?400:200).json(error?{rejected:true}:{size:req.file.size})));
  const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
  try{for(const [name,status]of [['file',200],['unexpected',400]]){const body=new FormData();body.append(name,new Blob(['fixture']),'fixture.txt');const result=await fetch(`http://127.0.0.1:${server.address().port}/upload`,{method:'POST',body});assert.equal(result.status,status);if(status===200)assert.equal((await result.json()).size,7);}}
  finally{server.closeAllConnections();await new Promise(r=>server.close(r));}
});
test('pending async multipart filter after aborted request does not crash the server',async()=>{
  let entered,finished;const started=new Promise(r=>{entered=r;}),done=new Promise(r=>{finished=r;});
  const app=express(),upload=multer({storage:multer.memoryStorage(),fileFilter(_req,_file,callback){entered();setTimeout(()=>{callback(null,true);finished();},50);}}).single('file');
  app.post('/upload',(req,res)=>upload(req,res,()=>{if(!res.destroyed)res.end();}));
  const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
  try{const request=http.request({hostname:'127.0.0.1',port:server.address().port,path:'/upload',method:'POST',headers:{'Content-Type':'multipart/form-data; boundary=fixture'}});request.on('error',()=>{});request.write('--fixture\r\nContent-Disposition: form-data; name="file"; filename="fixture.txt"\r\nContent-Type: text/plain\r\n\r\nfixture');await started;request.destroy();await done;await new Promise(r=>setImmediate(r));assert.equal(server.listening,true);}
  finally{server.closeAllConnections();await new Promise(r=>server.close(r));}
});
