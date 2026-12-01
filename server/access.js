// Who may sign in (Settings → Access control), the same rules as the CM page:
// anyone on an allowed email domain, the allowed emails, and the admin accounts.
// Admin accounts are the Content Team Admins; everyone else who is allowed is an AM
// unless the People tab makes them view-only.

import { createHash, randomBytes } from 'node:crypto';

export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const DOMAIN_RE = /^(?!-)[a-z0-9-]+(\.[a-z0-9-]+)+$/;
export const DEFAULT_ALLOWED_DOMAINS = ['moveaheadmedia.com', 'moveaheadmedia.com.au', 'moveaheadmedia.co.uk'];

export const normalizeEmail = e => String(e || '').trim().toLowerCase();
export const normalizeDomain = d => String(d || '').trim().toLowerCase().replace(/^@/, '');

export function evaluateAccess(email, rules) {
  const e = normalizeEmail(email);
  const domain = e.split('@')[1] || '';
  const isAdmin = (rules.adminEmails || []).map(normalizeEmail).includes(e);
  const allowed = isAdmin
    || (rules.allowedEmails || []).map(normalizeEmail).includes(e)
    || (rules.allowedDomains || []).map(normalizeDomain).includes(domain);
  return { allowed: Boolean(e) && allowed, isAdmin };
}

// Cleans what the admin typed: lower case, no duplicates, only valid entries.
export function cleanAccess(input = {}) {
  const uniq = list => [...new Set(list)];
  const list = v => (Array.isArray(v) ? v : String(v || '').split(/[\s,;]+/));
  const problems = [];
  const domains = uniq(list(input.allowedDomains).map(normalizeDomain).filter(Boolean));
  const emails = uniq(list(input.allowedEmails).map(normalizeEmail).filter(Boolean));
  const admins = uniq(list(input.adminEmails).map(normalizeEmail).filter(Boolean));
  for (const d of domains) if (!DOMAIN_RE.test(d)) problems.push(`"${d}" is not a domain.`);
  for (const e of [...emails, ...admins]) if (!EMAIL_RE.test(e)) problems.push(`"${e}" is not an email address.`);
  if (!admins.length) problems.push('Keep at least one admin account.');
  return { problems, access: { allowedDomains: domains, allowedEmails: emails, adminEmails: admins } };
}

// ---- Google sign-in (OpenID Connect, authorization code flow with PKCE) ---------------------

const b64url = buf => Buffer.from(buf).toString('base64url');
export const newOauthState = () => ({ state: b64url(randomBytes(24)), verifier: b64url(randomBytes(48)), nonce: b64url(randomBytes(16)) });
export const challengeOf = verifier => b64url(createHash('sha256').update(verifier).digest());

export function googleAuthUrl({ clientId, redirectUri, state, verifier, nonce }) {
  const q = new URLSearchParams({
    client_id: clientId, redirect_uri: redirectUri, response_type: 'code', scope: 'openid email profile',
    state, nonce, code_challenge: challengeOf(verifier), code_challenge_method: 'S256', prompt: 'select_account',
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${q}`;
}

// Exchanges the code for tokens. The ID token comes straight from Google over TLS with our
// client secret, so its claims are checked but its signature need not be (OpenID Connect 3.1.3.7).
export async function googleExchange({ code, verifier, nonce, clientId, clientSecret, redirectUri, fetchImpl = globalThis.fetch }) {
  const res = await fetchImpl('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ code, client_id: clientId, client_secret: clientSecret, redirect_uri: redirectUri, grant_type: 'authorization_code', code_verifier: verifier }).toString(),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.id_token) throw new Error(`Google refused the sign-in (${data.error || res.status}${data.error_description ? `: ${data.error_description}` : ''}).`);
  let claims;
  try { claims = JSON.parse(Buffer.from(String(data.id_token).split('.')[1], 'base64url').toString('utf8')); } catch { throw new Error('Google sent an unreadable ID token.'); }
  if (!['accounts.google.com', 'https://accounts.google.com'].includes(claims.iss)) throw new Error('The ID token is not from Google.');
  if (claims.aud !== clientId) throw new Error('The ID token is for another app.');
  if (!(Number(claims.exp) * 1000 > Date.now())) throw new Error('The ID token has expired.');
  if (claims.nonce !== nonce) throw new Error('The sign-in did not match this browser. Try again.');
  if (claims.email_verified !== true && claims.email_verified !== 'true') throw new Error('Google has not verified this email address.');
  return { email: normalizeEmail(claims.email), name: String(claims.name || claims.email || '').slice(0, 120) };
}
