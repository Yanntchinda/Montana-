'use strict';
const { randomBytes, scrypt, timingSafeEqual, createHash } = require('node:crypto');
const { promisify } = require('node:util');
const derive = promisify(scrypt);
const OPTIONS = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
async function hashPassword(password) {
  if (typeof password !== 'string' || password.length < 12 || Buffer.byteLength(password, 'utf8') > 1024)
    throw new Error('Le mot de passe doit comporter au moins 12 caractères.');
  const salt = randomBytes(16);
  const hash = await derive(password, salt, 32, OPTIONS);
  return `scrypt$32768$8$1$${salt.toString('base64url')}$${hash.toString('base64url')}`;
}
async function verifyPassword(password, encoded) {
  if (typeof password !== 'string' || Buffer.byteLength(password, 'utf8') > 1024 || typeof encoded !== 'string') return false;
  const parts = encoded.split('$');
  if (parts.length !== 6 || parts.slice(0,4).join('$') !== 'scrypt$32768$8$1') return false;
  const salt = Buffer.from(parts[4], 'base64url'), expected = Buffer.from(parts[5], 'base64url');
  if (salt.length !== 16 || expected.length !== 32) return false;
  const actual = await derive(password, salt, 32, OPTIONS);
  return timingSafeEqual(actual, expected);
}
function issueToken() { return randomBytes(32).toString('base64url'); }
function hashToken(token) { return createHash('sha256').update(token).digest('hex'); }
module.exports = { hashPassword, verifyPassword, issueToken, hashToken };
