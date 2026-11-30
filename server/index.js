// Starts Content Base: `node server/index.js` (see README, "Running it").

import { createServer } from 'node:http';
import { join } from 'node:path';
import { createApp } from './app.js';
import { hashPassword, passwordProblem } from './auth.js';
import { loadConfig } from './config.js';
import { openDb } from './db.js';
import { createService } from './service.js';
import { createFakeClickUp } from './fake-clickup.js';

const log = (...a) => console.log(new Date().toISOString(), ...a);
const config = loadConfig();
const db = openDb(join(config.dataDir, 'content-base.db'));

// First start: the admin account from ADMIN_EMAIL / ADMIN_PASSWORD, when there is nobody yet.
if (db.countUsers() === 0) {
  const { email, password, name } = config.bootstrapAdmin;
  if (email && password && !passwordProblem(password)) {
    db.addUser({ email, name, role: 'admin', passwordHash: hashPassword(password), mustChangePassword: false });
    log(`Created the first admin account (${email}).`);
  } else {
    log('No accounts yet. Set ADMIN_EMAIL and ADMIN_PASSWORD (10+ characters) and restart, or run: node server/cli.js add-user --email ... --name ... --role admin');
  }
}

// CLICKUP_FAKE=1: an in-memory pretend ClickUp list, to try the app without touching ClickUp.
const clickup = config.fakeClickUp ? createFakeClickUp({
  members: [
    { id: 501, name: 'Pim Suda (guest)', guest: true }, { id: 502, name: 'Ava Reed (guest)', guest: true },
    { id: 601, name: 'Jordan Lee' }, { id: 701, name: 'Content Lead' }, { id: 702, name: 'Links Team' },
  ],
}) : undefined;
if (clickup) log('Using a pretend ClickUp list in memory (CLICKUP_FAKE=1). Nothing is sent to ClickUp.');
const service = createService({ db, config, log, clickup });
const handle = createApp({ config, db, service, log });
const server = createServer((req, res) => {
  handle(req, res).catch(error => {
    log(`Unhandled ${req.method} ${req.url}: ${error.stack || error.message}`);
    if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end('{"error":"Something went wrong on the server."}');
  });
});
globalThis.process.on('uncaughtException', error => log(`Uncaught: ${error.stack || error.message}`));
server.listen(config.port, config.host, () => {
  log(`Content Base on http://${config.host}:${config.port} (ClickUp ${service.clickup.connected ? 'connected' : 'NOT connected: set CLICKUP_TOKEN'}, list ${service.settings().listId || 'not set'})`);
  service.kick(); // carry on with jobs left over from before a restart
  if (service.clickup.connected && service.settings().listId) service.sync({ full: true }).catch(() => {});
});

// Keep the local copy of ClickUp fresh while nobody has the page open.
setInterval(() => { if (service.clickup.connected && service.settings().listId) service.sync().catch(() => {}); }, 5 * 60000).unref();

const stop = () => { log('Stopping.'); server.close(() => globalThis.process.exit(0)); setTimeout(() => globalThis.process.exit(0), 5000).unref(); };
globalThis.process.on('SIGTERM', stop);
globalThis.process.on('SIGINT', stop);
