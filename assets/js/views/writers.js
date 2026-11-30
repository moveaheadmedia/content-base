// Writers: who they are in ClickUp, daily word limits, rates and languages.

import { get, post } from '../api.js';
import { WEEKDAYS, WRITER_TYPES } from '../config.js';
import { esc, formData, isWriting, on, openDrawer, options, rateText, toast, words } from '../ui.js';

let membersCache = null;
export async function members() {
  if (membersCache) return membersCache;
  const r = await get('/api/members');
  if (r.members?.length) membersCache = r.members;
  return r.members || [];
}

export function renderWriters(ctx) {
  const { el, store } = ctx;
  const canManage = ctx.can('manage');
  const seeCost = ctx.can('see-cost');
  const writers = [...store.writers].sort((a, b) => Number(b.active) - Number(a.active) || a.name.localeCompare(b.name));

  ctx.setHeader({
    title: 'Writers',
    subtitle: 'Daily word limits, rates, languages, and the ClickUp account each writer is assigned with.',
    actions: canManage ? '<button type="button" class="btn btn--primary" id="add-writer">Add writer</button>' : '',
  });

  const rows = writers.map(w => {
    const theirs = store.clients.filter(c => c.usualWriterId === w.id).map(c => c.name);
    const open = store.pieces.filter(p => isWriting(p) && store.writerOf(p)?.id === w.id).length;
    const week = WEEKDAYS.reduce((sum, d) => sum + (Number(w.capacity?.[d.key]) || 0), 0);
    return `
      <tr data-id="${esc(w.id)}" tabindex="0"${w.active ? '' : ' class="is-inactive"'}>
        <td><span class="t-title">${esc(w.name)}${w.active ? '' : ' <span class="muted">(inactive)</span>'}</span>
          <span class="t-sub">${w.clickupUserId ? 'ClickUp account linked' : '<span class="flag flag--risk">No ClickUp account</span>'}</span></td>
        <td>${esc(w.type)}</td>
        <td>${esc((w.languages || []).join(', '))}</td>
        ${seeCost ? `<td class="num">${esc(rateText(w.rate))}</td>` : ''}
        ${WEEKDAYS.map(d => `<td class="num">${words(w.capacity?.[d.key])}</td>`).join('')}
        <td class="num">${words(week)}</td>
        <td class="t-wrap">${theirs.length ? esc(theirs.join(', ')) : '<span class="muted">None yet</span>'}</td>
        <td class="num"><a href="#/content?writer=${esc(w.id)}">${open}</a></td>
      </tr>`;
  }).join('');

  el.innerHTML = `
    <section class="panel table-panel">
      ${writers.length ? `
      <div class="table-scroll">
        <table class="table table--compact">
          <thead><tr>
            <th>Writer</th><th>Type</th><th>Languages</th>${seeCost ? '<th class="num">Rate</th>' : ''}
            ${WEEKDAYS.map(d => `<th class="num">${d.label}</th>`).join('')}
            <th class="num">Week</th><th>Usual writer for</th><th class="num">Writing now</th>
          </tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
      <p class="table-note">Rates are USD per word. Daily limits are in words. Due dates skip weekends, holidays and time off.</p>`
      : '<p class="empty">No writers yet. Add them here, or import the Content Writer options from ClickUp under Settings.</p>'}
    </section>`;

  on(el, 'click', 'tr[data-id]', (event, row) => openWriter(ctx, Number(row.dataset.id)));
  on(el, 'keydown', 'tr[data-id]', (event, row) => { if (event.key === 'Enter') openWriter(ctx, Number(row.dataset.id)); });
  document.getElementById('add-writer')?.addEventListener('click', () => openWriter(ctx, null));
}

function openWriter(ctx, id) {
  const { store } = ctx;
  const canManage = ctx.can('manage');
  const w = id ? store.writer(id) : {
    name: '', optionName: '', clickupUserId: null, type: 'External', rate: 0.03, languages: ['English'],
    capacity: { mon: 0, tue: 0, wed: 0, thu: 0, fri: 0 }, active: true, notes: '',
  };
  const dis = canManage ? '' : 'disabled';
  const field = (label, control, { wide = false, hint = '' } = {}) => `
    <label class="field${wide ? ' field--wide' : ''}"><span class="field__label">${esc(label)}</span>${control}${hint ? `<span class="field__hint">${esc(hint)}</span>` : ''}</label>`;
  const langs = [...new Set([...(store.options.language || []), ...(w.languages || [])])];

  const body = `
    ${canManage ? '' : '<p class="note">Only the Content Team Admin can change writers.</p>'}
    <form class="form-grid" novalidate>
      ${field('Name', `<input type="text" name="name" value="${esc(w.name)}" required ${dis}>`)}
      ${field('Type', `<select name="type" ${dis}>${options(WRITER_TYPES, w.type)}</select>`)}
      ${field('ClickUp account', `<select name="clickupUserId" ${dis}><option value="">Loading…</option></select>`, { wide: true, hint: 'The account the writing step is assigned to (usually their guest account).' })}
      ${field('Name in ClickUp’s Content Writer field', `<input type="text" name="optionName" value="${esc(w.optionName)}" placeholder="${esc(w.name || 'Same as the name')}" ${dis}>`, { wide: true, hint: 'Leave empty when it is the same as the name above.' })}
      ${ctx.can('see-cost') ? field('Rate per word (USD)', `<input type="number" name="rate" value="${esc(w.rate)}" min="0" step="0.005" ${dis}>`, { hint: 'Used for the Writer Cost on new bookings.' }) : ''}
      <fieldset class="field--wide">
        <legend class="field__label">Languages</legend>
        <div class="checks">${langs.map(l => `<span class="check"><input type="checkbox" name="languages" value="${esc(l)}" data-group ${(w.languages || []).includes(l) ? 'checked' : ''} ${dis}> ${esc(l)}</span>`).join('') || '<span class="muted">The Language options come from ClickUp.</span>'}</div>
      </fieldset>
      <fieldset class="field--wide">
        <legend class="field__label">Daily word limit</legend>
        <div class="limits">${WEEKDAYS.map(d => `
          <label class="field"><span class="field__hint">${d.label}</span>
            <input type="number" name="cap_${d.key}" value="${esc(w.capacity?.[d.key] ?? 0)}" min="0" step="100" inputmode="numeric" ${dis}></label>`).join('')}
        </div>
        <span class="field__hint">Use 0 for days they don’t write. Weekends are always off.</span>
      </fieldset>
      <span class="check field--wide"><input type="checkbox" name="active" ${w.active ? 'checked' : ''} ${dis}> Active (can take new work)</span>
      ${field('Notes', `<textarea name="notes" rows="2" ${dis}>${esc(w.notes)}</textarea>`, { wide: true })}
      <p class="form-error field--wide" role="alert" hidden></p>
      ${canManage ? `<div class="form-actions field--wide"><button type="submit" class="btn btn--primary">${id ? 'Save changes' : 'Add writer'}</button></div>` : ''}
    </form>`;

  const panel = openDrawer({ label: id ? 'Writer' : 'New writer', title: id ? w.name : 'Add a writer', body });
  const form = panel.querySelector('form');
  const sel = form.elements.clickupUserId;
  if (canManage) {
    members().then(list => {
      sel.innerHTML = options(list.map(m => ({ value: String(m.id), label: `${m.name}${m.guest ? ' (guest)' : ''}${m.email ? ` · ${m.email}` : ''}` })), w.clickupUserId ? String(w.clickupUserId) : '', { blank: 'Not linked yet' });
    }).catch(e => { sel.innerHTML = `<option value="${esc(w.clickupUserId || '')}">Could not load ClickUp members: ${esc(e.message)}</option>`; });
  } else {
    sel.innerHTML = `<option>${w.clickupUserId ? 'Linked' : 'Not linked'}</option>`;
  }

  form.addEventListener('submit', async event => {
    event.preventDefault();
    const d = formData(form);
    const capacity = Object.fromEntries(WEEKDAYS.map(x => [x.key, Math.max(0, Number(d[`cap_${x.key}`]) || 0)]));
    const error = form.querySelector('.form-error');
    try {
      const { writer } = await post('/api/writers', {
        id: id || undefined, name: d.name, optionName: d.optionName, clickupUserId: d.clickupUserId || null, type: d.type,
        rate: d.rate === undefined ? w.rate : Number(d.rate), languages: d.languages || [], capacity, active: d.active, notes: d.notes,
      });
      toast(id ? `Saved ${writer.name}.` : `Added ${writer.name}.`);
      await ctx.reload();
    } catch (e) {
      error.textContent = e.message;
      error.hidden = false;
    }
  });
}
