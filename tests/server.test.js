// End-to-end checks of the server against the pretend ClickUp list: sign-in, roles, an AM
// request becoming a ClickUp task with its 11 steps, and the admin scheduling it.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createApp } from '../server/app.js';
import { hashPassword } from '../server/auth.js';
import { openDb } from '../server/db.js';
import { createFakeClickUp } from '../server/fake-clickup.js';
import { createService } from '../server/service.js';
import { msForDate, todayInTz } from '../server/time.js';
import { addDays, nextWorkingDay } from '../assets/js/dates.js';

const LIST = '901421951888';
let server, base, db, fake, service, config;
const quiet = () => {};

// A pretend Google token endpoint: the "code" is the email to sign in as.
let googleNonce = '';
const fakeJwt = claims => ['x', Buffer.from(JSON.stringify(claims)).toString('base64url'), 'sig'].join('.');
const googleFetch = async (url, opts) => {
  const p = new URLSearchParams(opts.body);
  const email = p.get('code');
  return new Response(JSON.stringify({ id_token: fakeJwt({ iss: 'https://accounts.google.com', aud: p.get('client_id'), exp: Date.now() / 1000 + 300, nonce: googleNonce, email, email_verified: true, name: email.split('@')[0] }) }), { status: 200 });
};

before(async () => {
  db = openDb(':memory:');
  fake = createFakeClickUp({
    listId: LIST,
    members: [{ id: 501, name: 'Pim Suda', guest: true }, { id: 601, name: 'Jordan Lee' }, { id: 701, name: 'Content Lead' }, { id: 702, name: 'Links' }, { id: 703, name: 'QC Monday' }],
  });
  config = {
    timezone: 'Asia/Bangkok', webRoot: process.cwd(), secureCookies: false, trustProxy: false, clickupListId: LIST, clickupTemplateTaskId: '',
    bootstrapAdmin: { email: 'admin@example.com' }, googleClientId: '123-abc.apps.googleusercontent.com', googleClientSecret: 'test-secret',
  };
  service = createService({ db, config, clickup: fake, log: quiet });
  const handle = createApp({ config, db, service, log: quiet, googleFetch });
  server = createServer((req, res) => handle(req, res));
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  config.appUrl = base;
  db.addUser({ email: 'admin@example.com', name: 'Admin', role: 'admin', passwordHash: hashPassword('admin-password-1') });
});

after(() => server.close());

function agent() {
  let cookie = '';
  const call = async (method, path, body, headers = {}) => {
    const res = await fetch(base + path, {
      method,
      redirect: 'manual',
      headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined,
    });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    const data = await res.json().catch(() => ({}));
    return { status: res.status, data, location: res.headers.get('location') || '' };
  };
  // Google sign-in: start (to Google), then the callback as Google would send it.
  const google = async email => {
    const start = await call('GET', '/api/auth/google/start');
    assert.equal(start.status, 302);
    const u = new URL(start.location);
    assert.equal(u.hostname, 'accounts.google.com');
    assert.equal(u.searchParams.get('redirect_uri'), `${base}/api/auth/google/callback`);
    googleNonce = u.searchParams.get('nonce');
    return call('GET', `/api/auth/google/callback?state=${encodeURIComponent(u.searchParams.get('state'))}&code=${encodeURIComponent(email)}`);
  };
  return { call, google, login: (email, password) => call('POST', '/api/login', { email, password }) };
}

async function waitJob(a, id) {
  for (let i = 0; i < 200; i++) {
    const { data } = await a.call('GET', `/api/jobs/${id}`);
    if (data.job.status === 'done' || data.job.status === 'failed') return data.job;
    await new Promise(r => setTimeout(r, 20));
  }
  throw new Error('job did not finish');
}

const admin = agent();
const am = agent();
const viewer = agent();
let pieceId;

test('sign-in rejects a wrong password and accepts the right one', async () => {
  assert.equal((await admin.login('admin@example.com', 'nope-nope-nope')).status, 401);
  assert.equal((await admin.call('GET', '/api/state')).status, 401);
  assert.equal((await admin.login('admin@example.com', 'admin-password-1')).status, 200);
  assert.equal((await admin.call('GET', '/api/me')).data.role, 'admin');
});

test('only the page and assets/ are served, never server code or data', async () => {
  for (const path of ['/assets/..%2fserver/db.js', '/assets/%2e%2e/server/db.js', '/assets/..%5cserver%5cdb.js', '/assets/..%2f..%2fetc/passwd', '/assets/%2e%2e%2fpackage.json']) {
    const res = await fetch(base + path);
    const text = await res.text();
    assert.ok(res.status === 404 || text.startsWith('<!doctype html>'), `${path} -> ${res.status}`);
    assert.ok(!text.includes('DatabaseSync') && !text.includes('"scripts"'), path);
  }
  const css = await fetch(base + '/assets/css/styles.css');
  assert.equal(css.status, 200);
  const page = await fetch(base + '/server/db.js');
  assert.match(await page.text(), /^<!doctype html>/);
});

test('requests from another site are refused', async () => {
  const r = await admin.call('POST', '/api/settings', { appName: 'X' }, { Origin: 'https://evil.example' });
  assert.equal(r.status, 403);
});

test('access control: domains, emails and admins decide who signs in and as what', async () => {
  const bad = await admin.call('POST', '/api/access', { allowedDomains: ['example.com'], allowedEmails: [], adminEmails: ['someone@example.com'] });
  assert.equal(bad.status, 422); // cannot remove yourself from the admins
  const ok = await admin.call('POST', '/api/access', { allowedDomains: ['example.com', '@Example.org'], allowedEmails: ['guest@other.net'], adminEmails: ['admin@example.com'] });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  assert.deepEqual(ok.data.access.allowedDomains, ['example.com', 'example.org']);

  const outsider = agent();
  const refused = await outsider.google('someone@elsewhere.com');
  assert.equal(refused.status, 302);
  assert.match(decodeURIComponent(refused.location), /not allowed/);
  assert.equal((await outsider.call('GET', '/api/me')).status, 401);

  const guest = agent();
  const welcomed = await guest.google('guest@other.net');
  assert.equal(welcomed.location, '/');
  const me = (await guest.call('GET', '/api/me')).data;
  assert.equal(me.role, 'am');
  assert.equal(me.hasPassword, false);

  // A stale or replayed state is refused.
  const again = await guest.call('GET', '/api/auth/google/callback?state=nope&code=guest@other.net');
  assert.match(decodeURIComponent(again.location), /expired/);
});

test('admin sets up settings, a writer, a client and an AM', async () => {
  const s = await admin.call('POST', '/api/settings', { assign: { content: [701], links: [702], owner: [701], qc: { English: { mon: [703] } } } });
  assert.equal(s.status, 200);
  const w = await admin.call('POST', '/api/writers', { name: 'Pim Suda', clickupUserId: 501, rate: 0.03, capacity: { mon: 1000, tue: 1000, wed: 1000, thu: 1000, fri: 1000 }, languages: ['English'] });
  assert.equal(w.status, 200, JSON.stringify(w.data));
  const u = await admin.call('POST', '/api/users', { name: 'Jordan Lee', email: 'jordan@example.com', role: 'am', clickupUserId: 601 });
  assert.equal(u.status, 200);
  assert.equal(u.data.password, undefined);
  assert.equal(u.data.allowed, true);
  const c = await admin.call('POST', '/api/clients', { name: 'Lotus Spa Bangkok', guidelineUrl: 'https://docs.example.com/lotus', language: 'English', usualWriterId: w.data.writer.id, amUserId: u.data.user.id });
  assert.equal(c.status, 200, JSON.stringify(c.data));
  const bad = await admin.call('POST', '/api/clients', { name: 'X', guidelineUrl: 'javascript:alert(1)' });
  assert.equal(bad.status, 422);

  // People added ahead sign in with Google and keep their ClickUp link; no password involved.
  assert.equal((await am.login('jordan@example.com', '')).status, 401);
  assert.equal((await am.google('jordan@example.com')).location, '/');
  const me = (await am.call('GET', '/api/me')).data;
  assert.equal(me.name, 'Jordan Lee');
  assert.equal(me.role, 'am');
  assert.equal((await am.call('GET', '/api/state')).status, 200);

  const v = await admin.call('POST', '/api/users', { name: 'Nic', email: 'nic@example.com', role: 'viewer' });
  assert.equal(v.status, 200);
  await viewer.google('nic@example.com');
  assert.equal((await viewer.call('GET', '/api/me')).data.role, 'viewer');
  // Asking for admin in People does not make someone an admin; Access control does.
  const promote = await admin.call('POST', '/api/users', { id: v.data.user.id, name: 'Nic', email: 'nic@example.com', role: 'admin' });
  assert.equal(promote.data.user.role, 'am');
  await admin.call('POST', '/api/users', { id: v.data.user.id, name: 'Nic', email: 'nic@example.com', role: 'viewer' });
});

test('an AM request becomes a ClickUp task with 11 chained steps', async () => {
  const st = (await am.call('GET', '/api/state')).data;
  assert.deepEqual(st.options.language, ['English', 'Thai']);
  const client = st.clients.find(c => c.name === 'Lotus Spa Bangkok');
  const today = todayInTz('Asia/Bangkok');

  const invalid = await am.call('POST', '/api/requests', { clientId: client.id, title: 'x', words: 10 });
  assert.equal(invalid.status, 422);
  assert.ok(invalid.data.problems.length >= 2);

  const r = await am.call('POST', '/api/requests', {
    clientId: client.id, title: 'Thai Massage vs Oil Massage', words: 1200, type: 'Blog', language: 'English',
    briefLink: 'https://docs.example.com/brief', amPreferred: addDays(today, 14), priority: 'High', notes: 'Use the spa’s own photos.',
  });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const job = await waitJob(am, r.data.job.id);
  assert.equal(job.status, 'done', job.error);
  pieceId = job.taskId;

  const all = [...fake.tasks.values()];
  const main = fake.tasks.get(pieceId);
  const subs = all.filter(t => t.parent === pieceId).sort((a, b) => a.name.localeCompare(b.name));
  assert.equal(main.name, 'Thai Massage vs Oil Massage — Lotus Spa Bangkok');
  assert.equal(main.priority.id, '2');
  assert.equal(main.cf['f-words'], 1200);
  assert.equal(main.cf['f-client'], 2); // Lotus Spa Bangkok
  assert.equal(main.cf['f-ref'], 'C-0001');
  assert.equal(main.cf['f-booked'], msForDate(today));
  assert.match(main.markdown_description, /docs\.example\.com\/lotus/);
  assert.equal(subs.length, 11);
  assert.equal(subs[0].status.type, 'closed'); // booking step done by the form
  assert.deepEqual(subs[1].assignees.map(a => a.id), [701]); // review step to the content team
  assert.equal(subs.slice(2).every(s => !s.assignees.length), true);
  assert.equal(fake.calls.filter(c => c[0] === 'addDependency').length, 10);
  assert.equal(subs[5].dependencies[0].depends_on, subs[4].id);
  assert.equal(subs[2].cf['f-team'], 3); // Writer
});

test('the new piece shows as "to schedule" and AMs only see their own, without cost', async () => {
  await admin.call('POST', '/api/sync', {});
  const st = (await admin.call('GET', '/api/state')).data;
  const p = st.pieces.find(x => x.id === pieceId);
  assert.equal(p.stage.key, 'new');
  assert.equal(p.client, 'Lotus Spa Bangkok');
  assert.equal(p.steps.length, 11);
  const mine = (await am.call('GET', '/api/state')).data;
  assert.equal(mine.pieces.length, 1);
  assert.equal(mine.pieces[0].cost, undefined);
  assert.equal(mine.writers, undefined);
});

test('a viewer cannot schedule; the admin schedules and ClickUp is updated', async () => {
  const st = (await admin.call('GET', '/api/state')).data;
  const writer = st.writers[0];
  const today = st.today;
  let due = addDays(today, 7);
  while ([0, 6].includes(new Date(due + 'T00:00:00Z').getUTCDay())) due = addDays(due, 1);
  const start = nextWorkingDay(today);

  assert.equal((await viewer.call('POST', '/api/schedule', { taskId: pieceId, writerId: writer.id, due })).status, 403);

  const r = await admin.call('POST', '/api/schedule', { taskId: pieceId, writerId: writer.id, start, due });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const job = await waitJob(admin, r.data.job.id);
  assert.equal(job.status, 'done', job.error);

  const main = fake.tasks.get(pieceId);
  const subs = [...fake.tasks.values()].filter(t => t.parent === pieceId).sort((a, b) => a.name.localeCompare(b.name));
  assert.equal(main.cf['f-writer'], 2); // Pim Suda
  assert.equal(main.cf['f-cost'], 36);
  assert.equal(main.status.status, 'in progress');
  assert.equal(subs[1].status.type, 'closed'); // review step closed
  assert.deepEqual(subs[2].assignees.map(a => a.id), [501]);
  assert.equal(subs[2].due_date, String(msForDate(due)));
  assert.match(subs[2].markdown_description, /docs\.example\.com\/brief/);
  assert.deepEqual(subs[3].assignees.map(a => a.id), [702]); // links
  assert.deepEqual(subs[5].assignees.map(a => a.id), [601]); // AM QC step to the AM
  assert.ok(Number(subs[3].start_date) > Number(subs[2].due_date));

  const after = (await admin.call('GET', '/api/state')).data.pieces.find(x => x.id === pieceId);
  assert.equal(after.scheduled, true);
  assert.equal(after.writer, 'Pim Suda');
  assert.equal(after.stage.short, 'With writer');
});

test('time off and holidays are validated', async () => {
  const st = (await admin.call('GET', '/api/state')).data;
  assert.equal((await admin.call('POST', '/api/timeoff', { writerId: st.writers[0].id, from: '2026-12-10', to: '2026-12-01' })).status, 422);
  assert.equal((await admin.call('POST', '/api/timeoff', { writerId: st.writers[0].id, from: '2026-12-10', to: '2026-12-11', reason: 'Sick' })).status, 200);
  assert.equal((await admin.call('POST', '/api/holidays', { date: '2026-12-31', name: 'New Year’s Eve' })).status, 200);
  assert.equal((await am.call('POST', '/api/holidays', { date: '2026-12-25', name: 'X' })).status, 403);
});

test('a malformed request line does not stop the server', async () => {
  const net = await import('node:net');
  const answer = await new Promise(resolve => {
    const sock = net.connect(server.address().port, '127.0.0.1', () => sock.write('GET // HTTP/1.1\r\nHost: x\r\n\r\n'));
    let data = '';
    sock.on('data', d => { data += d; sock.end(); });
    sock.on('close', () => resolve(data));
    sock.on('error', () => resolve(data));
  });
  assert.match(answer, /^HTTP\/1\.1 (400|404)/);
  assert.equal((await fetch(base + '/api/health')).status, 200);
});

test('a request whose ClickUp answer got lost is finished on retry without duplicates', async () => {
  const st = (await admin.call('GET', '/api/state')).data;
  const client = st.clients[0];
  fake.loseCreateAnswer = 5; // main task + 3 subtasks fine, the 4th subtask is created but "fails"
  const r = await admin.call('POST', '/api/requests', { clientId: client.id, title: 'Retry check', words: 500, type: 'Blog', language: 'English' });
  const failed = await waitJob(admin, r.data.job.id);
  assert.equal(failed.status, 'failed');
  const again = await admin.call('POST', `/api/jobs/${failed.id}/retry`, {});
  assert.equal(again.status, 200);
  const done = await waitJob(admin, failed.id);
  assert.equal(done.status, 'done', done.error);
  const mains = [...fake.tasks.values()].filter(t => !t.parent && t.name.startsWith('Retry check'));
  assert.equal(mains.length, 1);
  const subs = [...fake.tasks.values()].filter(t => t.parent === mains[0].id);
  assert.equal(subs.length, 11);
  assert.equal(new Set(subs.map(s => s.name)).size, 11);
});

test('changing the writer moves the revision step to the new writer and updates the rate', async () => {
  const st = (await admin.call('GET', '/api/state')).data;
  const w2 = await admin.call('POST', '/api/writers', { name: 'Ava Reed', clickupUserId: 502, rate: 0, capacity: { mon: 1000, tue: 1000, wed: 1000, thu: 1000, fri: 1000 } });
  const piece = st.pieces.find(p => p.id === pieceId);
  const r = await admin.call('POST', '/api/schedule', { taskId: pieceId, writerId: w2.data.writer.id, start: piece.writing.start, due: piece.writing.due });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const job = await waitJob(admin, r.data.job.id);
  assert.equal(job.status, 'done', job.error);
  const subs = [...fake.tasks.values()].filter(t => t.parent === pieceId).sort((a, b) => a.name.localeCompare(b.name));
  assert.deepEqual(subs[2].assignees.map(a => a.id), [502]); // writing step
  assert.deepEqual(subs[9].assignees.map(a => a.id), [502]); // revision step follows the writer
  const main = fake.tasks.get(pieceId);
  assert.equal(main.cf['f-writer'], 0); // Ava Reed
  assert.equal(main.cf['f-rate'], 0);
  assert.equal(main.cf['f-cost'], 0);
});

test('taking someone off the access list signs them out at once', async () => {
  const before = await admin.call('GET', '/api/access');
  const keep = before.data.access;
  await admin.call('POST', '/api/access', { ...keep, allowedDomains: [], allowedEmails: ['jordan@example.com'] });
  assert.equal((await viewer.call('GET', '/api/state')).status, 401); // nic@example.com no longer allowed
  assert.equal((await am.call('GET', '/api/me')).status, 200); // jordan is allowed by email
  // Adding an AM to the admin accounts makes them an admin on their next request.
  await admin.call('POST', '/api/access', { ...keep, adminEmails: ['admin@example.com', 'jordan@example.com'] });
  assert.equal((await am.call('GET', '/api/me')).data.role, 'admin');
  await admin.call('POST', '/api/access', keep);
  assert.equal((await am.call('GET', '/api/me')).data.role, 'am');
});
