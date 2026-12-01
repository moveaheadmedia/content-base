// The app's own data (people, writers, clients, time off, holidays, settings, jobs and the
// local copy of the ClickUp list) in one SQLite file. Content pieces themselves live in ClickUp.

import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin', 'am', 'viewer')),
  password_hash TEXT NOT NULL,
  clickup_user_id INTEGER,
  am_option TEXT NOT NULL DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1,
  must_change_password INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  last_login_at TEXT
);
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS writers (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  option_name TEXT NOT NULL DEFAULT '',
  clickup_user_id INTEGER,
  type TEXT NOT NULL DEFAULT 'External',
  languages TEXT NOT NULL DEFAULT '[]',
  rate REAL NOT NULL DEFAULT 0,
  capacity TEXT NOT NULL DEFAULT '{}',
  notes TEXT NOT NULL DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS clients (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  option_name TEXT NOT NULL DEFAULT '',
  guideline_url TEXT NOT NULL DEFAULT '',
  website TEXT NOT NULL DEFAULT '',
  language TEXT NOT NULL DEFAULT '',
  am_user_id INTEGER,
  usual_writer_id INTEGER,
  backup_writer_id INTEGER,
  notes TEXT NOT NULL DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS timeoff (
  id INTEGER PRIMARY KEY,
  writer_id INTEGER NOT NULL,
  start TEXT NOT NULL,
  end TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT 'Leave',
  note TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS holidays (
  id INTEGER PRIMARY KEY,
  date TEXT NOT NULL,
  name TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS jobs (
  id INTEGER PRIMARY KEY,
  type TEXT NOT NULL,
  user_id INTEGER,
  status TEXT NOT NULL DEFAULT 'queued',
  payload TEXT NOT NULL DEFAULT '{}',
  state TEXT NOT NULL DEFAULT '{}',
  task_id TEXT,
  error TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS history (
  id INTEGER PRIMARY KEY,
  at TEXT NOT NULL,
  user_id INTEGER,
  action TEXT NOT NULL,
  entity TEXT NOT NULL DEFAULT '',
  entity_id TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS oauth_states (
  state TEXT PRIMARY KEY,
  verifier TEXT NOT NULL,
  nonce TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS ck_tasks (
  id TEXT PRIMARY KEY,
  parent TEXT,
  data TEXT NOT NULL,
  date_updated INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS ck_tasks_parent ON ck_tasks(parent);
CREATE INDEX IF NOT EXISTS jobs_user ON jobs(user_id, created_at);
CREATE INDEX IF NOT EXISTS history_entity ON history(entity, entity_id);
`;

const nowISO = () => new Date().toISOString();

export function openDb(file) {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  db.exec(SCHEMA);
  return wrap(db);
}

const json = (s, fallback) => { try { return JSON.parse(s); } catch { return fallback; } };

function wrap(db) {
  const one = (sql, ...a) => db.prepare(sql).get(...a);
  const all = (sql, ...a) => db.prepare(sql).all(...a);
  const run = (sql, ...a) => db.prepare(sql).run(...a);

  const tx = fn => {
    db.exec('BEGIN');
    try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
  };

  // ---- rows to objects ----------------------------------------------------------------------
  const user = r => r && ({
    id: r.id, email: r.email, name: r.name, role: r.role, clickupUserId: r.clickup_user_id ?? null,
    amOption: r.am_option, active: Boolean(r.active), mustChangePassword: Boolean(r.must_change_password),
    createdAt: r.created_at, lastLoginAt: r.last_login_at,
  });
  const writer = r => r && ({
    id: r.id, name: r.name, optionName: r.option_name, clickupUserId: r.clickup_user_id ?? null, type: r.type,
    languages: json(r.languages, []), rate: r.rate, capacity: json(r.capacity, {}), notes: r.notes, active: Boolean(r.active),
  });
  const client = r => r && ({
    id: r.id, name: r.name, optionName: r.option_name, guidelineUrl: r.guideline_url, website: r.website,
    language: r.language, amUserId: r.am_user_id ?? null, usualWriterId: r.usual_writer_id ?? null,
    backupWriterId: r.backup_writer_id ?? null, notes: r.notes, active: Boolean(r.active),
  });
  const timeoff = r => r && ({ id: r.id, writerId: r.writer_id, from: r.start, to: r.end, reason: r.reason, note: r.note });
  const holiday = r => r && ({ id: r.id, date: r.date, name: r.name });
  const job = r => r && ({
    id: r.id, type: r.type, userId: r.user_id, status: r.status, payload: json(r.payload, {}), state: json(r.state, {}),
    taskId: r.task_id, error: r.error, createdAt: r.created_at, updatedAt: r.updated_at,
  });

  return {
    raw: db,
    tx,

    // ---- settings ---------------------------------------------------------------------------
    getSetting(key, fallback = null) {
      const r = one('SELECT value FROM settings WHERE key = ?', key);
      return r ? json(r.value, fallback) : fallback;
    },
    setSetting(key, value) {
      run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, JSON.stringify(value));
    },

    // ---- users and sessions -------------------------------------------------------------------
    countUsers: () => one('SELECT COUNT(*) AS n FROM users').n,
    userById: id => user(one('SELECT * FROM users WHERE id = ?', id)),
    userByEmail: email => {
      const r = one('SELECT * FROM users WHERE email = ?', String(email || '').trim());
      return r ? { ...user(r), passwordHash: r.password_hash } : null;
    },
    users: () => all('SELECT * FROM users ORDER BY active DESC, name').map(user),
    addUser(u) {
      const r = run(`INSERT INTO users (email, name, role, password_hash, clickup_user_id, am_option, active, must_change_password, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, u.email.trim(), u.name.trim(), u.role, u.passwordHash, u.clickupUserId ?? null,
      u.amOption || '', u.active === false ? 0 : 1, u.mustChangePassword ? 1 : 0, nowISO());
      return user(one('SELECT * FROM users WHERE id = ?', r.lastInsertRowid));
    },
    updateUser(id, u) {
      const cur = one('SELECT * FROM users WHERE id = ?', id);
      if (!cur) return null;
      run(`UPDATE users SET email = ?, name = ?, role = ?, clickup_user_id = ?, am_option = ?, active = ? WHERE id = ?`,
        (u.email ?? cur.email).trim(), (u.name ?? cur.name).trim(), u.role ?? cur.role,
        u.clickupUserId === undefined ? cur.clickup_user_id : u.clickupUserId,
        u.amOption ?? cur.am_option, u.active === undefined ? cur.active : (u.active ? 1 : 0), id);
      if (u.active === false) run('DELETE FROM sessions WHERE user_id = ?', id);
      return user(one('SELECT * FROM users WHERE id = ?', id));
    },
    setPassword(id, hash, { mustChange = false } = {}) {
      run('UPDATE users SET password_hash = ?, must_change_password = ? WHERE id = ?', hash, mustChange ? 1 : 0, id);
    },
    touchLogin: id => run('UPDATE users SET last_login_at = ? WHERE id = ?', nowISO(), id),
    setRole: (id, role) => run('UPDATE users SET role = ? WHERE id = ?', role, id),
    hasPassword: id => Boolean(one("SELECT 1 AS x FROM users WHERE id = ? AND password_hash != ''", id)),
    addOauthState: (state, verifier, nonce) => {
      run('DELETE FROM oauth_states WHERE created_at < ?', Date.now() - 15 * 60000);
      run('INSERT INTO oauth_states (state, verifier, nonce, created_at) VALUES (?, ?, ?, ?)', state, verifier, nonce, Date.now());
    },
    takeOauthState: state => {
      const r = one('SELECT * FROM oauth_states WHERE state = ? AND created_at > ?', String(state || ''), Date.now() - 10 * 60000);
      run('DELETE FROM oauth_states WHERE state = ?', String(state || ''));
      return r || null;
    },
    addSession: (id, userId, expiresAt) => run('INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)', id, userId, Date.now(), expiresAt),
    session: id => one('SELECT * FROM sessions WHERE id = ? AND expires_at > ?', id, Date.now()),
    extendSession: (id, expiresAt) => run('UPDATE sessions SET expires_at = ? WHERE id = ?', expiresAt, id),
    dropSession: id => run('DELETE FROM sessions WHERE id = ?', id),
    dropSessionsOf: (userId, exceptId = '') => run('DELETE FROM sessions WHERE user_id = ? AND id != ?', userId, exceptId),
    pruneSessions: () => run('DELETE FROM sessions WHERE expires_at <= ?', Date.now()),

    // ---- writers ------------------------------------------------------------------------------
    writers: () => all('SELECT * FROM writers ORDER BY active DESC, name').map(writer),
    writer: id => writer(one('SELECT * FROM writers WHERE id = ?', id)),
    saveWriter(w) {
      const vals = [w.name.trim(), (w.optionName || '').trim(), w.clickupUserId ?? null, w.type || 'External',
        JSON.stringify(w.languages || []), Number(w.rate) || 0, JSON.stringify(w.capacity || {}), w.notes || '', w.active === false ? 0 : 1];
      if (w.id) {
        run(`UPDATE writers SET name = ?, option_name = ?, clickup_user_id = ?, type = ?, languages = ?, rate = ?, capacity = ?, notes = ?, active = ? WHERE id = ?`, ...vals, w.id);
        return writer(one('SELECT * FROM writers WHERE id = ?', w.id));
      }
      const r = run(`INSERT INTO writers (name, option_name, clickup_user_id, type, languages, rate, capacity, notes, active) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, ...vals);
      return writer(one('SELECT * FROM writers WHERE id = ?', r.lastInsertRowid));
    },

    // ---- clients ------------------------------------------------------------------------------
    clients: () => all('SELECT * FROM clients ORDER BY active DESC, name COLLATE NOCASE').map(client),
    client: id => client(one('SELECT * FROM clients WHERE id = ?', id)),
    saveClient(c) {
      const vals = [c.name.trim(), (c.optionName || '').trim(), c.guidelineUrl || '', c.website || '', c.language || '',
        c.amUserId ?? null, c.usualWriterId ?? null, c.backupWriterId ?? null, c.notes || '', c.active === false ? 0 : 1];
      if (c.id) {
        run(`UPDATE clients SET name = ?, option_name = ?, guideline_url = ?, website = ?, language = ?, am_user_id = ?, usual_writer_id = ?, backup_writer_id = ?, notes = ?, active = ? WHERE id = ?`, ...vals, c.id);
        return client(one('SELECT * FROM clients WHERE id = ?', c.id));
      }
      const r = run(`INSERT INTO clients (name, option_name, guideline_url, website, language, am_user_id, usual_writer_id, backup_writer_id, notes, active) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, ...vals);
      return client(one('SELECT * FROM clients WHERE id = ?', r.lastInsertRowid));
    },

    // ---- time off and holidays ---------------------------------------------------------------
    timeoff: () => all('SELECT * FROM timeoff ORDER BY start DESC').map(timeoff),
    saveTimeoff(t) {
      if (t.id) {
        run('UPDATE timeoff SET writer_id = ?, start = ?, end = ?, reason = ?, note = ? WHERE id = ?', t.writerId, t.from, t.to, t.reason, t.note || '', t.id);
        return timeoff(one('SELECT * FROM timeoff WHERE id = ?', t.id));
      }
      const r = run('INSERT INTO timeoff (writer_id, start, end, reason, note) VALUES (?, ?, ?, ?, ?)', t.writerId, t.from, t.to, t.reason, t.note || '');
      return timeoff(one('SELECT * FROM timeoff WHERE id = ?', r.lastInsertRowid));
    },
    removeTimeoff: id => run('DELETE FROM timeoff WHERE id = ?', id).changes,
    holidays: () => all('SELECT * FROM holidays ORDER BY date').map(holiday),
    saveHoliday(h) {
      if (h.id) {
        run('UPDATE holidays SET date = ?, name = ? WHERE id = ?', h.date, h.name, h.id);
        return holiday(one('SELECT * FROM holidays WHERE id = ?', h.id));
      }
      const r = run('INSERT INTO holidays (date, name) VALUES (?, ?)', h.date, h.name);
      return holiday(one('SELECT * FROM holidays WHERE id = ?', r.lastInsertRowid));
    },
    removeHoliday: id => run('DELETE FROM holidays WHERE id = ?', id).changes,

    // ---- jobs (ClickUp work done in the background) ------------------------------------------
    addJob({ type, userId, payload }) {
      const r = run('INSERT INTO jobs (type, user_id, payload, created_at, updated_at) VALUES (?, ?, ?, ?, ?)', type, userId ?? null, JSON.stringify(payload || {}), nowISO(), nowISO());
      return job(one('SELECT * FROM jobs WHERE id = ?', r.lastInsertRowid));
    },
    job: id => job(one('SELECT * FROM jobs WHERE id = ?', id)),
    jobs: ({ userId, limit = 50 } = {}) => (userId
      ? all('SELECT * FROM jobs WHERE user_id = ? ORDER BY id DESC LIMIT ?', userId, limit)
      : all('SELECT * FROM jobs ORDER BY id DESC LIMIT ?', limit)).map(job),
    nextJob: () => job(one("SELECT * FROM jobs WHERE status IN ('queued', 'running') ORDER BY id LIMIT 1")),
    updateJob(id, { status, state, taskId, error }) {
      const cur = one('SELECT * FROM jobs WHERE id = ?', id);
      run('UPDATE jobs SET status = ?, state = ?, task_id = ?, error = ?, updated_at = ? WHERE id = ?',
        status ?? cur.status, state === undefined ? cur.state : JSON.stringify(state), taskId ?? cur.task_id, error ?? cur.error, nowISO(), id);
    },

    // ---- history ----------------------------------------------------------------------------
    log({ userId, action, entity = '', entityId = '', note = '' }) {
      run('INSERT INTO history (at, user_id, action, entity, entity_id, note) VALUES (?, ?, ?, ?, ?, ?)', nowISO(), userId ?? null, action, entity, String(entityId), note);
    },
    historyFor: (entity, entityId) => all(`SELECT h.*, u.name AS user_name FROM history h LEFT JOIN users u ON u.id = h.user_id
      WHERE h.entity = ? AND h.entity_id = ? ORDER BY h.id DESC LIMIT 100`, entity, String(entityId)),
    recentHistory: (limit = 100) => all('SELECT h.*, u.name AS user_name FROM history h LEFT JOIN users u ON u.id = h.user_id ORDER BY h.id DESC LIMIT ?', limit),

    // ---- local copy of the ClickUp list ------------------------------------------------------
    putTasks(tasks) {
      const stmt = db.prepare(`INSERT INTO ck_tasks (id, parent, data, date_updated) VALUES (?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET parent = excluded.parent, data = excluded.data, date_updated = excluded.date_updated`);
      tx(() => { for (const t of tasks) stmt.run(t.id, t.parent || null, JSON.stringify(t), Number(t.date_updated) || 0); });
    },
    replaceTasks(tasks) {
      tx(() => {
        run('DELETE FROM ck_tasks');
        const stmt = db.prepare('INSERT INTO ck_tasks (id, parent, data, date_updated) VALUES (?, ?, ?, ?)');
        for (const t of tasks) stmt.run(t.id, t.parent || null, JSON.stringify(t), Number(t.date_updated) || 0);
      });
    },
    removeTasks(ids) {
      const stmt = db.prepare('DELETE FROM ck_tasks WHERE id = ?');
      tx(() => { for (const id of ids) stmt.run(id); });
    },
    allTasks: () => all('SELECT data FROM ck_tasks').map(r => JSON.parse(r.data)),
    maxTaskUpdated: () => one('SELECT MAX(date_updated) AS m FROM ck_tasks').m || 0,
  };
}
