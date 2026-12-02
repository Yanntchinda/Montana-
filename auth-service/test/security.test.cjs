'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { hashPassword, verifyPassword, issueToken, hashToken } = require('../security.cjs');
test('hash salé et vérification', async () => {
  const pass = 'Une phrase secrète longue!';
  const a = await hashPassword(pass), b = await hashPassword(pass);
  assert.notEqual(a,b); assert.equal(await verifyPassword(pass,a),true);
  assert.equal(await verifyPassword('incorrect',a),false); assert.equal(await verifyPassword(pass,'malformé'),false);
  await assert.rejects(hashPassword('court'));
});
test('jetons aléatoires et stockage par empreinte', () => {
  const a=issueToken(), b=issueToken(); assert.notEqual(a,b);
  assert.equal(Buffer.from(a,'base64url').length,32); assert.notEqual(hashToken(a),a); assert.notEqual(hashToken(a),hashToken(b));
});
test('clé de signature PEM : retours à la ligne, échappés et aplatis', () => {
  const crypto=require('node:crypto');const {parseSigningKey}=require('../server.cjs');
  const key=crypto.generateKeyPairSync('ed25519').privateKey;
  const pem=key.export({format:'pem',type:'pkcs8'});
  for(const input of [pem,pem.replace(/\n/g,'\\n'),pem.replace(/\n/g,'\\r\\n'),pem.replace(/\n/g,' ')]) {
    assert.equal(parseSigningKey(input).export({format:'der',type:'pkcs8'}).toString('hex'),key.export({format:'der',type:'pkcs8'}).toString('hex'));
  }
  assert.throws(()=>parseSigningKey('pas une clé'),/AUTH_PRIVATE_KEY invalide/);
  assert.throws(()=>parseSigningKey(crypto.generateKeyPairSync('rsa',{modulusLength:2048}).privateKey.export({format:'pem',type:'pkcs8'})),/clé Ed25519/);
});
