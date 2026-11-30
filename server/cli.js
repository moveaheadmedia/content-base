// Account admin from the command line (inside the container):
//   node server/cli.js add-user --email a@b.com --name "Ann" --role admin|am|viewer
//   node server/cli.js reset-password --email a@b.com
//   node server/cli.js list-users
// A new or reset password is printed once; the person must change it at first sign-in.

import { join } from 'node:path';
import { generatePassword, hashPassword } from './auth.js';
import { loadConfig } from './config.js';
import { openDb } from './db.js';

const [cmd, ...rest] = globalThis.process.argv.slice(2);
const opt = k => { const i = rest.indexOf('--' + k); return i >= 0 ? rest[i + 1] : ''; };
const db = openDb(join(loadConfig().dataDir, 'content-base.db'));
const quit = code => globalThis.process.exit(code);

if (cmd === 'add-user') {
  const email = opt('email').trim().toLowerCase();
  const role = opt('role') || 'am';
  if (!email || !opt('name') || !['admin', 'am', 'viewer'].includes(role)) {
    console.error('Usage: add-user --email a@b.com --name "Name" --role admin|am|viewer');
    quit(2);
  }
  if (db.userByEmail(email)) { console.error('That email already has an account.'); quit(1); }
  const password = generatePassword();
  db.addUser({ email, name: opt('name'), role, passwordHash: hashPassword(password), mustChangePassword: true });
  console.log(`Added ${email} (${role}). One-time password: ${password}`);
} else if (cmd === 'reset-password') {
  const u = db.userByEmail(opt('email'));
  if (!u) { console.error('No account with that email.'); quit(1); }
  const password = generatePassword();
  db.setPassword(u.id, hashPassword(password), { mustChange: true });
  db.dropSessionsOf(u.id);
  console.log(`New one-time password for ${u.email}: ${password}`);
} else if (cmd === 'list-users') {
  for (const u of db.users()) console.log(`${u.id}\t${u.role}\t${u.active ? 'active' : 'no access'}\t${u.email}\t${u.name}`);
} else {
  console.error('Commands: add-user, reset-password, list-users');
  quit(2);
}
