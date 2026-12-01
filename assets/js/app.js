// Content Base: page frame, sign-in, moving between screens, and who can do what.
//
// Content Team Admins work here (schedule, writers, availability, reports, settings).
// AMs use the request form and see their own requests. Everyone does the work itself in ClickUp.

import { get, post } from './api.js';
import { LOGO, ROLE_LABELS } from './config.js';
import { createStore } from './store.js';
import { closeDrawer, esc, ICONS, initials, on, toast } from './ui.js';
import { renderSignIn, renderChangePassword } from './views/signin.js';
import { renderDashboard } from './views/dashboard.js';
import { renderContent } from './views/content.js';
import { renderRequest } from './views/request.js';
import { renderMyRequests } from './views/myrequests.js';
import { renderWriters } from './views/writers.js';
import { renderClients } from './views/clients.js';
import { renderTimeOff } from './views/timeoff.js';
import { renderReports } from './views/reports.js';
import { renderSettings } from './views/settings.js';

const PERMISSIONS = {
  admin: ['request', 'schedule', 'see-cost', 'manage', 'settings'],
  am: ['request'],
  viewer: ['see-cost'],
};

const ROUTES = [
  { name: 'dashboard', label: 'Dashboard', icon: 'dashboard', view: renderDashboard, roles: ['admin', 'viewer'] },
  { name: 'content', label: 'Pieces', icon: 'content', view: renderContent, roles: ['admin', 'viewer'] },
  { name: 'request', label: 'Request content', icon: 'request', view: renderRequest, roles: ['admin', 'am'] },
  { name: 'my-requests', label: 'My requests', icon: 'mywork', view: renderMyRequests, roles: ['am'] },
  { name: 'writers', label: 'Writers', icon: 'writers', view: renderWriters, roles: ['admin', 'viewer'] },
  { name: 'clients', label: 'Clients', icon: 'clients', view: renderClients, roles: ['admin', 'viewer'] },
  { name: 'timeoff', label: 'Time off & holidays', icon: 'timeoff', view: renderTimeOff, roles: ['admin', 'viewer'] },
  { name: 'reports', label: 'Reports', icon: 'reports', view: renderReports, roles: ['admin', 'viewer'] },
  { name: 'settings', label: 'Settings', icon: 'settings', view: renderSettings, roles: ['admin'] },
];

const app = document.getElementById('app');
const store = createStore();
let shellFor = null;
let lastRoute = '';
let loading = null;

function parseHash() {
  const raw = location.hash.replace(/^#\/?/, '');
  const [path, query = ''] = raw.split('?');
  const [name = '', param = ''] = path.split('/');
  return { name, param: decodeURIComponent(param), query: new URLSearchParams(query) };
}

const routesFor = role => ROUTES.filter(r => r.roles.includes(role));

function syncLine() {
  const c = store.clickup;
  if (!c.connected) return '<span class="warn-text">ClickUp is not connected</span>';
  if (c.error) return `<span class="warn-text" title="${esc(c.error)}">ClickUp sync problem</span>`;
  if (!c.lastSync) return 'Not synced yet';
  const t = new Date(c.lastSync);
  return `ClickUp synced ${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`;
}

function drawShell(me) {
  const routes = routesFor(me.role);
  app.innerHTML = `
    <div class="app">
      <aside class="sidebar" id="sidebar">
        <a class="brand" href="#/${routes[0].name}">
          <img class="brand__logo" src="${LOGO}" alt="Move Ahead Media" width="150" height="35">
          <span class="brand__name">${esc(store.appName)}</span>
        </a>
        <nav class="nav" aria-label="Main">
          ${routes.map(r => `<a class="nav__link" href="#/${r.name}" data-route="${r.name}">${ICONS[r.icon]}<span>${esc(r.label)}</span></a>`).join('')}
        </nav>
        <div class="sidebar__foot">
          <div class="me">
            <span class="avatar" aria-hidden="true">${esc(initials(me.name))}</span>
            <span class="me__text"><strong>${esc(me.name)}</strong><span>${esc(ROLE_LABELS[me.role])}</span></span>
          </div>
          <div class="sidebar__btns">
            ${me.hasPassword ? '<button class="btn btn--small" type="button" data-shell="password">Password</button>' : ''}
            <button class="btn btn--small" type="button" data-shell="signout">Sign out</button>
          </div>
        </div>
      </aside>
      <div class="nav-scrim" data-shell="close-nav"></div>
      <div class="main-col">
        <div class="sync-bar" role="note">
          <span id="sync-line">${syncLine()}</span>
          <button class="linkish" type="button" data-shell="sync">${ICONS.refresh}<span>Refresh from ClickUp</span></button>
        </div>
        <header class="topbar">
          <button class="icon-btn menu-btn" type="button" data-shell="open-nav" aria-label="Open menu" aria-controls="sidebar">${ICONS.menu}</button>
          <div class="topbar__titles">
            <h1 id="page-title"></h1>
            <p id="page-subtitle"></p>
          </div>
          <div class="topbar__actions" id="page-actions"></div>
        </header>
        <main id="main" tabindex="-1"></main>
      </div>
    </div>`;
}

async function onShellClick(event, el) {
  const act = el.dataset.shell;
  const frame = app.querySelector('.app');
  if (act === 'signout') {
    await post('/api/logout').catch(() => {});
    shellFor = null;
    location.hash = '#/';
    boot();
  } else if (act === 'password') {
    renderChangePassword({ el: app, store, voluntary: true, done: () => { shellFor = null; render(); } });
  } else if (act === 'sync') {
    el.disabled = true;
    try {
      await post('/api/sync');
      await store.load();
      toast('Refreshed from ClickUp.');
      render();
    } catch (error) {
      toast(error.message);
    } finally {
      el.disabled = false;
    }
  } else if (act === 'reload') {
    location.reload();
  } else if (act === 'open-nav') {
    frame?.classList.add('nav-open');
  } else if (act === 'close-nav') {
    frame?.classList.remove('nav-open');
  }
}

function render() {
  if (!store.loaded) return;
  closeDrawer({ silent: true });
  const me = store.me;
  const { name, param, query } = parseHash();
  const routes = routesFor(me.role);
  const route = routes.find(r => r.name === name) || routes[0];
  if (route.name !== name) history.replaceState(null, '', `#/${route.name}`);

  const key = `${me.id}:${me.role}:${store.appName}`;
  if (shellFor !== key) {
    drawShell(me);
    shellFor = key;
  } else {
    const line = document.getElementById('sync-line');
    if (line) line.innerHTML = syncLine();
  }
  app.querySelector('.app').classList.remove('nav-open');
  app.querySelectorAll('.nav__link').forEach(a => {
    if (a.dataset.route === route.name) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });
  if (lastRoute !== route.name) window.scrollTo(0, 0);
  lastRoute = route.name;

  // A fresh element per screen, so listeners from the previous screen never pile up.
  const old = document.getElementById('main');
  const main = old.cloneNode(false);
  old.replaceWith(main);

  const role = me.role;
  route.view({
    el: main, store, today: store.today, me, role, param, query,
    can: action => PERMISSIONS[role].includes(action),
    go: hash => { if (location.hash === hash) render(); else location.hash = hash; },
    refresh: render,
    reload: async () => { await store.load(); render(); },
    setHeader: ({ title, subtitle = '', actions = '' }) => {
      document.getElementById('page-title').textContent = title;
      document.getElementById('page-subtitle').textContent = subtitle;
      document.getElementById('page-actions').innerHTML = actions;
      document.title = `${title} | ${store.appName}`;
    },
  });
}

async function boot() {
  if (loading) return loading;
  loading = (async () => {
    let me;
    try {
      me = await get('/api/me');
    } catch (error) {
      shellFor = null;
      if (error.status === 401) {
        document.title = 'Sign in | Content Base';
        await renderSignIn({ el: app, signedIn: () => { loading = null; boot(); } });
        return;
      }
      app.innerHTML = `<div class="fatal"><h1>Content Base couldn’t start</h1><p>${esc(error.message)}</p><button class="btn" type="button" data-shell="reload">Try again</button></div>`;
      return;
    }
    if (me.mustChangePassword) {
      shellFor = null;
      renderChangePassword({ el: app, me, done: () => { loading = null; boot(); } });
      return;
    }
    if (!app.querySelector('.app')) app.innerHTML = '<p class="booting">Loading from ClickUp…</p>';
    try {
      await store.load();
    } catch (error) {
      app.innerHTML = `<div class="fatal"><h1>Content Base couldn’t load</h1><p>${esc(error.message)}</p><button class="btn" type="button" data-shell="reload">Try again</button></div>`;
      return;
    }
    render();
  })();
  try { await loading; } finally { loading = null; }
}

on(app, 'click', '[data-shell]', onShellClick);
window.addEventListener('hashchange', render);
window.addEventListener('cb:signed-out', () => { shellFor = null; boot(); });
boot();
