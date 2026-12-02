'use strict';
// Gestionnaire côté processus principal Electron. Aucun jeton n'est exposé au rendu.
const fs=require('node:fs');const path=require('node:path');const crypto=require('node:crypto');
const FIVE=5*86400000, MONTH=30*86400000;
function validateProof(jwt,key,now=Date.now()) {
  if(typeof jwt!=='string' || jwt.length>4096) throw Error('Preuve invalide');
  const parts=jwt.split('.');if(parts.length!==3)throw Error('Preuve invalide');
  let h,p;try {h=JSON.parse(Buffer.from(parts[0],'base64url'));p=JSON.parse(Buffer.from(parts[1],'base64url'));}catch{throw Error('Preuve invalide');}
  if(h.alg!=='EdDSA'||h.typ!=='JWT'||p.purpose!=='offline-access'||typeof p.sub!=='string'||!Number.isSafeInteger(p.iat)||!Number.isSafeInteger(p.exp)||p.iat>Math.floor(now/1000)+60||p.exp<=Math.floor(now/1000)||p.exp-p.iat>FIVE/1000||!crypto.verify(null,Buffer.from(parts[0]+'.'+parts[1]),key,Buffer.from(parts[2],'base64url')))throw Error('Preuve invalide ou expirée');
  return p;
}
function createAuth({config,safeStorage,storePath,request=fetch,now=Date.now,onRevoked=()=>{}}) {
  let key,url;
  try {url=new URL(config?.url);if(url.protocol!=='https:'||url.username||url.password||url.search||url.hash)throw Error();key=crypto.createPublicKey(config.publicKey);if(key.asymmetricKeyType!=='ed25519')throw Error();}catch {return {status:async()=>({ok:false,error:'Authentification non configurée. Contactez l’administrateur.'}),login:async()=>({ok:false,error:'Authentification non configurée. Contactez l’administrateur.'}),logout:async()=>({ok:true})};}
  url.pathname=url.pathname.replace(/\/$/,'');
  let saved=null, generation=0, refreshTask=null, lastRefresh=0;
  function remove(){saved=null;try{fs.unlinkSync(storePath)}catch(e){if(e.code!=='ENOENT')throw e}}
  function persist(data){if(!safeStorage.isEncryptionAvailable())throw Error('Stockage chiffré indisponible sur cet appareil.');fs.mkdirSync(path.dirname(storePath),{recursive:true});const tmp=storePath+'.tmp';fs.writeFileSync(tmp,safeStorage.encryptString(JSON.stringify(data)),{mode:0o600});fs.renameSync(tmp,storePath);saved=data;}
  function read(){if(saved)return saved;if(!safeStorage.isEncryptionAvailable())throw Error('Stockage chiffré indisponible sur cet appareil.');try{const d=JSON.parse(safeStorage.decryptString(fs.readFileSync(storePath)));if(!d||typeof d.token!=='string')throw Error();saved=d;return d;}catch(e){if(e.code==='ENOENT')return null;throw Error('Session enregistrée illisible. Reconnectez-vous.');}}
  function deviceIdentity(){
    if(!safeStorage.isEncryptionAvailable()) throw Error('Stockage chiffré indisponible sur cet appareil.');
    const file=storePath+'.device'; let privateKey;
    try { privateKey=crypto.createPrivateKey(safeStorage.decryptString(fs.readFileSync(file))); }
    catch(e) {
      if(e.code!=='ENOENT') throw Error('Clé de cet appareil illisible. Contactez l’administrateur.');
      privateKey=crypto.generateKeyPairSync('ed25519').privateKey;
      fs.mkdirSync(path.dirname(file),{recursive:true});
      // wx : ne jamais remplacer une identité déjà créée par une autre fenêtre/processus.
      try { fs.writeFileSync(file,safeStorage.encryptString(privateKey.export({type:'pkcs8',format:'pem'})),{mode:0o600,flag:'wx'}); }
      catch(err) { if(err.code!=='EEXIST') throw err; privateKey=crypto.createPrivateKey(safeStorage.decryptString(fs.readFileSync(file))); }
    }
    if(privateKey.asymmetricKeyType!=='ed25519') throw Error('Clé appareil invalide.');
    return {privateKey,deviceKey:crypto.createPublicKey(privateKey).export({type:'spki',format:'der'}).toString('base64url')};
  }
  async function rawApi(endpoint,body,token){
    const target=new URL(url.toString());target.pathname=url.pathname.replace(/\/$/,'')+'/'+endpoint;
    let res;try{res=await request(target.toString(),{method:'POST',headers:{'content-type':'application/json',...(token?{authorization:'Bearer '+token}:{})},body:JSON.stringify(body||{}),signal:AbortSignal.timeout(90000),redirect:'error'});}catch{throw Error('Connexion au serveur impossible. Vérifiez votre connexion Internet.');}
    if(res.status===401||res.status===403){const e=Error('Connexion refusée ou session invalide.');if(endpoint==='verify'&&res.status===401){try{const text=await res.text();if(text.length<=8192&&JSON.parse(text).code==='SESSION_INVALID')e.revoked=true;}catch{}}throw e;}
    if(res.status===429)throw Error('Trop de tentatives. Réessayez plus tard.');
    if(!res.ok)throw Error('Service d’authentification indisponible.');
    const text=await res.text();if(text.length>8192)throw Error('Réponse serveur invalide.');try{return JSON.parse(text)}catch{throw Error('Réponse serveur invalide.');}
  }
  async function api(endpoint,body,token){
    const {privateKey,deviceKey}=deviceIdentity();
    const {challenge}=await rawApi('challenge',{});
    if(typeof challenge!=='string'||! /^[A-Za-z0-9_-]{43}$/.test(challenge)) throw Error('Défi serveur invalide.');
    const auth=token?'Bearer '+token:'';
    const bound=endpoint==='login'?body.username.trim():crypto.createHash('sha256').update(auth).digest('hex');
    const message=JSON.stringify(['montana-device-v1','/'+endpoint,challenge,deviceKey,bound]);
    const signature=crypto.sign(null,Buffer.from(message),privateKey).toString('base64url');
    return rawApi(endpoint,{...body,challenge,deviceKey,signature},token);
  }
  async function login(username,password){const version=++generation;try{
    if(typeof username!=='string'||typeof password!=='string'||username.length>100||Buffer.byteLength(password)>1024)throw Error('Identifiants invalides.');
    const r=await api('login',{username,password});const n=now(),proof=validateProof(r.offlineProof,key,n);
    if(typeof r.token!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(r.token)||!Number.isSafeInteger(r.expiresAt)||r.expiresAt<=n||r.expiresAt>n+MONTH+60000||proof.exp*1000>r.expiresAt+1000)throw Error('Réponse serveur invalide.');
    if(version!==generation)throw Error('Connexion annulée.');
    persist({token:r.token,expiresAt:r.expiresAt,offlineProof:r.offlineProof,lastSeen:n});return {ok:true};
  }catch(e){return {ok:false,error:e.message}}}
  async function refresh(d,version){
    const r=await api('verify',{},d.token), n=now(), proof=validateProof(r.offlineProof,key,n);
    if(r.expiresAt!==d.expiresAt||proof.exp*1000>d.expiresAt+1000)throw Error('Réponse serveur invalide.');
    if(version!==generation)throw Error('Vérification annulée.');
    const current=read();
    if(!current||current.token!==d.token)throw Error('Vérification annulée.');
    if(n>=current.expiresAt||n<current.lastSeen-60000)throw Error('Session expirée ou horloge modifiée.');
    persist({...current,offlineProof:r.offlineProof,lastSeen:Math.max(n,current.lastSeen)});
    return {ok:true};
  }
  function refreshInBackground(d){
    if(refreshTask || (lastRefresh && now()-lastRefresh<15*60000))return;
    lastRefresh=now();
    const version=generation;
    refreshTask=refresh(d,version).catch(e=>{
      if(e.revoked&&version===generation){
        try { const current=read();
          if(current&&current.token===d.token){generation++;remove();onRevoked('Cette session ou cet appareil a été révoqué. Reconnectez-vous.');}
        } catch (_) { /* Ne jamais convertir une erreur de stockage en révocation. */ }
      }
    }).finally(()=>{refreshTask=null;});
  }
  async function status(){try{
    const version=generation;
    const d=read();if(!d)return {ok:false,error:'Connectez-vous pour continuer.'};
    const n=now();if(!Number.isSafeInteger(d.lastSeen)||n<d.lastSeen-60000)throw Error('Horloge modifiée. Une nouvelle connexion est nécessaire.');
    if(!Number.isSafeInteger(d.expiresAt)||n>=d.expiresAt){generation++;remove();throw Error('Session expirée. Reconnectez-vous.');}
    try {
      validateProof(d.offlineProof,key,n);
      persist({...d,lastSeen:Math.max(n,d.lastSeen)});
      setTimeout(()=>{if(generation===version)refreshInBackground(d);},1000);
      return {ok:true};
    } catch(e) {if(!/Preuve invalide ou expirée/.test(e.message))throw e;}
    return await refresh(d,generation);
  }catch(e){return {ok:false,error:e.message}}}
  async function logout(){generation++;let d;try{d=read()}catch{};let revoked=!d;if(d){try{await api('logout',{},d.token);revoked=true}catch{}}
    try{remove()}catch{return {ok:false,error:'Impossible de supprimer la session locale.'};}
    return {ok:true,revoked};}
  return {status,login,logout};
}
module.exports={createAuth,validateProof};
