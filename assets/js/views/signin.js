// Sign-in with email and password, and choosing a new password (required after an admin
// creates an account or resets a password).

import { get, post } from '../api.js';
import { LOGO } from '../config.js';
import { esc, formData } from '../ui.js';

const panel = (title, lede, form) => `
  <div class="signin__panel">
    <div class="brand brand--large">
      <img class="brand__logo" src="${LOGO}" alt="Move Ahead Media" width="200" height="47">
      <span class="brand__name">Content Base</span>
    </div>
    <h1 class="signin__title">${esc(title)}</h1>
    <p class="signin__lede">${esc(lede)}</p>
    ${form}
  </div>`;

const GOOGLE_G = '<svg viewBox="0 0 48 48" width="18" height="18" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/><path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/><path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/><path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/></svg>';

export async function renderSignIn({ el, signedIn }) {
  const options = await get('/api/auth/options').catch(() => ({ google: false }));
  const hashQuery = new URLSearchParams((location.hash.split('?')[1]) || '');
  const problem = hashQuery.get('error') || '';
  const root = document.createElement('div');
  root.className = 'signin';
  root.innerHTML = panel('Sign in', 'Request content, and schedule it with our writers. The work itself happens in ClickUp.', `
    ${problem ? `<p class="form-error" role="alert">${esc(problem)}</p>` : ''}
    ${options.google ? `<a class="gbtn" href="/api/auth/google/start">${GOOGLE_G}<span>Sign in with Google</span></a>
      <p class="signin__note">Use your Move Ahead Media Google account.</p>` : ''}
    <details class="signin__password"${options.google ? '' : ' open'}>
    <summary>${options.google ? 'Sign in with a password instead' : 'Sign in with your password'}</summary>
    <form class="signin__form" novalidate>
      <label class="field"><span class="field__label">Email</span><input type="email" name="email" autocomplete="username" required></label>
      <label class="field"><span class="field__label">Password</span><input type="password" name="password" autocomplete="current-password" required></label>
      <p class="form-error" role="alert" hidden></p>
      <button class="btn btn--primary" type="submit">Sign in</button>
      <p class="signin__note">Only for accounts that have a password. Everyone else signs in with Google.</p>
    </form>
    </details>`);
  el.replaceChildren(root);
  if (problem) history.replaceState(null, '', '#/');
  const form = root.querySelector('form');
  const error = form.querySelector('.form-error');
  if (!options.google) form.elements.email.focus();
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const d = formData(form);
    if (!d.email || !form.elements.password.value) {
      error.textContent = 'Add your email and password.';
      error.hidden = false;
      return;
    }
    const btn = form.querySelector('button[type="submit"]');
    btn.disabled = true;
    try {
      await post('/api/login', { email: d.email, password: form.elements.password.value });
      signedIn();
    } catch (e) {
      error.textContent = e.message;
      error.hidden = false;
      form.elements.password.value = '';
      form.elements.password.focus();
    } finally {
      btn.disabled = false;
    }
  });
}

export function renderChangePassword({ el, voluntary = false, done }) {
  const root = document.createElement('div');
  root.className = voluntary ? 'signin signin--overlay' : 'signin';
  root.innerHTML = panel(voluntary ? 'Change your password' : 'Choose your own password',
    voluntary ? 'Other devices are signed out when you change it.' : 'You signed in with a one-time password. Choose your own to carry on.', `
    <form class="signin__form" novalidate>
      <label class="field"><span class="field__label">${voluntary ? 'Current password' : 'One-time password'}</span><input type="password" name="current" autocomplete="current-password" required></label>
      <label class="field"><span class="field__label">New password</span><input type="password" name="next" autocomplete="new-password" minlength="10" required><span class="field__hint">At least 10 characters. A few unrelated words work well.</span></label>
      <label class="field"><span class="field__label">New password again</span><input type="password" name="again" autocomplete="new-password" required></label>
      <p class="form-error" role="alert" hidden></p>
      <div class="form-actions">
        <button class="btn btn--primary" type="submit">Save password</button>
        ${voluntary ? '<button class="btn" type="button" data-act="cancel">Cancel</button>' : ''}
      </div>
    </form>`);
  if (voluntary) el.appendChild(root); else el.replaceChildren(root);
  const form = root.querySelector('form');
  const error = form.querySelector('.form-error');
  form.elements.current.focus();
  root.querySelector('[data-act="cancel"]')?.addEventListener('click', () => root.remove());
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const current = form.elements.current.value;
    const next = form.elements.next.value;
    const show = msg => { error.textContent = msg; error.hidden = false; };
    if (next.length < 10) return show('Use at least 10 characters.');
    if (next !== form.elements.again.value) return show('The two new passwords are not the same.');
    try {
      await post('/api/me/password', { current, next });
      if (voluntary) root.remove();
      done();
    } catch (e) {
      show(e.message);
    }
  });
}
