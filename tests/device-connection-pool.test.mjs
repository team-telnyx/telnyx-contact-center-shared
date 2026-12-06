import test from 'node:test';
import assert from 'node:assert/strict';
import https from 'node:https';
import {once} from 'node:events';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {X509Certificate} from 'node:crypto';
import {createDeviceConnectionPool} from '../lib/hardphones/device-connection-pool.mjs';

test('reused TLS stays pinned, bounded and evicted after an uncertain request without replay',async t=>{
 const dir=mkdtempSync(join(tmpdir(),'cti-pool-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
 execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=cti-fixture','-keyout',join(dir,'key.pem'),'-out',join(dir,'cert.pem')],{stdio:'ignore'});
 const cert=readFileSync(join(dir,'cert.pem')),fingerprint=new X509Certificate(cert).fingerprint256;
 let handshakes=0,mutations=0;const requests=[];
 const server=https.createServer({key:readFileSync(join(dir,'key.pem')),cert},(req,res)=>{
  requests.push(req.headers.authorization);
  if(req.method==='POST'){mutations++;req.socket.destroy();}else res.end('ok');
 });
 server.on('secureConnection',()=>handshakes++);server.on('tlsClientError',()=>{});
 server.listen(0,'127.0.0.1');await once(server,'listening');
 const pool=createDeviceConnectionPool({idleMs:50,maxAgeMs:200,maxEntries:2});
 t.after(async()=>{pool.close();server.closeAllConnections();await new Promise(r=>server.close(r));});
 const options={host:'127.0.0.1',port:server.address().port,fingerprint};
 async function request(pin=fingerprint,method='GET'){
  const lease=pool.acquire({...options,fingerprint:pin});
  let completed=false;
  try{return await new Promise((resolve,reject)=>{
   const req=https.request({host:options.host,port:options.port,agent:lease.agent,method,headers:{Authorization:'Basic test-only'}},res=>{res.resume();res.on('end',()=>{completed=true;resolve(req.reusedSocket);});res.on('error',reject);});
   req.on('error',reject);req.end();
  });}finally{lease.release(!completed);}
 }
 assert.throws(()=>pool.acquire({...options,fingerprint:null}),/certificate_required/);
 assert.equal(await request(),false);assert.equal(await request(),true);assert.equal(handshakes,1);
 const count=requests.length;
 await assert.rejects(request(Array(32).fill('00').join(':')),/certificate_changed/);
 assert.equal(requests.length,count,'A different pin must not reuse the authenticated socket or receive credentials');
 assert.equal(await request(),false);
 await assert.rejects(request(fingerprint,'POST'));
 assert.equal(mutations,1,'An uncertain mutation is never retried');
 assert.equal(await request(),false,'Failed transport is evicted');
 await new Promise(r=>setTimeout(r,80));assert.equal(await request(),false,'Idle connections expire');
});
