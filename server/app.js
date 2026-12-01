// The HTTP side of Content Base: the JSON API under /api and the page itself.

import { createReadStream, statSync } from 'node:fs';
import { extname, join, normalize, sep } from 'node:path';
import { gzipSync } from 'node:zlib';
import {
  clearCookie, createLoginLimiter, hashPassword, newSessionToken, passwordProblem,
  readCookie, SESSION_DAYS, sessionCookie, sessionId, verifyPassword,
} from './auth.js';
import { isISODate } from './time.js';
import { cleanAccess, DEFAULT_ALLOWED_DOMAINS, evaluateAccess, googleAuthUrl, googleExchange, newOauthState, normalizeEmail } from './access.js';

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.png': 'image/png', '.ico': 'image/x-icon', '.svg': 'image/svg+xml', '.json': 'application/json; charset=utf-8',
};

const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com", // inline style attributes (meters, bars); scripts stay locked
  "font-src https://fonts.gstatic.com",
  "img-src 'self' data: https://www.moveaheadmedia.co.th https://*.clickup-attachments.com",
  "connect-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'self'",
].join('; ');

class HttpError extends Error {
  constructor(status, message, extra = {}) { super(message); this.status = status; this.extra = extra; }
}

const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri'];
const ROLES = ['admin', 'am', 'viewer'];
const TIME_OFF_REASONS = ['Leave', 'Sick', 'Other'];

export function createApp({ config, db, service, log = console.log, googleFetch = globalThis.fetch }) {
  // Behind the apps-devs front door every visitor has the same address, so the per-address
  // limit is only a backstop; the per-email limit does the real work.
  const limiter = createLoginLimiter({ perIp: 200 });
  const root = config.webRoot;
  const secure = config.secureCookies;

  // ---- helpers -----------------------------------------------------------------------------------
  function send(req, res, status, data, headers = {}) {
    let body = Buffer.from(JSON.stringify(data));
    const h = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers };
    if (body.length > 1024 && /\bgzip\b/.test(req.headers['accept-encoding'] || '')) {
      body = gzipSync(body);
      h['Content-Encoding'] = 'gzip';
    }
    h['Content-Length'] = body.length;
    res.writeHead(status, h);
    res.end(body);
  }

  async function readJson(req) {
    const type = String(req.headers['content-type'] || '');
    if (!type.startsWith('application/json')) throw new HttpError(415, 'Send JSON.');
    let size = 0;
    const chunks = [];
    for await (const c of req) {
      size += c.length;
      if (size > 200_000) throw new HttpError(413, 'That is too much data.');
      chunks.push(c);
    }
    if (!size) return {};
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new HttpError(400, 'That was not valid JSON.'); }
  }

  // Behind Coolify's proxy the client address is the LAST X-Forwarded-For entry (the proxy appends it);
  // earlier entries come from the client and cannot be trusted.
  const clientIp = req => (config.trustProxy ? String(req.headers['x-forwarded-for'] || '').split(',').map(s => s.trim()).filter(Boolean).pop() : '') || req.socket.remoteAddress || '';
  const DUMMY_HASH = hashPassword('not-a-real-password');

  // ---- access control (Settings → Access control) ------------------------------------------------
  function accessRules() {
    const saved = db.getSetting('access', null);
    if (saved) return saved;
    return { allowedDomains: DEFAULT_ALLOWED_DOMAINS, allowedEmails: [], adminEmails: [config.bootstrapAdmin.email].map(normalizeEmail).filter(Boolean) };
  }
  // The role a person has right now: Admin accounts are admins; anyone else allowed is an AM,
  // or view-only when the People tab says so. Not allowed any more: no role (signed out).
  function effectiveRole(user) {
    const a = evaluateAccess(user.email, accessRules());
    if (!a.allowed) return null;
    if (a.isAdmin) return 'admin';
    return user.role === 'admin' ? 'am' : user.role;
  }
  function googleSettings() {
    if (config.googleClientId && config.googleClientSecret) return { clientId: config.googleClientId, clientSecret: config.googleClientSecret, fromEnv: true };
    const g = db.getSetting('google', null) || {};
    return { clientId: g.clientId || '', clientSecret: g.clientSecret || '', fromEnv: false };
  }
  const redirectUri = () => `${String(config.appUrl || '').replace(/\/$/, '')}/api/auth/google/callback`;
  const googleReady = () => { const g = googleSettings(); return Boolean(g.clientId && g.clientSecret && config.appUrl); };

  function startSession(res, user) {
    const token = newSessionToken();
    db.addSession(sessionId(token), user.id, Date.now() + SESSION_DAYS * 86400000);
    db.touchLogin(user.id);
    db.pruneSessions();
    res.setHeader('Set-Cookie', sessionCookie(token, { secure }));
  }

  function currentUser(req) {
    const token = readCookie(req.headers.cookie);
    if (!token) return null;
    const sid = sessionId(token);
    const s = db.session(sid);
    if (!s) return null;
    const user = db.userById(s.user_id);
    if (!user || !user.active) return null;
    const role = effectiveRole(user);
    if (!role) { db.dropSession(sid); return null; }
    if (role !== user.role) db.setRole(user.id, role);
    // Sliding expiry: extend once a day at most.
    if (s.expires_at - Date.now() < (SESSION_DAYS - 1) * 86400000) db.extendSession(sid, Date.now() + SESSION_DAYS * 86400000);
    return { ...user, role, sid };
  }

  const need = (user, ...roles) => {
    if (!user) throw new HttpError(401, 'Please sign in.');
    if (roles.length && !roles.includes(user.role)) throw new HttpError(403, 'Your account cannot do that.');
    if (user.mustChangePassword && roles.length) throw new HttpError(403, 'Choose a new password first.', { mustChangePassword: true });
  };

  const isPositiveId = v => Number.isInteger(Number(v)) && Number(v) > 0;
  const text = (v, max = 500) => String(v ?? '').trim().slice(0, max);
  const httpsOrEmpty = (v, label, problems) => {
    const s = text(v, 1000);
    if (s && !/^https?:\/\/\S+$/i.test(s)) problems.push(`${label} must be a web link starting with https://`);
    return s;
  };
  const fail = problems => { throw new HttpError(422, problems.join(' '), { problems }); };

  // ---- what each role sees -------------------------------------------------------------------------
  function piecesFor(user, all) {
    if (user.role !== 'am') return all;
    const mine = new Set(db.jobs({ userId: user.id, limit: 5000 }).filter(j => j.type === 'request' && j.taskId).map(j => j.taskId));
    const name = service.amName(user).toLowerCase();
    return all
      .filter(p => mine.has(p.id) || (name && String(p.am).toLowerCase() === name))
      .map(({ rate, cost, ...p }) => p);
  }

  function jobView(j) {
    return { id: j.id, type: j.type, status: j.status, taskId: j.taskId, error: j.error, createdAt: j.createdAt, updatedAt: j.updatedAt, payload: j.payload, url: j.state?.url || (j.taskId ? `https://app.clickup.com/t/${j.taskId}` : ''), ref: j.state?.ref || '', warnings: j.state?.warnings || [], progress: progressOf(j) };
  }
  const progressOf = j => {
    if (j.type === 'request') {
      const n = Object.keys(j.state?.subtasks || {}).length + Object.keys(j.state?.deps || {}).length + (j.state?.mainId ? 1 : 0);
      return { done: n, total: null };
    }
    return { done: Object.keys(j.state?.done || {}).length, total: null };
  };

  async function state(user) {
    const s = service.settings();
    const all = await service.fresh();
    const wf = await service.workflowSteps().catch(() => ({ steps: [] }));
    const sync = service.status;
    const base = {
      me: { id: user.id, name: user.name, email: user.email, role: user.role, amOption: user.amOption, mustChangePassword: user.mustChangePassword, hasPassword: db.hasPassword(user.id) },
      appName: s.appName,
      today: service.today(),
      timezone: config.timezone,
      clickup: {
        connected: service.clickup.connected, listId: s.listId, lastSync: sync.lastSync, error: sync.syncError,
        statuses: service.statusNames(),
      },
      options: { type: service.optionsFor('type'), language: service.optionsFor('language'), priority: ['Normal', 'High', 'Urgent'] },
      steps: (wf.steps || []).map(x => ({ num: x.num, team: x.team, title: x.title, role: x.role, kind: x.kind, optional: x.optional })),
      pieces: piecesFor(user, all),
      jobs: db.jobs({ userId: user.role === 'admin' ? undefined : user.id, limit: 30 }).map(jobView),
    };
    const clients = db.clients().filter(c => c.active || user.role !== 'am');
    if (user.role === 'am') {
      return {
        ...base,
        clients: clients.map(c => ({ id: c.id, name: c.name, guidelineUrl: c.guidelineUrl, language: c.language, amUserId: c.amUserId })),
      };
    }
    const users = db.users();
    return {
      ...base,
      clients,
      writers: db.writers(),
      timeoff: db.timeoff(),
      holidays: db.holidays(),
      users: users.map(u => ({ id: u.id, name: u.name, email: user.role === 'admin' ? u.email : undefined, role: u.role, clickupUserId: u.clickupUserId, amOption: u.amOption, active: u.active, lastLoginAt: user.role === 'admin' ? u.lastLoginAt : undefined })),
      settings: user.role === 'admin' ? s : undefined,
    };
  }

  // ---- validation of the app's own records ---------------------------------------------------------
  function writerFrom(body, existing) {
    const problems = [];
    const name = text(body.name, 120);
    if (!name) problems.push('Add the writer’s name.');
    const capacity = {};
    for (const d of WEEKDAYS) {
      const n = Number(body.capacity?.[d] ?? 0);
      if (!(n >= 0 && n <= 20000)) problems.push('Daily word limits must be between 0 and 20,000.');
      capacity[d] = Math.round(n) || 0;
    }
    const rate = Number(body.rate ?? 0);
    if (!(rate >= 0 && rate <= 10)) problems.push('The rate is USD per word, between 0 and 10.');
    const uid = body.clickupUserId ? Number(body.clickupUserId) : null;
    if (uid !== null && !isPositiveId(uid)) problems.push('Choose the writer’s ClickUp account from the list.');
    if (problems.length) fail(problems);
    return {
      id: existing?.id, name, optionName: text(body.optionName, 120), clickupUserId: uid,
      type: body.type === 'Internal' ? 'Internal' : 'External',
      languages: Array.isArray(body.languages) ? body.languages.map(x => text(x, 40)).filter(Boolean).slice(0, 12) : [],
      rate, capacity, notes: text(body.notes, 1000), active: body.active !== false,
    };
  }

  function clientFrom(body, existing) {
    const problems = [];
    const name = text(body.name, 160);
    if (!name) problems.push('Add the client’s name.');
    const guidelineUrl = httpsOrEmpty(body.guidelineUrl, 'The content guideline', problems);
    const website = httpsOrEmpty(body.website, 'The website', problems);
    const ref = (v, ok) => (v === '' || v === null || v === undefined ? null : ok(Number(v)) ? Number(v) : (problems.push('One of the people chosen no longer exists.'), null));
    const amUserId = ref(body.amUserId, id => Boolean(db.userById(id)));
    const usualWriterId = ref(body.usualWriterId, id => Boolean(db.writer(id)));
    const backupWriterId = ref(body.backupWriterId, id => Boolean(db.writer(id)));
    if (problems.length) fail(problems);
    return {
      id: existing?.id, name, optionName: text(body.optionName, 160), guidelineUrl, website, language: text(body.language, 40),
      amUserId, usualWriterId, backupWriterId, notes: text(body.notes, 2000), active: body.active !== false,
    };
  }

  function userFrom(body, existing) {
    const problems = [];
    const name = text(body.name, 120);
    const email = text(body.email, 200).toLowerCase();
    if (!name) problems.push('Add the person’s name.');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) problems.push('Add a valid email address.');
    const other = email && db.userByEmail(email);
    if (other && other.id !== existing?.id) problems.push('Someone already uses that email.');
    const role = ROLES.includes(body.role) ? body.role : (existing?.role || 'am');
    const uid = body.clickupUserId ? Number(body.clickupUserId) : null;
    if (uid !== null && !isPositiveId(uid)) problems.push('Choose the ClickUp account from the list.');
    if (problems.length) fail(problems);
    return { name, email, role, clickupUserId: uid, amOption: text(body.amOption, 120), active: body.active !== false };
  }

  // ---- routes ------------------------------------------------------------------------------------------
  const routes = [];
  const route = (method, pattern, handler) => {
    const keys = [];
    const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '$');
    routes.push({ method, re, keys, handler });
  };

  route('GET', '/api/health', async () => ({ ok: true }));

  route('POST', '/api/login', async ({ req, body, res }) => {
    const email = text(body.email, 200).toLowerCase();
    const ip = clientIp(req);
    if (limiter.blocked(email, ip)) throw new HttpError(429, 'Too many tries. Wait 15 minutes, or ask an admin to reset your password.');
    const u = db.userByEmail(email);
    // Always run scrypt, so the answer takes as long for an unknown email as for a known one.
    const ok = verifyPassword(body.password, u?.passwordHash || DUMMY_HASH);
    if (!u || !u.active || !ok) {
      limiter.fail(email, ip);
      throw new HttpError(401, 'That email and password don’t match.');
    }
    if (!effectiveRole(u)) throw new HttpError(403, 'This account is not on the access list any more. Ask a Content Team Admin.');
    limiter.clear(email);
    startSession(res, u);
    return { ok: true, mustChangePassword: u.mustChangePassword };
  });

  // Google sign-in: /api/auth/google/start sends the browser to Google, which comes back to /callback.
  route('GET', '/api/auth/options', async () => ({ google: googleReady() }));

  route('GET', '/api/auth/google/start', async () => {
    if (!googleReady()) return { __redirect: '/#/signin?error=' + encodeURIComponent('Google sign-in is not set up yet. Use the password sign-in.') };
    const g = googleSettings();
    const s = newOauthState();
    db.addOauthState(s.state, s.verifier, s.nonce);
    return { __redirect: googleAuthUrl({ clientId: g.clientId, redirectUri: redirectUri(), ...s }) };
  });

  route('GET', '/api/auth/google/callback', async ({ query, res }) => {
    const back = msg => ({ __redirect: '/#/signin?error=' + encodeURIComponent(msg) });
    if (query.get('error')) return back(query.get('error') === 'access_denied' ? 'Google sign-in was cancelled.' : `Google said: ${query.get('error')}`);
    const st = db.takeOauthState(query.get('state'));
    if (!st) return back('That sign-in link has expired. Try again.');
    const g = googleSettings();
    let who;
    try {
      who = await googleExchange({ code: String(query.get('code') || ''), verifier: st.verifier, nonce: st.nonce, clientId: g.clientId, clientSecret: g.clientSecret, redirectUri: redirectUri(), fetchImpl: googleFetch });
    } catch (error) {
      log(`Google sign-in failed: ${error.message}`);
      return back(error.message);
    }
    const access = evaluateAccess(who.email, accessRules());
    if (!access.allowed) {
      db.log({ action: 'refused sign-in', entity: 'user', note: who.email });
      return back(`${who.email} is not allowed to use Content Base. Ask a Content Team Admin to add you.`);
    }
    let u = db.userByEmail(who.email);
    if (!u) {
      u = db.addUser({ email: who.email, name: who.name || who.email, role: access.isAdmin ? 'admin' : 'am', passwordHash: '' });
      db.log({ userId: u.id, action: 'first sign-in', entity: 'user', entityId: u.id, note: `${u.name} (${u.role})` });
    }
    if (!u.active) return back('Your access to Content Base has been turned off. Ask a Content Team Admin.');
    const role = effectiveRole(u);
    if (role !== u.role) db.setRole(u.id, role);
    startSession(res, u);
    return { __redirect: '/' };
  });

  route('POST', '/api/logout', async ({ user, res }) => {
    if (user) db.dropSession(user.sid);
    res.setHeader('Set-Cookie', clearCookie({ secure }));
    return { ok: true };
  });

  route('GET', '/api/me', async ({ user }) => {
    need(user);
    return { id: user.id, name: user.name, email: user.email, role: user.role, mustChangePassword: user.mustChangePassword, hasPassword: db.hasPassword(user.id) };
  });

  route('POST', '/api/me/password', async ({ user, body }) => {
    need(user);
    const full = db.userByEmail(user.email);
    if (!verifyPassword(body.current, full.passwordHash)) fail(['Your current password is not right.']);
    const why = passwordProblem(body.next);
    if (why) fail([why]);
    db.setPassword(user.id, hashPassword(body.next));
    db.dropSessionsOf(user.id, user.sid);
    db.log({ userId: user.id, action: 'changed password', entity: 'user', entityId: user.id });
    return { ok: true };
  });

  route('GET', '/api/state', async ({ user }) => {
    need(user, 'admin', 'am', 'viewer');
    return state(user);
  });

  route('POST', '/api/sync', async ({ user }) => {
    need(user, 'admin', 'viewer', 'am');
    await service.sync({ full: user.role === 'admin' });
    return { ok: true, ...service.status };
  });

  route('POST', '/api/requests', async ({ user, body }) => {
    need(user, 'admin', 'am');
    const r = await service.requestContent(body, user);
    if (r.problems) fail(r.problems);
    db.log({ userId: user.id, action: 'sent request', entity: 'job', entityId: r.job.id, note: text(body.title, 200) });
    return { job: jobView(r.job) };
  });

  route('POST', '/api/schedule', async ({ user, body }) => {
    need(user, 'admin');
    const r = await service.schedule(body, user);
    if (r.problems) fail(r.problems);
    return { job: jobView(r.job) };
  });

  route('GET', '/api/jobs/:id', async ({ user, params }) => {
    need(user, 'admin', 'am', 'viewer');
    const j = db.job(Number(params.id));
    if (!j || (user.role !== 'admin' && j.userId !== user.id)) throw new HttpError(404, 'Not found.');
    return { job: jobView(j) };
  });

  route('POST', '/api/jobs/:id/retry', async ({ user, params }) => {
    need(user, 'admin', 'am');
    const j = db.job(Number(params.id));
    if (!j || (user.role !== 'admin' && j.userId !== user.id)) throw new HttpError(404, 'Not found.');
    const again = service.retryJob(j.id);
    if (!again) throw new HttpError(409, 'Only a failed job can be tried again.');
    return { job: jobView(again) };
  });

  route('GET', '/api/pieces/:id/history', async ({ user, params }) => {
    need(user, 'admin', 'viewer');
    return { history: db.historyFor('piece', params.id).map(h => ({ at: h.at, by: h.user_name || '', action: h.action, note: h.note })) };
  });

  // Writers
  route('POST', '/api/writers', async ({ user, body }) => {
    need(user, 'admin');
    const existing = body.id ? db.writer(Number(body.id)) : null;
    if (body.id && !existing) throw new HttpError(404, 'That writer no longer exists.');
    const w = db.saveWriter(writerFrom(body, existing));
    db.log({ userId: user.id, action: existing ? 'updated' : 'added', entity: 'writer', entityId: w.id, note: w.name });
    return { writer: w };
  });

  // Clients
  route('POST', '/api/clients', async ({ user, body }) => {
    need(user, 'admin');
    const existing = body.id ? db.client(Number(body.id)) : null;
    if (body.id && !existing) throw new HttpError(404, 'That client no longer exists.');
    const c = db.saveClient(clientFrom(body, existing));
    db.log({ userId: user.id, action: existing ? 'updated' : 'added', entity: 'client', entityId: c.id, note: c.name });
    return { client: c };
  });

  // Time off and holidays
  route('POST', '/api/timeoff', async ({ user, body }) => {
    need(user, 'admin');
    const problems = [];
    if (!db.writer(Number(body.writerId))) problems.push('Choose the writer.');
    if (!isISODate(body.from) || !isISODate(body.to)) problems.push('Choose the first and last day.');
    else if (body.to < body.from) problems.push('The last day is before the first day.');
    if (problems.length) fail(problems);
    const t = db.saveTimeoff({ id: body.id ? Number(body.id) : undefined, writerId: Number(body.writerId), from: body.from, to: body.to, reason: TIME_OFF_REASONS.includes(body.reason) ? body.reason : 'Other', note: text(body.note, 300) });
    db.log({ userId: user.id, action: 'time off', entity: 'writer', entityId: t.writerId, note: `${t.reason} ${t.from} to ${t.to}` });
    return { timeoff: t };
  });
  route('DELETE', '/api/timeoff/:id', async ({ user, params }) => {
    need(user, 'admin');
    return { removed: db.removeTimeoff(Number(params.id)) };
  });
  route('POST', '/api/holidays', async ({ user, body }) => {
    need(user, 'admin');
    const problems = [];
    if (!isISODate(body.date)) problems.push('Choose the date.');
    if (!text(body.name, 120)) problems.push('Add the holiday’s name.');
    if (problems.length) fail(problems);
    return { holiday: db.saveHoliday({ id: body.id ? Number(body.id) : undefined, date: body.date, name: text(body.name, 120) }) };
  });
  route('DELETE', '/api/holidays/:id', async ({ user, params }) => {
    need(user, 'admin');
    return { removed: db.removeHoliday(Number(params.id)) };
  });

  // People (accounts for this app)
  route('POST', '/api/users', async ({ user, body }) => {
    need(user, 'admin');
    if (body.id) {
      const existing = db.userById(Number(body.id));
      if (!existing) throw new HttpError(404, 'That person no longer exists.');
      const next = userFrom(body, existing);
      if (existing.id === user.id && !next.active) fail(['You cannot turn off your own access.']);
      // Admin comes from Access control → Admin accounts; here only AM or view only.
      next.role = evaluateAccess(next.email, accessRules()).isAdmin ? 'admin' : (next.role === 'viewer' ? 'viewer' : 'am');
      const u = db.updateUser(existing.id, next);
      db.log({ userId: user.id, action: 'updated', entity: 'user', entityId: u.id, note: `${u.name} (${u.role}${u.active ? '' : ', no access'})` });
      return { user: u };
    }
    // Added ahead of their first Google sign-in, so their ClickUp account can be linked now.
    const next = userFrom(body);
    next.role = evaluateAccess(next.email, accessRules()).isAdmin ? 'admin' : (next.role === 'viewer' ? 'viewer' : 'am');
    const u = db.addUser({ ...next, passwordHash: '' });
    db.log({ userId: user.id, action: 'added', entity: 'user', entityId: u.id, note: `${u.name} (${u.role})` });
    const allowed = evaluateAccess(u.email, accessRules()).allowed;
    return { user: u, allowed };
  });

  // Access control and Google sign-in (Settings)
  route('GET', '/api/access', async ({ user }) => {
    need(user, 'admin');
    const g = googleSettings();
    return {
      access: accessRules(),
      google: { clientId: g.clientId, hasSecret: Boolean(g.clientSecret), fromEnv: g.fromEnv, redirectUri: redirectUri(), origin: String(config.appUrl || '').replace(/\/$/, ''), ready: googleReady() },
      me: user.email,
    };
  });
  route('POST', '/api/access', async ({ user, body }) => {
    need(user, 'admin');
    const { problems, access } = cleanAccess(body);
    if (!access.adminEmails.includes(normalizeEmail(user.email))) problems.push('You cannot remove your own admin account.');
    if (problems.length) fail(problems);
    db.setSetting('access', access);
    db.log({ userId: user.id, action: 'changed access control', entity: 'settings', note: `${access.allowedDomains.length} domains, ${access.allowedEmails.length} emails, ${access.adminEmails.length} admins` });
    return { access };
  });
  route('POST', '/api/google', async ({ user, body }) => {
    need(user, 'admin');
    if (googleSettings().fromEnv) fail(['Google sign-in is set on the server (environment variables) and cannot be changed here.']);
    const cur = db.getSetting('google', null) || {};
    const clientId = text(body.clientId, 200);
    if (clientId && !/^[0-9]+-[a-z0-9]+\.apps\.googleusercontent\.com$/.test(clientId)) fail(['The client ID looks like 123456789-abc….apps.googleusercontent.com.']);
    const clientSecret = body.clientSecret ? text(body.clientSecret, 200) : (body.clearSecret ? '' : cur.clientSecret || '');
    db.setSetting('google', { clientId, clientSecret });
    db.log({ userId: user.id, action: 'changed Google sign-in', entity: 'settings', note: clientId ? 'client set' : 'turned off' });
    return { ok: true, ready: googleReady() };
  });

  // Settings and the ClickUp list set-up
  route('GET', '/api/setup', async ({ user }) => {
    need(user, 'admin');
    const report = await service.setupReport();
    let members = [];
    let membersError = '';
    try { members = await service.memberList(); } catch (error) { membersError = error.message; }
    return { report, members, membersError, settings: service.settings() };
  });
  route('POST', '/api/settings', async ({ user, body }) => {
    need(user, 'admin');
    const patch = {};
    const ids = v => (Array.isArray(v) ? v.map(Number).filter(n => Number.isInteger(n) && n > 0).slice(0, 20) : []);
    if (body.appName !== undefined) patch.appName = text(body.appName, 60) || 'Content Base';
    if (body.listId !== undefined) {
      if (body.listId && !/^\d{6,20}$/.test(String(body.listId))) fail(['The list id is the number at the end of the list’s link (…/li/901421951888).']);
      patch.listId = String(body.listId || '');
    }
    if (body.templateTaskId !== undefined) {
      if (body.templateTaskId && !/^[a-z0-9]{6,15}$/i.test(String(body.templateTaskId))) fail(['The template task id is the code at the end of the task’s link (…/t/86bcf3f2f).']);
      patch.templateTaskId = String(body.templateTaskId || '');
    }
    if (body.startNextWorkingDay !== undefined) patch.startNextWorkingDay = Boolean(body.startNextWorkingDay);
    if (body.assign) {
      const qc = {};
      for (const [lang, days] of Object.entries(body.assign.qc || {})) {
        qc[text(lang, 40)] = Object.fromEntries(WEEKDAYS.map(d => [d, ids(days?.[d])]));
      }
      patch.assign = { owner: ids(body.assign.owner), content: ids(body.assign.content), links: ids(body.assign.links), cm: ids(body.assign.cm), qc };
    }
    const s = service.saveSettings(patch);
    db.log({ userId: user.id, action: 'changed settings', entity: 'settings', note: Object.keys(patch).join(', ') });
    return { settings: s };
  });
  route('POST', '/api/setup/template-refresh', async ({ user }) => {
    need(user, 'admin');
    const wf = await service.workflowSteps({ force: true });
    return { source: wf.source, warning: wf.warning || '', steps: wf.steps.length };
  });
  route('POST', '/api/setup/fields', async ({ user, body }) => {
    need(user, 'admin');
    const made = await service.createMissingFields(Array.isArray(body.keys) ? body.keys : []);
    db.log({ userId: user.id, action: 'created ClickUp fields', entity: 'settings', note: made.join(', ') });
    return { made };
  });
  route('POST', '/api/setup/import', async ({ user }) => {
    need(user, 'admin');
    const added = await service.importFromClickUp();
    db.log({ userId: user.id, action: 'imported from ClickUp', entity: 'settings', note: `${added.clients.length} clients, ${added.writers.length} writers` });
    return { added };
  });

  route('GET', '/api/members', async ({ user }) => {
    need(user, 'admin');
    try { return { members: await service.memberList() }; } catch (error) { return { members: [], error: error.message }; }
  });

  route('GET', '/api/activity', async ({ user }) => {
    need(user, 'admin');
    return { history: db.recentHistory(150).map(h => ({ at: h.at, by: h.user_name || '', action: h.action, entity: h.entity, entityId: h.entity_id, note: h.note })) };
  });

  // ---- static files -------------------------------------------------------------------------------------
  function serveStatic(req, res, pathname) {
    // Only index.html and files inside assets/ are ever served. Decode first, then refuse any
    // "..", backslash or NUL, then check the resolved path is still inside assets/.
    let rel;
    try { rel = decodeURIComponent(pathname); } catch { res.writeHead(400).end(); return; }
    if (rel === '/' || !rel.startsWith('/assets/')) rel = '/index.html';
    if (/\.\.|\\|\0/.test(rel)) { res.writeHead(404).end(); return; }
    const file = normalize(join(root, rel));
    const assets = normalize(join(root, 'assets')) + sep;
    if (!(file === normalize(join(root, 'index.html')) || file.startsWith(assets))) { res.writeHead(404).end(); return; }
    let st;
    try { st = statSync(file); } catch { res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not found'); return; }
    if (!st.isFile()) { res.writeHead(404).end(); return; }
    const etag = `"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`;
    const headers = { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream', ETag: etag, 'Cache-Control': 'no-cache' };
    if (req.headers['if-none-match'] === etag) { res.writeHead(304, headers).end(); return; }
    res.writeHead(200, { ...headers, 'Content-Length': st.size });
    if (req.method === 'HEAD') { res.end(); return; }
    createReadStream(file).pipe(res);
  }

  // ---- the handler ----------------------------------------------------------------------------------------
  return async function handle(req, res) {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Content-Security-Policy', CSP);
    if (secure) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
    let url;
    let path = '';
    try {
      try { url = new URL(req.url, 'http://local'); } catch { throw new HttpError(400, 'Bad request.'); }
      path = url.pathname;
      if (!path.startsWith('/api/')) {
        if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Not allowed.');
        serveStatic(req, res, path);
        return;
      }
      const r = routes.find(x => x.method === req.method && x.re.test(path));
      if (!r) throw new HttpError(404, 'Not found.');
      if (req.method !== 'GET') {
        // Same-origin only: browsers send Origin on POST/DELETE; another site's page cannot pass this.
        const origin = req.headers.origin;
        const host = req.headers['x-forwarded-host'] || req.headers.host;
        let originHost = '';
        try { originHost = origin ? new URL(origin).host : ''; } catch { originHost = 'invalid'; }
        if (origin && originHost !== host) throw new HttpError(403, 'Cross-site requests are not allowed.');
      }
      const m = r.re.exec(path);
      let params;
      try { params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])])); } catch { throw new HttpError(400, 'Bad request.'); }
      const body = req.method === 'POST' ? await readJson(req) : {};
      const user = currentUser(req);
      const out = await r.handler({ req, res, body, params, user, query: url.searchParams });
      if (out && out.__redirect) {
        res.writeHead(302, { Location: out.__redirect, 'Cache-Control': 'no-store' });
        res.end();
        return;
      }
      send(req, res, 200, out);
    } catch (error) {
      const status = error instanceof HttpError ? error.status : (error.status === 401 || error.status === 403 ? 502 : 500);
      if (!(error instanceof HttpError)) log(`${req.method} ${path} failed: ${error.stack || error.message}`);
      const message = error instanceof HttpError ? error.message : (error.message?.startsWith('ClickUp') || error.message?.startsWith('No ClickUp') ? error.message : 'Something went wrong on the server.');
      if (!res.headersSent) send(req, res, status, { error: message, ...(error.extra || {}) });
      else res.end();
    }
  };
}
