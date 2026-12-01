// Clients: the name AMs pick on the request form, the content guidelines writers get, and
// the usual and backup writer the scheduler suggests.

import { post } from '../api.js';
import { esc, extLink, formData, on, openDrawer, options, toast, words } from '../ui.js';

export function renderClients(ctx) {
  const { el, store } = ctx;
  const canManage = ctx.can('manage');
  let q = '';

  ctx.setHeader({
    title: 'Clients',
    subtitle: 'Client names, content guidelines, and each client’s usual writer.',
    actions: canManage ? '<button type="button" class="btn btn--primary" id="add-client">Add client</button>' : '',
  });

  const draw = () => {
    const list = store.clients
      .filter(c => !q || c.name.toLowerCase().includes(q))
      .sort((a, b) => Number(b.active) - Number(a.active) || a.name.localeCompare(b.name));
    const name = (map, id) => (id ? map(id)?.name || '' : '');
    el.querySelector('#client-rows').innerHTML = list.length ? `
      <div class="table-scroll"><table class="table">
        <thead><tr><th>Client</th><th>Content guidelines</th><th>Language</th><th>Usual writer</th><th>Backup writer</th><th>AM</th><th class="num">Open pieces</th><th class="num">Words this year</th></tr></thead>
        <tbody>${list.map(c => {
          const mine = store.pieces.filter(p => store.clientOf(p)?.id === c.id);
          const year = store.today.slice(0, 4);
          return `
          <tr data-id="${esc(c.id)}" tabindex="0"${c.active ? '' : ' class="is-inactive"'}>
            <td><span class="t-title">${esc(c.name)}${c.active ? '' : ' <span class="muted">(inactive)</span>'}</span>${c.website ? `<span class="t-sub">${esc(c.website.replace(/^https?:\/\//, ''))}</span>` : ''}</td>
            <td>${c.guidelineUrl ? extLink(c.guidelineUrl, 'Open') : '<span class="muted">None yet</span>'}</td>
            <td>${esc(c.language)}</td>
            <td>${esc(name(store.writer, c.usualWriterId))}</td>
            <td>${esc(name(store.writer, c.backupWriterId))}</td>
            <td>${esc(name(store.user, c.amUserId))}</td>
            <td class="num"><a href="#/content?client=${encodeURIComponent(c.optionName || c.name)}">${mine.filter(p => !p.closed).length}</a></td>
            <td class="num">${words(mine.filter(p => (p.dateBooked || '').startsWith(year)).reduce((s, p) => s + (p.words || 0), 0))}</td>
          </tr>`;
        }).join('')}</tbody>
      </table></div>` : '<p class="empty">No clients match. Add them here, or import the Client options from ClickUp under Settings.</p>';
  };

  el.innerHTML = `
    <section class="panel filters"><div class="filters__row"><label class="search"><span class="sr-only">Search clients</span><input type="search" name="q" placeholder="Search clients" autocomplete="off"></label></div></section>
    <section class="panel table-panel" id="client-rows"></section>`;
  draw();
  el.querySelector('input[name="q"]').addEventListener('input', e => { q = e.target.value.trim().toLowerCase(); draw(); });
  on(el, 'click', 'tr[data-id]', (event, row) => { if (!event.target.closest('a')) openClient(ctx, Number(row.dataset.id)); });
  on(el, 'keydown', 'tr[data-id]', (event, row) => { if (event.key === 'Enter') openClient(ctx, Number(row.dataset.id)); });
  document.getElementById('add-client')?.addEventListener('click', () => openClient(ctx, null));
}

function openClient(ctx, id) {
  const { store } = ctx;
  const canManage = ctx.can('manage');
  const c = id ? store.client(id) : { name: '', optionName: '', guidelineUrl: '', website: '', language: '', amUserId: null, usualWriterId: null, backupWriterId: null, notes: '', active: true };
  const dis = canManage ? '' : 'disabled';
  const field = (label, control, { wide = false, hint = '' } = {}) => `
    <label class="field${wide ? ' field--wide' : ''}"><span class="field__label">${esc(label)}</span>${control}${hint ? `<span class="field__hint">${esc(hint)}</span>` : ''}</label>`;
  const writers = store.writers.filter(w => w.active || w.id === c.usualWriterId || w.id === c.backupWriterId).map(w => ({ value: String(w.id), label: w.name }));
  const ams = store.users.filter(u => (u.role === 'am' || u.role === 'admin') && (u.active || u.id === c.amUserId)).map(u => ({ value: String(u.id), label: u.name }));

  const body = `
    <form class="form-grid" novalidate>
      ${field('Client name', `<input type="text" name="name" value="${esc(c.name)}" required ${dis}>`, { wide: true })}
      ${field('Name in ClickUp’s Client field', `<input type="text" name="optionName" value="${esc(c.optionName)}" placeholder="${esc(c.name || 'Same as the name')}" ${dis}>`, { wide: true, hint: 'Leave empty when it is the same. It must match an option of the Client dropdown in ClickUp.' })}
      ${field('Content guidelines', `<input type="url" name="guidelineUrl" value="${esc(c.guidelineUrl)}" placeholder="https://docs.google.com/…" ${dis}>`, { wide: true, hint: 'Linked on every request and on the writer’s step in ClickUp.' })}
      ${field('Website', `<input type="url" name="website" value="${esc(c.website)}" placeholder="https://" ${dis}>`, { wide: true })}
      ${field('Usual language', `<select name="language" ${dis}>${options(store.options.language || [], c.language, { blank: 'Not set' })}</select>`)}
      ${field('AM', `<select name="amUserId" ${dis}>${options(ams, c.amUserId ? String(c.amUserId) : '', { blank: 'Not set' })}</select>`)}
      ${field('Usual writer', `<select name="usualWriterId" ${dis}>${options(writers, c.usualWriterId ? String(c.usualWriterId) : '', { blank: 'Not set' })}</select>`, { hint: 'Suggested first when scheduling, for tone and quality.' })}
      ${field('Backup writer', `<select name="backupWriterId" ${dis}>${options(writers, c.backupWriterId ? String(c.backupWriterId) : '', { blank: 'Not set' })}</select>`, { hint: 'For sickness, leave or urgent work.' })}
      ${field('Notes', `<textarea name="notes" rows="3" ${dis}>${esc(c.notes)}</textarea>`, { wide: true })}
      <span class="check field--wide"><input type="checkbox" name="active" ${c.active ? 'checked' : ''} ${dis}> Active (AMs can request content for this client)</span>
      <p class="form-error field--wide" role="alert" hidden></p>
      ${canManage ? `<div class="form-actions field--wide"><button type="submit" class="btn btn--primary">${id ? 'Save changes' : 'Add client'}</button></div>` : ''}
    </form>`;
  const panel = openDrawer({ label: id ? 'Client' : 'New client', title: id ? c.name : 'Add a client', body });
  const form = panel.querySelector('form');
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const d = formData(form);
    try {
      const { client } = await post('/api/clients', { id: id || undefined, ...d });
      toast(id ? `Saved ${client.name}.` : `Added ${client.name}.`);
      await ctx.reload();
    } catch (e) {
      const error = form.querySelector('.form-error');
      error.textContent = e.message;
      error.hidden = false;
    }
  });
}
