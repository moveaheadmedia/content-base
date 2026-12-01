// Request content: the AM form. Sending it creates the piece in ClickUp (main task plus one
// subtask per workflow step); the content team then picks the writer and the dates.

import { post, waitForJob } from '../api.js';
import { PRIORITIES } from '../config.js';
import { esc, extLink, formData, options, safeUrl, toast } from '../ui.js';

export function renderRequest(ctx) {
  const { el, store, me, today } = ctx;
  const clients = store.clients.filter(c => c.active !== false).sort((a, b) => a.name.localeCompare(b.name));
  const ams = me.role === 'admin' ? store.ams() : [];
  const types = store.options.type || [];
  const languages = store.options.language || [];

  ctx.setHeader({ title: 'Request content', subtitle: 'Tell the content team what you need. They choose the writer and the dates.' });

  const field = (label, control, { wide = false, hint = '', required = false } = {}) => `
    <label class="field${wide ? ' field--wide' : ''}">
      <span class="field__label">${esc(label)}${required ? ' <span class="req" aria-hidden="true">*</span>' : ''}</span>
      ${control}
      ${hint ? `<span class="field__hint">${esc(hint)}</span>` : ''}
    </label>`;

  if (!clients.length) {
    el.innerHTML = `<section class="panel"><p class="empty">${me.role === 'admin'
      ? 'Add your clients first (Clients page, or Settings → Import from ClickUp).'
      : 'No clients have been added yet. Ask the Content Team Admin.'}</p></section>`;
    return;
  }

  el.innerHTML = `
    <div class="book">
      <form class="panel book__form form-grid" novalidate autocomplete="off">
        <h2 class="field--wide">What you need</h2>
        ${field('Client', `<input type="text" name="client" list="client-list" required placeholder="Start typing to search ${clients.length} clients"><datalist id="client-list">${clients.map(c => `<option value="${esc(c.name)}"></option>`).join('')}</datalist>`, { wide: true, required: true })}
        ${field('Working title or topic', '<input type="text" name="title" required maxlength="180" placeholder="For OPC, the page addresses">', { wide: true, required: true })}
        ${field('Content type', `<select name="type" required>${options(types, '', { blank: 'Choose one' })}</select>`, { required: true })}
        ${field('Language', `<select name="language" required>${options(languages, '', { blank: 'Choose one' })}</select>`, { required: true, hint: 'Filled in from the client.' })}
        ${field('Target words', '<input type="number" name="words" min="50" max="50000" step="50" required inputmode="numeric">', { required: true })}
        ${field('Priority', `<select name="priority">${options(PRIORITIES, 'Normal')}</select>`, { hint: 'Urgent is for client emergencies only.' })}
        ${field('Brief link', '<input type="url" name="briefLink" placeholder="https://docs.google.com/…">', { wide: true, hint: 'The approved brief from the CM. The writer gets this link in ClickUp.' })}

        <h2 class="field--wide">When</h2>
        ${field('Preferred date', `<input type="date" name="amPreferred" min="${today}">`, { hint: 'When you would like it back.' })}
        ${field('Latest date', `<input type="date" name="amLatest" min="${today}">`, { hint: 'The last date the client can accept.' })}

        <h2 class="field--wide">Anything else</h2>
        ${me.role === 'admin' ? field('Account Manager', `<select name="amUserId">${options(ams.map(u => ({ value: u.id, label: u.name })), '', { blank: `Me (${me.name})` })}</select>`, { hint: 'Booking for an AM? Choose them, so the AM steps go to them.' }) : ''}
        ${field('Notes for the content team', '<textarea name="notes" rows="4" maxlength="3000"></textarea>', { wide: true })}

        <p class="form-error field--wide" role="alert" hidden></p>
        <div class="form-actions field--wide">
          <button type="submit" class="btn btn--primary">Send request</button>
        </div>
      </form>

      <aside class="panel book__plan" aria-labelledby="next-title">
        <div class="client-card" aria-live="polite"></div>
        <h2 id="next-title">What happens next</h2>
        <ol class="steps-list">
          <li>The request becomes a task in ClickUp with one step per stage of the workflow.</li>
          <li>The content team checks the brief, chooses the writer and sets the dates.</li>
          <li>The writer, the Links team and the content team QC work through their steps in ClickUp.</li>
          <li>You are assigned the AM review and client steps. ClickUp tells you when it is your turn.</li>
        </ol>
        <p class="field__hint">Comments, files and questions go on the ClickUp task.</p>
      </aside>
    </div>`;

  const form = el.querySelector('form');
  const error = form.querySelector('.form-error');
  const card = el.querySelector('.client-card');
  const byName = name => clients.find(c => c.name.toLowerCase() === String(name || '').trim().toLowerCase());

  const showClient = () => {
    const c = byName(form.elements.client.value);
    if (!c) { card.innerHTML = ''; return; }
    if (c.language && languages.includes(c.language) && !form.elements.language.dataset.touched) form.elements.language.value = c.language;
    card.innerHTML = `
      <p class="drawer__label">Client</p>
      <h3>${esc(c.name)}</h3>
      <p>${c.guidelineUrl ? extLink(c.guidelineUrl, 'Content guidelines') : '<span class="muted">No content guidelines linked yet.</span>'}</p>`;
  };
  form.elements.client.addEventListener('input', showClient);
  form.elements.client.addEventListener('change', showClient);
  form.elements.language.addEventListener('change', e => { e.target.dataset.touched = '1'; });

  form.addEventListener('submit', async event => {
    event.preventDefault();
    const d = formData(form);
    const client = byName(d.client);
    const problems = [];
    if (!client) problems.push('Choose a client from the list.');
    if (!d.title || d.title.length < 3) problems.push('Add a working title or topic.');
    if (!d.type) problems.push('Choose the content type.');
    if (!d.language) problems.push('Choose the language.');
    if (!(d.words >= 50)) problems.push('Add the target words (at least 50).');
    if (d.briefLink && !/^https:\/\//i.test(d.briefLink)) problems.push('The brief link must start with https://');
    if (d.amPreferred && d.amLatest && d.amLatest < d.amPreferred) problems.push('The latest date is before the preferred date.');
    form.querySelectorAll('[aria-invalid]').forEach(x => x.removeAttribute('aria-invalid'));
    if (problems.length) {
      error.textContent = problems.join(' ');
      error.hidden = false;
      const bad = [['client', !client], ['title', !d.title], ['type', !d.type], ['language', !d.language], ['words', !(d.words >= 50)]].filter(([, b]) => b).map(([n]) => form.elements[n]);
      bad.forEach(x => x.setAttribute('aria-invalid', 'true'));
      (bad[0] || error).focus();
      return;
    }
    error.hidden = true;
    const btn = form.querySelector('button[type="submit"]');
    btn.disabled = true;
    btn.textContent = 'Sending…';
    try {
      const { job } = await post('/api/requests', {
        clientId: client.id, title: d.title, type: d.type, language: d.language, words: d.words, priority: d.priority,
        briefLink: d.briefLink, amPreferred: d.amPreferred, amLatest: d.amLatest, notes: d.notes, amUserId: d.amUserId || undefined,
      });
      showProgress(ctx, job, { title: d.title, client: client.name });
    } catch (e) {
      error.textContent = e.problems?.length ? e.problems.join(' ') : e.message;
      error.hidden = false;
      btn.disabled = false;
      btn.textContent = 'Send request';
    }
  });
}

function showProgress(ctx, job, { title, client }) {
  const { el } = ctx;
  el.innerHTML = `
    <section class="panel done-panel" aria-live="polite">
      <h2>Creating “${esc(title)}” for ${esc(client)} in ClickUp…</h2>
      <p class="muted" data-progress>Making the task and its workflow steps. This takes about half a minute; you can leave this page.</p>
      <div class="progress"><span style="width:5%"></span></div>
    </section>`;
  const bar = el.querySelector('.progress span');
  const line = el.querySelector('[data-progress]');
  waitForJob(job.id, j => {
    const pct = Math.min(95, 5 + (j.progress?.done || 0) * 4.5);
    bar.style.width = `${pct}%`;
    if (j.status === 'queued') line.textContent = 'Waiting for the request before it to finish…';
  }).then(j => {
    if (j.status === 'done') {
      bar.style.width = '100%';
      el.innerHTML = `
        <section class="panel done-panel">
          <p class="drawer__label">Request sent${j.ref ? `, ${esc(j.ref)}` : ''}</p>
          <h2>“${esc(title)}” for ${esc(client)} is in ClickUp</h2>
          <p>The content team has been notified. They will choose the writer and set the dates; you will be assigned your review steps.</p>
          <div class="form-actions">
            ${safeUrl(j.url) ? `<a class="btn btn--primary" href="${esc(j.url)}" target="_blank" rel="noopener noreferrer">Open in ClickUp</a>` : ''}
            <a class="btn" href="#/request" data-act="again">Request another</a>
            <a class="btn" href="#/${ctx.role === 'am' ? 'my-requests' : 'content'}">${ctx.role === 'am' ? 'My requests' : 'All pieces'}</a>
          </div>
        </section>`;
      el.querySelector('[data-act="again"]').addEventListener('click', e => { e.preventDefault(); ctx.reload(); });
      ctx.store.load().catch(() => {});
    } else if (j.status === 'failed') {
      el.innerHTML = `
        <section class="panel done-panel">
          <h2>ClickUp didn’t take the request</h2>
          <p class="warn">${esc(j.error)}</p>
          <p>Nothing is lost: the request is saved. Try again, and if it fails again, tell the Content Team Admin (request #${esc(j.id)}).</p>
          <div class="form-actions"><button class="btn btn--primary" type="button" data-act="retry">Try again</button></div>
        </section>`;
      el.querySelector('[data-act="retry"]').addEventListener('click', async () => {
        try {
          const { job: again } = await post(`/api/jobs/${j.id}/retry`);
          showProgress(ctx, again, { title, client });
        } catch (e) { toast(e.message); }
      });
    } else {
      line.textContent = 'This is taking longer than usual. It carries on in the background; check My requests in a few minutes.';
    }
  }).catch(e => { line.textContent = e.message; });
}

