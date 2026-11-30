// Passwords (scrypt), sessions (random token in an HttpOnly cookie; only its hash is
// stored) and a simple limit on failed sign-ins.

import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

const N = 16384;
const KEYLEN = 64;

export function hashPassword(password) {
  const salt = randomBytes(16);
  const hash = scryptSync(String(password), salt, KEYLEN, { N });
  return `scrypt$${N}$${salt.toString('base64')}$${hash.toString('base64')}`;
}

export function verifyPassword(password, stored) {
  const [kind, n, salt, hash] = String(stored || '').split('$');
  if (kind !== 'scrypt' || !salt || !hash) return false;
  const want = Buffer.from(hash, 'base64');
  const got = scryptSync(String(password), Buffer.from(salt, 'base64'), want.length, { N: Number(n) || N });
  return got.length === want.length && timingSafeEqual(got, want);
}

export const PASSWORD_MIN = 10;
export function passwordProblem(password) {
  const p = String(password || '');
  if (p.length < PASSWORD_MIN) return `Use at least ${PASSWORD_MIN} characters.`;
  if (p.length > 200) return 'Use at most 200 characters.';
  return '';
}

// A readable one-time password the admin hands over: four groups of letters and digits.
export function generatePassword() {
  const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789';
  const bytes = randomBytes(16);
  let out = '';
  for (let i = 0; i < 16; i++) out += alphabet[bytes[i] % alphabet.length] + (i % 4 === 3 && i < 15 ? '-' : '');
  return out;
}

export const newSessionToken = () => randomBytes(32).toString('base64url');
export const sessionId = token => createHash('sha256').update(String(token)).digest('hex');

export const SESSION_DAYS = 14;
export const COOKIE = 'cb_session';

export function sessionCookie(token, { secure }) {
  const attrs = [`${COOKIE}=${token}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${SESSION_DAYS * 86400}`];
  if (secure) attrs.push('Secure');
  return attrs.join('; ');
}

export function clearCookie({ secure }) {
  return `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure ? '; Secure' : ''}`;
}

export function readCookie(header, name = COOKIE) {
  for (const part of String(header || '').split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return v.join('=');
  }
  return '';
}

// At most 8 failed sign-ins per email and 30 per address in 15 minutes.
export function createLoginLimiter({ windowMs = 15 * 60000, perEmail = 8, perIp = 30 } = {}) {
  const hits = new Map();
  const bump = key => {
    const now = Date.now();
    const list = (hits.get(key) || []).filter(t => now - t < windowMs);
    list.push(now);
    hits.set(key, list);
  };
  const count = key => (hits.get(key) || []).filter(t => Date.now() - t < windowMs).length;
  // Forget old entries now and then, so random emails cannot grow the map without end.
  setInterval(() => {
    const now = Date.now();
    for (const [k, list] of hits) if (!list.some(t => now - t < windowMs)) hits.delete(k);
  }, windowMs).unref?.();
  return {
    blocked: (email, ip) => count('e:' + String(email).toLowerCase()) >= perEmail || count('i:' + ip) >= perIp,
    fail(email, ip) { bump('e:' + String(email).toLowerCase()); bump('i:' + ip); },
    clear: email => hits.delete('e:' + String(email).toLowerCase()),
  };
}
