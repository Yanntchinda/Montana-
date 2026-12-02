'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');const {generateKeyPairSync,sign}=require('node:crypto');const fs=require('node:fs');const os=require('node:os');const path=require('node:path');const {createAuth,validateProof}=require('./auth.cjs');
const day=86400000;function proof(key,now,exp){const a=Buffer.from(JSON.stringify({alg:'EdDSA',typ:'JWT'})).toString('base64url');const b=Buffer.from(JSON.stringify({sub:'1',iat:Math.floor(now/1000),exp:Math.floor(exp/1000),purpose:'offline-access'})).toString('base64url');return `${a}.${b}.${sign(null,Buffer.from(a+'.'+b),key).toString('base64url')}`}
test('connexion chiffrée, accès hors ligne 5 jours, vérification obligatoire et 30 jours',async()=>{
 const {privateKey,publicKey}=generateKeyPairSync('ed25519');let t=1700000000000,calls=0,deny=false;const expires=t+30*day;
 const request=async(url)=>{calls++;if(deny)throw Error('network');if(url.endsWith('/challenge'))return {ok:true,status:200,text:async()=>JSON.stringify({challenge:'b'.repeat(43)})};return {ok:true,status:200,text:async()=>JSON.stringify({token:'a'.repeat(43),expiresAt:expires,offlineProof:proof(privateKey,t,Math.min(t+5*day,expires))})}};
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'auth-test-'));const safe={isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from('enc:'+s),decryptString:b=>b.toString().slice(4)};
 const a=createAuth({config:{url:'https://example.com',publicKey:publicKey.export({type:'spki',format:'pem'})},safeStorage:safe,storePath:path.join(dir,'s'),request,now:()=>t});
 assert.equal((await a.login('alice','longpassword')).ok,true);assert.equal(calls,2);deny=true;t+=4*day;assert.equal((await a.status()).ok,true);assert.equal(calls,2);t+=2*day;assert.equal((await a.status()).ok,false);deny=false;assert.equal((await a.status()).ok,true);assert.equal(calls,5);t=expires;assert.equal((await a.status()).ok,false);fs.rmSync(dir,{recursive:true,force:true});
});
test('preuve falsifiée et configuration invalide refusées',async()=>{const k=generateKeyPairSync('ed25519'),other=generateKeyPairSync('ed25519');const p=proof(k.privateKey,1700000000000,1700000000000+day);assert.throws(()=>validateProof(p,other.publicKey,1700000000000));const a=createAuth({config:{url:'http://example.com'},safeStorage:{},storePath:''});assert.equal((await a.status()).ok,false)});
test('ouverture locale immédiate puis révocation en arrière-plan',async()=>{
 const {privateKey,publicKey}=generateKeyPairSync('ed25519');let t=1700000000000, verifyStatus=200, release, revoked;
 const notice=new Promise(resolve=>revoked=resolve);const expires=t+30*day;
 const request=async url=>{
  if(url.endsWith('/challenge'))return {ok:true,status:200,text:async()=>JSON.stringify({challenge:'b'.repeat(43)})};
  if(url.endsWith('/verify')){await new Promise(resolve=>release=resolve);return {ok:false,status:verifyStatus,text:async()=>JSON.stringify({code:'SESSION_INVALID'})};}
  return {ok:true,status:200,text:async()=>JSON.stringify({token:'a'.repeat(43),expiresAt:expires,offlineProof:proof(privateKey,t,t+5*day)})};
 };
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'auth-background-'));const safe={isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from(s),decryptString:b=>b.toString()};
 const a=createAuth({config:{url:'https://example.com',publicKey:publicKey.export({type:'spki',format:'pem'})},safeStorage:safe,storePath:path.join(dir,'s'),request,now:()=>t,onRevoked:revoked});
 try{assert.equal((await a.login('alice','longpassword')).ok,true);assert.equal((await a.status()).ok,true);await new Promise(resolve=>setTimeout(resolve,1100));assert.equal(typeof release,'function');verifyStatus=401;release();assert.match(await notice,/révoqué/);assert.equal((await a.status()).ok,false);}finally{fs.rmSync(dir,{recursive:true,force:true})}
});
test('une réponse tardive ne restaure pas la session après déconnexion',async()=>{
 const {privateKey,publicKey}=generateKeyPairSync('ed25519');const t=1700000000000,expires=t+30*day;let release,started;
 const start=new Promise(resolve=>started=resolve);
 const request=async url=>{
  if(url.endsWith('/challenge'))return {ok:true,status:200,text:async()=>JSON.stringify({challenge:'b'.repeat(43)})};
  if(url.endsWith('/verify')){started();await new Promise(resolve=>release=resolve);}
  return {ok:true,status:200,text:async()=>JSON.stringify({token:'a'.repeat(43),expiresAt:expires,offlineProof:proof(privateKey,t,t+5*day)})};
 };
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'auth-race-')),safe={isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from(s),decryptString:b=>b.toString()};
 const a=createAuth({config:{url:'https://example.com',publicKey:publicKey.export({type:'spki',format:'pem'})},safeStorage:safe,storePath:path.join(dir,'s'),request,now:()=>t});
 try{assert.equal((await a.login('alice','longpassword')).ok,true);assert.equal((await a.status()).ok,true);await start;assert.equal((await a.logout()).ok,true);release();await new Promise(resolve=>setImmediate(resolve));assert.equal((await a.status()).ok,false);assert.ok(fs.existsSync(path.join(dir,'s.device')));}finally{fs.rmSync(dir,{recursive:true,force:true})}
});
