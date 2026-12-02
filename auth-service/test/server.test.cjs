'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs');const http=require('node:http');const path=require('node:path');const crypto=require('node:crypto');const {createClient}=require('@libsql/client');const {hashPassword}=require('../security.cjs');const {createApp}=require('../server.cjs');const {createAuth}=require('../../electron/auth.cjs');
test('association appareil, refus autre appareil et révocation',async()=>{
 const db=createClient({url:'file::memory:'});await db.executeMultiple(fs.readFileSync(path.join(__dirname,'../schema.sql'),'utf8'));
 await db.execute({sql:'INSERT INTO users(id,username,password_hash,created_at) VALUES(?,?,?,?)',args:['1','alice',await hashPassword('mot-de-passe-solide'),1]});
 const signing=crypto.generateKeyPairSync('ed25519'),dummy=await hashPassword('un-autre-mot-de-passe');let now=1700000000000;
 const server=http.createServer(createApp({db,privateKey:signing.privateKey,dummyHash:dummy,now:()=>now}));await new Promise(r=>server.listen(0,'127.0.0.1',r));const url='http://127.0.0.1:'+server.address().port;
 const dir=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'devices-'));
 const safe={isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from(s),decryptString:b=>b.toString()};
 const mk=name=>createAuth({config:{url:'https://example.test',publicKey:signing.publicKey.export({type:'spki',format:'pem'})},safeStorage:safe,storePath:path.join(dir,name),now:()=>now,request:(u,opts)=>fetch(url+new URL(u).pathname,opts)});
 try {const a=mk('a'),b=mk('b');assert.deepEqual(await a.login('alice','mot-de-passe-solide'),{ok:true});assert.equal((await b.login('alice','mot-de-passe-solide')).ok,false);assert.equal((await a.status()).ok,true);
 now+=6*86400000;assert.equal((await a.status()).ok,true);
 await db.execute("UPDATE users SET device_key=NULL WHERE id='1'");await db.execute("UPDATE sessions SET revoked_at=1 WHERE user_id='1'");
 assert.equal((await b.login('alice','mot-de-passe-solide')).ok,true);now+=6*86400000;assert.equal((await a.status()).ok,false);
 } finally {server.close();db.close();fs.rmSync(dir,{recursive:true,force:true});}
});
test('un défi ne peut pas être réutilisé',async()=>{
 const db=createClient({url:'file::memory:'});await db.executeMultiple(fs.readFileSync(path.join(__dirname,'../schema.sql'),'utf8'));const signing=crypto.generateKeyPairSync('ed25519');const dummy=await hashPassword('un-autre-mot-de-passe');await db.execute({sql:'INSERT INTO users(id,username,password_hash,created_at) VALUES(?,?,?,?)',args:['1','alice',await hashPassword('mot-de-passe-solide'),1]});
 const server=http.createServer(createApp({db,privateKey:signing.privateKey,dummyHash:dummy}));await new Promise(r=>server.listen(0,'127.0.0.1',r));const base='http://127.0.0.1:'+server.address().port;
 const call=(p,b)=>fetch(base+p,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(b)});
 try{const challenge=(await (await call('/challenge',{})).json()).challenge,k=crypto.generateKeyPairSync('ed25519'),deviceKey=k.publicKey.export({type:'spki',format:'der'}).toString('base64url');const signature=crypto.sign(null,Buffer.from(JSON.stringify(['montana-device-v1','/login',challenge,deviceKey,'alice'])),k.privateKey).toString('base64url');const body={challenge,deviceKey,signature,username:'alice',password:'mot-de-passe-solide'};assert.equal((await call('/login',{...body,username:'mallory'})).status,401);assert.equal((await call('/login',body)).status,200);assert.equal((await call('/login',body)).status,401);}finally{server.close();db.close()}
});
test('Render : le proxy partagé ne bloque pas onze comptes et les défis sont limités',async()=>{
 const db=createClient({url:'file::memory:'});await db.executeMultiple(fs.readFileSync(path.join(__dirname,'../schema.sql'),'utf8'));const signing=crypto.generateKeyPairSync('ed25519');const dummy=await hashPassword('un-autre-mot-de-passe');
 const server=http.createServer(createApp({db,privateKey:signing.privateKey,dummyHash:dummy,proxyMode:'render'}));await new Promise(r=>server.listen(0,'127.0.0.1',r));const base='http://127.0.0.1:'+server.address().port;
 const call=(p,b)=>fetch(base+p,{method:'POST',headers:{'content-type':'application/json','x-forwarded-for':'1.2.3.4'},body:JSON.stringify(b)});
 try{
  const k=crypto.generateKeyPairSync('ed25519'),deviceKey=k.publicKey.export({type:'spki',format:'der'}).toString('base64url');
  for(let i=0;i<11;i++){const username='utilisateur'+i;const challenge=(await(await call('/challenge',{})).json()).challenge;const signature=crypto.sign(null,Buffer.from(JSON.stringify(['montana-device-v1','/login',challenge,deviceKey,username])),k.privateKey).toString('base64url');const response=await call('/login',{challenge,deviceKey,signature,username,password:'incorrect'});assert.equal(response.status,401,`compte ${i} ne doit pas être bloqué par l'IP du proxy`);}
  for(let i=11;i<120;i++)assert.equal((await call('/challenge',{})).status,200);
  assert.equal((await call('/challenge',{})).status,429);
 }finally{server.close();db.close()}
});
