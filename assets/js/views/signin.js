// Sign-in with email and password, and choosing a new password (required after an admin
// creates an account or resets a password).

import { post } from '../api.js';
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

export function renderSignIn({ el, signedIn }) {
  const root = document.createElement('div');
  root.className = 'signin';
  root.innerHTML = panel('Sign in', 'Request content, and schedule it with our writers. The work itself happens in ClickUp.', `
    <form class="signin__form" novalidate>
      <label class="field"><span class="field__label">Email</span><input type="email" name="email" autocomplete="username" required></label>
      <label class="field"><span class="field__label">Password</span><input type="password" name="password" autocomplete="current-password" required></label>
      <p class="form-error" role="alert" hidden></p>
      <button class="btn btn--primary" type="submit">Sign in</button>
      <p class="signin__note">No account yet, or forgot your password? Ask the Content Team Admin.</p>
    </form>`);
  el.replaceChildren(root);
  const form = root.querySelector('form');
  const error = form.querySelector('.form-error');
  form.elements.email.focus();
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
