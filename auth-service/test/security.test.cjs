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
