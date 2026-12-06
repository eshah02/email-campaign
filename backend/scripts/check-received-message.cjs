#!/usr/bin/env node
// Phase 7D operator tool for the live delivery test: evaluates the authentication results recorded in a
// received message's headers (saved from the test mailbox as .eml or plain headers). Offline: it reads the
// file, connects to nothing and prints only the summary (no addresses' local parts, no message body).
//   node scripts/check-received-message.cjs --domain <sending domain> <file> [--policy-strict-dkim] [--policy-strict-spf]
// Exit code 0 only for verdict PASS (aligned DKIM pass and DMARC pass).
'use strict';
const fs=require('node:fs'),path=require('node:path');
const {evaluateReceivedMessage}=require(path.join(__dirname,'..','dist','sending','received-authentication'));
const args=process.argv.slice(2),flag=n=>args.includes(n),value=n=>{const i=args.indexOf(n);return i>=0?args[i+1]:undefined};
const domain=value('--domain'),file=args.filter((a,i)=>!a.startsWith('--')&&args[i-1]!=='--domain').pop();
if(!domain||!/^[a-z0-9.-]+\.[a-z0-9-]+$/i.test(domain)||!file){console.error('usage: check-received-message.cjs --domain <domain> <file>');process.exit(2);}
const result=evaluateReceivedMessage(fs.readFileSync(file,'utf8'),domain,{dkimAlignment:flag('--policy-strict-dkim')?'s':'r',spfAlignment:flag('--policy-strict-spf')?'s':'r'});
console.log(JSON.stringify(result,null,1));process.exitCode=result.verdict==='PASS'?0:1;
