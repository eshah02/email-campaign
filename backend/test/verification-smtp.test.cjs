const {test}=require('node:test');const assert=require('node:assert/strict');const net=require('node:net');
const {smtpSession}=require('../dist/verification/smtp');
const tls=require('node:tls'),fs=require('node:fs'),path=require('node:path');
async function mock(options,run){
  const commands=[],sockets=new Set();
  const server=net.createServer(socket=>{
    sockets.add(socket);socket.on('error',()=>{});socket.on('close',()=>sockets.delete(socket));
    if(!options.silent)socket.write('220-local mock\r\n220 ready\r\n');let buffer='';
    socket.on('data',chunk=>{buffer+=chunk.toString();let end;while((end=buffer.indexOf('\r\n'))>=0){const command=buffer.slice(0,end);buffer=buffer.slice(end+2);commands.push(command);
      if(command.startsWith('EHLO'))socket.write(options.starttls?'250-mock\r\n250 STARTTLS\r\n':'250-mock\r\n250 SIZE 1000\r\n');
      else if(command==='STARTTLS'){socket.write('220 upgrade\r\n');if(options.certificate){socket.removeAllListeners('data');const secure=new tls.TLSSocket(socket,{isServer:true,secureContext:tls.createSecureContext({key:fs.readFileSync(path.join(__dirname,'fixtures/smtp-key.pem')),cert:fs.readFileSync(path.join(__dirname,'fixtures/smtp-cert.pem'))})});secure.on('error',()=>{});sockets.add(secure);secure.on('close',()=>sockets.delete(secure));}else socket.end();}
      else if(command.startsWith('MAIL FROM'))socket.write('250 2.1.0 sender accepted\r\n');
      else if(command.startsWith('RCPT TO'))socket.write(options.reply||'250 2.1.5 accepted\r\n');
      else if(command==='RSET')socket.write('250 reset\r\n');else if(command==='QUIT')socket.end('221 bye\r\n');
    }});
  });await new Promise(r=>server.listen(0,'127.0.0.1',r));
  try{return await run(server.address().port,commands,sockets);}finally{for(const socket of sockets)socket.destroy();await new Promise(r=>server.close(r));}
}
const session=port=>({address:'recipient@example.test',host:'mx.example.test',ip:'127.0.0.1',port,ehlo:'operator.example.test',sender:'verify@operator.example.test',requireTls:false,testOnlyAllowPrivate:true,timeouts:{session:500,connect:100,greeting:50,command:100,recipient:100}});
test('bounded SMTP state machine parses multiline greeting/EHLO and never sends DATA',()=>mock({},async(port,commands)=>{
  const result=await smtpSession(session(port));assert.equal(result.smtpAccepted,true);assert.ok(commands.some(c=>c.startsWith('RCPT TO')));assert.equal(commands.some(c=>/^DATA\b/.test(c)),false);
}));
test('SMTP temporary, enhanced permanent, policy and unknown RCPT replies',async()=>{
  for(const [reply,state]of [['450 4.2.0 busy\r\n','TEMPORARY_FAILURE'],['550 5.1.1 unknown user\r\n','REJECTED'],['550 5.7.1 policy blocked\r\n','POLICY_BLOCKED'],['252 cannot verify\r\n','UNKNOWN']])await mock({reply},async port=>assert.equal((await smtpSession(session(port))).smtpState,state));
});
test('greeting timeouts and abort clean up sockets without invalid classification',()=>mock({silent:true},async(port,commands)=>{
  const result=await smtpSession(session(port));assert.equal(result.smtpState,'TEMPORARY_FAILURE');assert.equal(result.smtpAccepted,null);assert.equal(commands.length,0);
  const controller=new AbortController();controller.abort();assert.equal((await smtpSession({...session(port),signal:controller.signal})).reasonCode,'CANCELLED');
}));
test('required STARTTLS is not downgraded when unavailable or negotiation fails',async()=>{
  await mock({},async(port,commands)=>{assert.equal((await smtpSession({...session(port),requireTls:true})).reasonCode,'TLS_REQUIRED');assert.equal(commands.some(c=>c.startsWith('MAIL')),false);});
  await mock({starttls:true},async(port,commands)=>{assert.equal((await smtpSession({...session(port),requireTls:true})).reasonCode,'TLS_FAILED');assert.equal(commands.some(c=>c.startsWith('MAIL')),false);});
});
test('production socket guard refuses loopback even when supplied directly',async()=>{assert.equal((await smtpSession({...session(25),testOnlyAllowPrivate:false})).reasonCode,'UNSAFE_TARGET');});
test('connection refusal is inconclusive and retryable',async()=>{const server=net.createServer();await new Promise(r=>server.listen(0,'127.0.0.1',r));const port=server.address().port;await new Promise(r=>server.close(r));const result=await smtpSession(session(port));assert.equal(result.smtpAccepted,null);assert.equal(result.retryable,true);});
test('untrusted TLS certificates fail validation without sending MAIL or downgrading',()=>mock({starttls:true,certificate:true},async(port,commands)=>{const result=await smtpSession({...session(port),requireTls:true});assert.equal(result.reasonCode,'TLS_FAILED');assert.equal(commands.some(c=>c.startsWith('MAIL')),false);}));
test('TCP connect deadline cleans up an unresponsive transport',async()=>{
  const {EventEmitter}=require('node:events');class HangingSocket extends EventEmitter{destroyed=false;connect(){return this;}destroy(){this.destroyed=true;this.emit('close');return this;}}
  const socket=new HangingSocket();const result=await smtpSession({...session(25),timeouts:{connect:10,session:100},testOnlySocketFactory:()=>socket});assert.equal(result.reasonCode,'TCP_TIMEOUT');assert.equal(socket.destroyed,true);
});
