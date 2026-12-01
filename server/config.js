// Settings that come from the server's environment. Everything the Content Team Admin
// changes (list, template, who gets which step) lives in the database instead.

import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));

export function loadConfig(env = globalThis.process.env) {
  const appUrl = env.APP_URL || '';
  return {
    port: Number(env.PORT) || 3000,
    host: env.HOST || '0.0.0.0',
    appUrl,
    dataDir: resolve(env.DATA_DIR || join(here, '..', 'data')),
    webRoot: resolve(join(here, '..')),
    timezone: env.TEAM_TIMEZONE || 'Asia/Bangkok',
    clickupToken: env.CLICKUP_TOKEN || '',
    clickupListId: env.CLICKUP_LIST_ID || '',
    clickupTemplateTaskId: env.CLICKUP_TEMPLATE_TASK_ID || '',
    clickupTeamId: env.CLICKUP_TEAM_ID || '',
    fakeClickUp: env.CLICKUP_FAKE === '1',
    // Optional: Google sign-in from the environment (otherwise set in Settings → Access control).
    googleClientId: env.GOOGLE_CLIENT_ID || '',
    googleClientSecret: env.GOOGLE_CLIENT_SECRET || '',
    // Secure cookies unless the app is plainly served over http (local development).
    secureCookies: env.COOKIE_SECURE ? env.COOKIE_SECURE !== 'false' : !appUrl.startsWith('http://'),
    trustProxy: env.TRUST_PROXY !== 'false',
    bootstrapAdmin: { email: env.ADMIN_EMAIL || '', password: env.ADMIN_PASSWORD || '', name: env.ADMIN_NAME || 'Admin' },
  };
}
