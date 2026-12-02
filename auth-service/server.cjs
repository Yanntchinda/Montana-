'use strict';
// Serveur d'authentification : à déployer derrière un proxy HTTPS de confiance.
const http = require('node:http');
const { createHash, createPrivateKey, createPublicKey, verify, sign, randomUUID } = require('node:crypto');
const net = require('node:net');
const { createClient } = require('@libsql/client');
const { hashPassword, verifyPassword, issueToken, hashToken } = require('./security.cjs');
const DAY = 86400000, SESSION = 30 * DAY, OFFLINE = 5 * DAY;
function clientIp(req, mode) {
  // Cloud Run ajoute l'IP de la connexion au bout de X-Forwarded-For.
  // Ne pas utiliser derrière un proxy non vérifié : aucun en-tête client n'est fiable.
  const raw = mode === 'cloud-run' ? String(req.headers['x-forwarded-for'] || '').split(',').at(-1).trim() : req.socket.remoteAddress;
  const ip = raw?.startsWith('::ffff:') ? raw.slice(7) : raw;
  if (!net.isIP(ip)) return null;
  try { return net.isIP(ip) === 6 ? new URL(`http://[${ip}]/`).hostname.slice(1,-1) : ip; } catch { return null; }
}
// Render peut conserver les retours à la ligne, les encoder en \n ou les aplatir.
function parseSigningKey(value) {
  if(typeof value!=='string' || value.length>4096) throw Error('AUTH_PRIVATE_KEY invalide : clé privée Ed25519 PEM attendue.');
  const normalized=value.trim().replace(/\\r\\n|\\n|\\r/g, '\n').trim();
  const match=normalized.match(/^-----BEGIN PRIVATE KEY-----\s*([A-Za-z0-9+/=\s]+?)\s*-----END PRIVATE KEY-----$/);
  if(!match) throw Error('AUTH_PRIVATE_KEY invalide : clé privée Ed25519 PEM attendue.');
  const data=match[1].replace(/\s/g,'');
  if(!/^[A-Za-z0-9+/]+={0,2}$/.test(data)||data.length%4!==0) throw Error('AUTH_PRIVATE_KEY invalide : contenu PEM malformé.');
  let key;try {key=createPrivateKey({key:Buffer.from(data,'base64'),format:'der',type:'pkcs8'});}catch {throw Error('AUTH_PRIVATE_KEY invalide : impossible de lire la clé privée.');}
  if(key.asymmetricKeyType!=='ed25519') throw Error('AUTH_PRIVATE_KEY invalide : clé Ed25519 requise.');
  return key;
}
function encode(payload) { return Buffer.from(JSON.stringify(payload)).toString('base64url'); }
function lease(privateKey, userId, expiresAt, now = Date.now()) {
  const header = encode({alg:'EdDSA',typ:'JWT'});
  const payload = encode({sub:userId,iat:Math.floor(now/1000),exp:Math.floor(Math.min(expiresAt, now+OFFLINE)/1000),purpose:'offline-access'});
  const message = `${header}.${payload}`;
  return `${message}.${sign(null,Buffer.from(message),privateKey).toString('base64url')}`;
}
function json(res,status,body,origin,allowed) {
  const headers = {'content-type':'application/json; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff'};
  if (origin && allowed.includes(origin)) { headers['access-control-allow-origin'] = origin; headers.vary='Origin'; }
  res.writeHead(status,headers); res.end(JSON.stringify(body));
}
async function readJson(req) {
  const parts=[]; let length=0;
  for await (const chunk of req) { length+=chunk.length; if(length>8192) throw Error('body too large'); parts.push(chunk); }
  return JSON.parse(Buffer.concat(parts).toString('utf8'));
}
function createApp({db,privateKey,allowedOrigins=[],proxyMode='direct',now=Date.now,dummyHash}) {
  if (!db || !privateKey || !dummyHash) throw Error('Missing security configuration');
  // Garde-fou local : limité par instance, remis à zéro au redémarrage.
  // Ce n'est pas une protection anti-DDoS distribuée.
  const budgets=new Map();
  function processLimit(kind, max) {
    const time=now(); let bucket=budgets.get(kind);
    if(!bucket || time<bucket.start || time-bucket.start>=60000) {bucket={start:time,count:0};budgets.set(kind,bucket);}
    return ++bucket.count<=max;
  }
  async function limit(ip, username) {
    const time = now(), windowStart = time - 15*60*1000;
    // Render: l'adresse de socket est un proxy partagé. Ne pas l'utiliser comme identité client.
    const keys=proxyMode==='render'?['account:'+username.toLowerCase()]:['ip:'+ip,'account:'+username.toLowerCase()];
    for (const key of keys) {
      const result = await db.execute({sql:`INSERT INTO login_limits(key,window_start,attempts) VALUES(?,?,1)
        ON CONFLICT(key) DO UPDATE SET attempts=CASE WHEN window_start < ? THEN 1 ELSE attempts+1 END,
        window_start=CASE WHEN window_start < ? THEN excluded.window_start ELSE window_start END RETURNING attempts`,args:[key,time,windowStart,windowStart]});
      if (Number(result.rows[0].attempts) > 10) return false;
    }
    return true;
  }
  return async (req,res) => {
    const origin=req.headers.origin;
    if (origin && !allowedOrigins.includes(origin)) return json(res,403,{error:'Origine non autorisée'},origin,allowedOrigins);
    if(req.method==='OPTIONS') {
      if (!origin || !allowedOrigins.includes(origin)) return json(res,403,{error:'Origine non autorisée'},origin,allowedOrigins);
      res.writeHead(204,{'access-control-allow-origin':origin,'access-control-allow-methods':'POST, OPTIONS','access-control-allow-headers':'content-type, authorization','access-control-max-age':'600',vary:'Origin'}); return res.end();
    }
    if(req.method==='GET' && req.url==='/health') return json(res,200,{ok:true},origin,allowedOrigins);
    const ip=proxyMode==='render'?null:clientIp(req,proxyMode);
    if(proxyMode!=='render' && !ip) return json(res,400,{error:'Adresse IP indisponible'},origin,allowedOrigins);
    if(req.method!=='POST' || !['/challenge','/login','/verify','/logout'].includes(req.url)) return json(res,404,{error:'Introuvable'},origin,allowedOrigins);
    // Garde-fou grossier par instance, peut limiter tous les clients en surcharge.
    const bucket=req.url==='/challenge'?'challenge':req.url==='/login'?'login':'session';
    if(!processLimit(bucket,bucket==='challenge'?120:bucket==='login'?60:240)) return json(res,429,{error:'Service temporairement saturé'},origin,allowedOrigins);
    try {
      if(req.url==='/challenge') {
        const challenge=issueToken(), timestamp=now();
        await db.execute({sql:'DELETE FROM device_challenges WHERE expires_at <= ?',args:[timestamp]});
        await db.execute({sql:'INSERT INTO device_challenges(challenge_hash,expires_at) VALUES(?,?)',args:[hashToken(challenge),timestamp+120000]});
        return json(res,200,{challenge},origin,allowedOrigins);
      }
      const body=await readJson(req);
      const challenge=body.challenge, deviceKey=body.deviceKey, signature=body.signature;
      if(typeof challenge!=='string'||! /^[A-Za-z0-9_-]{43}$/.test(challenge)||typeof deviceKey!=='string'||deviceKey.length>256||typeof signature!=='string'||! /^[A-Za-z0-9_-]{86}$/.test(signature)) return json(res,400,{error:'Preuve appareil invalide'},origin,allowedOrigins);
      let device;
      try {
        device=createPublicKey({key:Buffer.from(deviceKey,'base64url'),format:'der',type:'spki'});
        if(device.asymmetricKeyType!=='ed25519'||device.export({type:'spki',format:'der'}).toString('base64url')!==deviceKey) throw Error();
      } catch { return json(res,400,{error:'Clé appareil invalide'},origin,allowedOrigins); }
      const auth=String(req.headers.authorization||'');
      const username=typeof body.username==='string'?body.username.trim():'';
      const message=JSON.stringify(['montana-device-v1',req.url,challenge,deviceKey,req.url==='/login'?username:hashToken(auth)]);
      if(!verify(null,Buffer.from(message),device,Buffer.from(signature,'base64url'))) return json(res,401,{error:'Preuve appareil invalide'},origin,allowedOrigins);
      const consumed=await db.execute({sql:'DELETE FROM device_challenges WHERE challenge_hash=? AND expires_at>? RETURNING challenge_hash',args:[hashToken(challenge),now()]});
      if(!consumed.rows.length) return json(res,401,{error:'Défi expiré ou déjà utilisé'},origin,allowedOrigins);
      if(req.url==='/login') {
        if (!/^[a-zA-Z0-9._@-]{3,100}$/.test(username) || typeof body.password!=='string' || Buffer.byteLength(body.password)>1024) return json(res,400,{error:'Données invalides'},origin,allowedOrigins);
        if (!await limit(ip,username)) return json(res,429,{error:'Trop de tentatives. Réessayez plus tard.'},origin,allowedOrigins);
        const result=await db.execute({sql:'SELECT id,password_hash,disabled FROM users WHERE username = ? COLLATE NOCASE',args:[username]});
        const user=result.rows[0], match=await verifyPassword(body.password,user?.password_hash || dummyHash);
        if(!user || !match || Number(user.disabled)) return json(res,401,{error:'Connexion refusée'},origin,allowedOrigins);
        // Atomic compare-and-set prevents simultaneous bindings to different devices.
        const bound=await db.execute({sql:'UPDATE users SET device_key = COALESCE(device_key, ?) WHERE id = ? AND disabled = 0 AND (device_key IS NULL OR device_key = ?) RETURNING id',args:[deviceKey,user.id,deviceKey]});
        if(!bound.rows.length) return json(res,401,{error:'Connexion refusée'},origin,allowedOrigins);
        const token=issueToken(), timestamp=now(), expiry=timestamp+SESSION;
        const sessionCreated=await db.execute({sql:'INSERT INTO sessions(token_hash,user_id,created_at,expires_at) SELECT ?,id,?,? FROM users WHERE id=? AND disabled=0 AND device_key=? RETURNING user_id',args:[hashToken(token),timestamp,expiry,user.id,deviceKey]});
        if(!sessionCreated.rows.length) return json(res,401,{error:'Connexion refusée'},origin,allowedOrigins);
        return json(res,200,{token,expiresAt:expiry,offlineProof:lease(privateKey,String(user.id),expiry,timestamp)},origin,allowedOrigins);
      }
      if(!/^Bearer [A-Za-z0-9_-]{43}$/.test(auth)) return json(res,401,{error:'Session invalide'},origin,allowedOrigins);
      const tokenHash=hashToken(auth.slice(7)), timestamp=now();
      if(req.url==='/logout') {
        await db.execute({sql:'UPDATE sessions SET revoked_at = ? WHERE token_hash = ? AND user_id IN (SELECT id FROM users WHERE device_key=?)',args:[timestamp,tokenHash,deviceKey]});
        return json(res,200,{ok:true},origin,allowedOrigins);
      }
      const r=await db.execute({sql:'SELECT s.user_id,s.expires_at FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND s.revoked_at IS NULL AND s.expires_at>? AND u.disabled=0 AND u.device_key=?',args:[tokenHash,timestamp,deviceKey]});
      const session=r.rows[0];
      if(!session) return json(res,401,{error:'Session invalide',code:'SESSION_INVALID'},origin,allowedOrigins);
      return json(res,200,{expiresAt:Number(session.expires_at),offlineProof:lease(privateKey,String(session.user_id),Number(session.expires_at),timestamp)},origin,allowedOrigins);
    } catch(err) { console.error('Authentication error:',err.message); return json(res,500,{error:'Service indisponible'},origin,allowedOrigins); }
  };
}
async function main() {
  const { TURSO_DATABASE_URL, TURSO_AUTH_TOKEN, AUTH_PRIVATE_KEY, AUTH_ALLOWED_ORIGINS='', AUTH_PROXY_MODE='direct' }=process.env;
  if(!TURSO_DATABASE_URL || !TURSO_AUTH_TOKEN || !AUTH_PRIVATE_KEY) throw Error('Turso and signing configuration required');
  if(!['direct','cloud-run','render'].includes(AUTH_PROXY_MODE)) throw Error('Invalid proxy mode');
  const privateKey=parseSigningKey(AUTH_PRIVATE_KEY);
  const db=createClient({url:TURSO_DATABASE_URL,authToken:TURSO_AUTH_TOKEN});
  const dummyHash=await hashPassword(randomUUID()+randomUUID());
  const handler=createApp({db,privateKey,allowedOrigins:AUTH_ALLOWED_ORIGINS.split(',').map(x=>x.trim()).filter(Boolean),proxyMode:AUTH_PROXY_MODE,dummyHash});
  http.createServer(handler).listen(Number(process.env.PORT||8080),'0.0.0.0',()=>console.log('Authentication service listening'));
}
if(require.main===module) main().catch(e=>{console.error(e.message);process.exit(1)});
module.exports={createApp,clientIp,parseSigningKey,lease,DAY,SESSION,OFFLINE};
