// Settings (Content Team Admin only): the ClickUp list and workflow template, who gets each
// step, the people who can sign in, and the activity log.

import { get, post } from '../api.js';
import { ROLE_LABELS, WEEKDAYS } from '../config.js';
import { formatStamp } from '../dates.js';
import { esc, formData, on, openDrawer, options, toast } from '../ui.js';

let tab = 'clickup';
let setup = null;

const TABS = [
  { key: 'clickup', label: 'ClickUp and workflow' },
  { key: 'assign', label: 'Who gets each step' },
  { key: 'people', label: 'People' },
  { key: 'general', label: 'General' },
  { key: 'activity', label: 'Activity' },
];

export function renderSettings(ctx) {
  const { el } = ctx;
  ctx.setHeader({ title: 'Settings', subtitle: 'The ClickUp list, the workflow template, who gets which step, and who can sign in.' });
  el.innerHTML = `
    <div class="tabs" role="tablist">${TABS.map(t => `<button type="button" class="tabs__btn" role="tab" data-tab="${t.key}" aria-selected="${t.key === tab}">${esc(t.label)}</button>`).join('')}</div>
    <div id="tab-body"><section class="panel"><p class="muted">Checking the ClickUp list…</p></section></div>`;
  on(el, 'click', '[data-tab]', (event, btn) => { tab = btn.dataset.tab; renderSettings(ctx); });
  load(ctx, false);
}

async function load(ctx, force) {
  const box = ctx.el.querySelector('#tab-body');
  try {
    if (!setup || force) setup = await get('/api/setup');
  } catch (e) {
    box.innerHTML = `<section class="panel"><p class="warn">${esc(e.message)}</p></section>`;
    return;
  }
  ({ clickup: drawClickUp, assign: drawAssign, people: drawPeople, general: drawGeneral, activity: drawActivity })[tab](ctx, box);
}

const memberOptions = (selected = []) => (setup.members || []).map(m => `<option value="${m.id}"${selected.map(Number).includes(m.id) ? ' selected' : ''}>${esc(m.name)}${m.guest ? ' (guest)' : ''}</option>`).join('');

// ---- ClickUp and workflow ------------------------------------------------------------------------

function drawClickUp(ctx, box) {
  const r = setup.report;
  const s = setup.settings;
  const fields = Object.entries(r.fields || {});
  const missingCreatable = fields.filter(([, f]) => !f.present && f.creatable).map(([k]) => k);
  const miss = r.missingOptions || {};
  const missList = (label, names) => (names?.length ? `<li><strong>${esc(label)}:</strong> ${names.map(esc).join(', ')}</li>` : '');
  const wf = r.workflow;

  box.innerHTML = `
    ${r.problems?.length ? `<section class="panel warn" role="alert"><p><strong>Needs attention:</strong></p><ul>${r.problems.map(p => `<li>${esc(p)}</li>`).join('')}</ul></section>` : ''}
    <section class="panel">
      <div class="panel__head"><h2>ClickUp list</h2><button type="button" class="btn btn--small" data-act="recheck">Check again</button></div>
      <form class="form-grid" data-form="list" novalidate>
        <label class="field"><span class="field__label">List id</span><input type="text" name="listId" value="${esc(s.listId)}" inputmode="numeric" placeholder="901421951888"><span class="field__hint">The number at the end of the list’s link.</span></label>
        <div class="field"><span class="field__label">Found</span><p>${r.listName ? `<strong>${esc(r.listName)}</strong>` : '<span class="muted">Not found</span>'}<br><span class="muted">${esc((r.statuses || []).map(x => x.status).join(' → '))}</span></p></div>
        <label class="field"><span class="field__label">Template task id</span><input type="text" name="templateTaskId" value="${esc(s.templateTaskId)}" placeholder="86bcf3f2f"><span class="field__hint">The approved piece whose subtasks every new request copies. Empty: the built-in copy of the 11 steps.</span></label>
        <div class="form-actions field--wide"><button type="submit" class="btn btn--primary">Save</button></div>
      </form>
    </section>

    <section class="panel">
      <div class="panel__head"><h2>Workflow steps (${wf ? wf.steps.length : 0})</h2>
        <button type="button" class="btn btn--small" data-act="template">Reload the template from ClickUp</button></div>
      <p class="panel__text">${wf?.source === 'template' ? `Copied from <a href="https://app.clickup.com/t/${esc(wf.taskId)}" target="_blank" rel="noopener noreferrer">${esc(wf.name || wf.taskId)}</a>${wf.fetchedAt ? `, read ${esc(formatStamp(wf.fetchedAt))}` : ''}. Change a step’s wording on that task in ClickUp, then reload it here; new requests use it from then on.` : 'The built-in copy of the approved 11-step workflow.'}${wf?.warning ? ` <span class="warn-text">Last read failed: ${esc(wf.warning)}</span>` : ''}</p>
      <div class="table-scroll"><table class="table table--compact">
        <thead><tr><th>#</th><th>Team</th><th>Step</th><th>Handled by the app</th><th class="num">Days after the step before</th><th class="num">Length (days)</th></tr></thead>
        <tbody>${(wf?.steps || []).map(x => `<tr${x.optional ? ' class="is-inactive"' : ''}><td>${esc(x.num)}</td><td>${esc(x.team)}</td><td>${x.optional ? '(if client feedback) ' : ''}${esc(x.title)}</td>
          <td>${x.kind === 'booking' ? 'Closed when the AM sends the request' : x.kind === 'review' ? 'Assigned on request, closed when scheduled' : x.kind === 'writing' ? 'Writer and dates set when scheduled' : ''}</td>
          <td class="num">${x.gap ?? ''}</td><td class="num">${x.days ?? ''}</td></tr>`).join('')}</tbody>
      </table></div>
      <p class="table-note">Steps after the writing step are dated from the writer’s due date, in working days (weekends and holidays skipped), using the gaps above.</p>
    </section>

    <section class="panel">
      <div class="panel__head"><h2>Fields on the list</h2>${missingCreatable.length ? `<button type="button" class="btn btn--small" data-act="fields">Add the ${missingCreatable.length} missing optional ${missingCreatable.length === 1 ? 'field' : 'fields'}</button>` : ''}</div>
      <div class="table-scroll"><table class="table table--compact">
        <thead><tr><th>Field</th><th>Type</th><th>On the list</th></tr></thead>
        <tbody>${fields.map(([, f]) => `<tr><td>${esc(f.name)}${f.required ? ' <span class="req">*</span>' : ''}</td><td>${esc(f.type)}</td><td>${f.present ? 'Yes' : f.required ? '<span class="flag flag--overdue">Missing</span>' : '<span class="muted">No (optional)</span>'}</td></tr>`).join('')}</tbody>
      </table></div>
      <p class="table-note">* needed. Without Brief Link, the brief is still written into the task description and the writer’s step.</p>
    </section>

    <section class="panel">
      <div class="panel__head"><h2>Dropdown options</h2><button type="button" class="btn btn--small" data-act="import">Import clients and writers from ClickUp</button></div>
      ${(miss.client?.length || miss.writer?.length || miss.am?.length) ? `
        <p class="panel__text">These names are in Content Base but not yet options of the dropdown in ClickUp. ClickUp’s API cannot add options, so add them by hand (field menu → Edit field → add option), then press “Check again”. Until then the field is left empty on new tasks (the name still goes into the task name and description).</p>
        <ul>${missList('Client', miss.client)}${missList('Content Writer', miss.writer)}${missList('Account Manager', miss.am)}</ul>`
        : '<p class="panel__text">Every active client, writer and AM has a matching option in ClickUp.</p>'}
    </section>`;

  const form = box.querySelector('[data-form="list"]');
  form.addEventListener('submit', async event => {
    event.preventDefault();
    try {
      await post('/api/settings', formData(form));
      toast('Saved. Checking the list…');
      await load(ctx, true);
      await ctx.store.load();
    } catch (e) { toast(e.message); }
  });
  const busy = async (btn, fn) => { btn.disabled = true; try { await fn(); } catch (e) { toast(e.message); } finally { btn.disabled = false; } };
  on(box, 'click', '[data-act="recheck"]', (e, btn) => busy(btn, () => load(ctx, true)));
  on(box, 'click', '[data-act="template"]', (e, btn) => busy(btn, async () => {
    const r2 = await post('/api/setup/template-refresh');
    toast(r2.warning ? `Could not read the template: ${r2.warning}` : `Read ${r2.steps} steps from the template.`);
    await load(ctx, true);
  }));
  on(box, 'click', '[data-act="fields"]', (e, btn) => busy(btn, async () => {
    if (!confirm(`Add these fields to the ClickUp list: ${missingCreatable.map(k => r.fields[k].name).join(', ')}?`)) return;
    const { made } = await post('/api/setup/fields', { keys: missingCreatable });
    toast(made.length ? `Added ${made.join(', ')} in ClickUp.` : 'Nothing to add.');
    await load(ctx, true);
  }));
  on(box, 'click', '[data-act="import"]', (e, btn) => busy(btn, async () => {
    const { added } = await post('/api/setup/import');
    toast(`Added ${added.clients.length} clients and ${added.writers.length} writers from ClickUp.${added.writers.length ? ' Set the writers’ ClickUp accounts and daily limits on the Writers page.' : ''}`);
    await ctx.store.load();
    await load(ctx, true);
  }));
}

// ---- Who gets each step ---------------------------------------------------------------------------

function drawAssign(ctx, box) {
  const a = setup.settings.assign || {};
  const langs = ctx.store.options.language?.length ? ctx.store.options.language : ['English', 'Thai'];
  const multi = (name, selected, hint) => `
    <label class="field field--wide"><span class="field__label">${esc(name.label)}</span>
      <select name="${name.key}" multiple size="5">${memberOptions(selected)}</select>
      <span class="field__hint">${esc(hint)}</span></label>`;
  box.innerHTML = `
    ${setup.membersError ? `<section class="panel warn"><p>Could not load the ClickUp members: ${esc(setup.membersError)}</p></section>` : ''}
    <form class="panel form-grid" data-form="assign" novalidate>
      <p class="panel__text field--wide">When a piece is scheduled, each later step is given to a person. AM and client steps go to the piece’s AM; writer steps to its writer. Steps someone already assigned in ClickUp are left alone. Hold Ctrl (Cmd on a Mac) to choose more than one person.</p>
      ${multi({ key: 'content', label: 'Content team' }, a.content || [], 'Gets the review step of every new request (this is the “new request” notification) and the other Content steps.')}
      ${multi({ key: 'owner', label: 'Main task owner' }, a.owner || [], 'Assigned to the main task of every new request. Empty: the content team.')}
      ${multi({ key: 'links', label: 'Links team' }, a.links || [], 'Gets the “Format the document” step.')}
      <fieldset class="field--wide">
        <legend class="field__label">Content QC rota</legend>
        <p class="field__hint">Who gets the QC step, by the piece’s language and the weekday the QC falls on. Empty: the content team.</p>
        <div class="table-scroll"><table class="table table--compact table--form">
          <thead><tr><th>Language</th>${WEEKDAYS.map(d => `<th>${d.label}</th>`).join('')}</tr></thead>
          <tbody>${langs.map(l => `<tr><td>${esc(l)}</td>${WEEKDAYS.map(d => `<td><select name="qc|${esc(l)}|${d.key}" aria-label="${esc(`${l} ${d.label}`)}"><option value="">Content team</option>${memberOptions(a.qc?.[l]?.[d.key] || [])}</select></td>`).join('')}</tr>`).join('')}</tbody>
        </table></div>
      </fieldset>
      <div class="form-actions field--wide"><button type="submit" class="btn btn--primary">Save</button></div>
    </form>`;
  const form = box.querySelector('form');
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const pick = name => [...form.elements[name].selectedOptions].map(o => Number(o.value)).filter(Boolean);
    const qc = {};
    for (const el of form.elements) {
      if (!el.name?.startsWith('qc|')) continue;
      const [, lang, day] = el.name.split('|');
      qc[lang] ??= {};
      qc[lang][day] = el.value ? [Number(el.value)] : [];
    }
    try {
      const { settings } = await post('/api/settings', { assign: { content: pick('content'), owner: pick('owner'), links: pick('links'), qc } });
      setup.settings = settings;
      toast('Saved. New requests and schedules use this from now on.');
    } catch (e) { toast(e.message); }
  });
}

// ---- People ------------------------------------------------------------------------------------------

function drawPeople(ctx, box) {
  const users = ctx.store.users;
  box.innerHTML = `
    <section class="panel table-panel">
      <div class="panel__head"><h2>People who can sign in</h2><button type="button" class="btn btn--primary btn--small" data-act="add">Add a person</button></div>
      <div class="table-scroll"><table class="table">
        <thead><tr><th>Name</th><th>Role</th><th>ClickUp account</th><th>Name in the Account Manager field</th><th>Last sign-in</th><th></th></tr></thead>
        <tbody>${users.map(u => `<tr${u.active ? '' : ' class="is-inactive"'}>
          <td><span class="t-title">${esc(u.name)}</span><span class="t-sub">${esc(u.email || '')}</span></td>
          <td>${esc(ROLE_LABELS[u.role])}${u.active ? '' : ' <span class="muted">(no access)</span>'}</td>
          <td>${esc(setup.members.find(m => m.id === u.clickupUserId)?.name || (u.clickupUserId ? `#${u.clickupUserId}` : ''))}</td>
          <td>${u.role === 'am' ? esc(u.amOption || u.name) : ''}</td>
          <td class="t-date">${u.lastLoginAt ? esc(formatStamp(u.lastLoginAt)) : '<span class="muted">Never</span>'}</td>
          <td class="t-actions"><button type="button" class="btn btn--small" data-edit="${u.id}">Edit</button> <button type="button" class="btn btn--small" data-reset="${u.id}">New password</button></td>
        </tr>`).join('')}</tbody>
      </table></div>
      <p class="table-note">Content Team Admins use the whole dashboard. AMs only see the request form and their own requests. View-only people see the dashboard and reports. Writers don’t sign in here: they work in ClickUp.</p>
    </section>`;
  on(box, 'click', '[data-act="add"]', () => openPerson(ctx, null));
  on(box, 'click', '[data-edit]', (e, btn) => openPerson(ctx, Number(btn.dataset.edit)));
  on(box, 'click', '[data-reset]', async (e, btn) => {
    const u = ctx.store.user(btn.dataset.reset);
    if (!confirm(`Make a new one-time password for ${u.name}? Their current password stops working.`)) return;
    try {
      const { password } = await post(`/api/users/${u.id}/reset-password`);
      showPassword(u.name, password);
    } catch (err) { toast(err.message); }
  });
}

function showPassword(name, password) {
  openDrawer({
    label: 'One-time password', title: `For ${name}`,
    body: `<p>Give ${esc(name)} this password in person or in a private message. They choose their own when they first sign in. It is shown only once.</p>
      <p class="secret"><code>${esc(password)}</code></p>
      <p class="field__hint">Sign-in page: ${esc(location.origin)}</p>`,
  });
}

function openPerson(ctx, id) {
  const u = id ? ctx.store.user(id) : { name: '', email: '', role: 'am', clickupUserId: null, amOption: '', active: true };
  const isMe = id === ctx.me.id;
  const body = `
    <form class="form-grid" novalidate>
      <label class="field"><span class="field__label">Name</span><input type="text" name="name" value="${esc(u.name)}" required></label>
      <label class="field"><span class="field__label">Email</span><input type="email" name="email" value="${esc(u.email || '')}" required></label>
      <label class="field"><span class="field__label">Role</span><select name="role" ${isMe ? 'disabled' : ''}>${options(Object.entries(ROLE_LABELS).map(([value, label]) => ({ value, label })), u.role)}</select></label>
      <label class="field"><span class="field__label">ClickUp account</span><select name="clickupUserId"><option value="">Not linked</option>${memberOptions(u.clickupUserId ? [u.clickupUserId] : [])}</select><span class="field__hint">AMs: their AM steps are assigned to this account.</span></label>
      <label class="field field--wide"><span class="field__label">Name in ClickUp’s Account Manager field</span><input type="text" name="amOption" value="${esc(u.amOption)}" placeholder="${esc(u.name || 'Same as the name')}"><span class="field__hint">AMs only. Leave empty when it is the same as the name.</span></label>
      ${isMe ? '' : `<span class="check field--wide"><input type="checkbox" name="active" ${u.active ? 'checked' : ''}> Can sign in</span>`}
      <p class="form-error field--wide" role="alert" hidden></p>
      <div class="form-actions field--wide"><button type="submit" class="btn btn--primary">${id ? 'Save' : 'Add and make a one-time password'}</button></div>
    </form>`;
  const panel = openDrawer({ label: id ? 'Person' : 'New person', title: id ? u.name : 'Add a person', body });
  const form = panel.querySelector('form');
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const d = formData(form);
    try {
      const r = await post('/api/users', { id: id || undefined, ...d, role: isMe ? u.role : d.role, active: isMe ? true : d.active, clickupUserId: d.clickupUserId || null });
      await ctx.store.load();
      if (r.password) showPassword(r.user.name, r.password);
      else toast(`Saved ${r.user.name}.`);
      tab = 'people';
      const bodyBox = ctx.el.querySelector('#tab-body');
      if (bodyBox) drawPeople(ctx, bodyBox);
    } catch (e) {
      const error = form.querySelector('.form-error');
      error.textContent = e.message;
      error.hidden = false;
    }
  });
}

// ---- General and activity ------------------------------------------------------------------------------

function drawGeneral(ctx, box) {
  const s = setup.settings;
  box.innerHTML = `
    <form class="panel form-grid" novalidate>
      <label class="field"><span class="field__label">Name of the tool</span><input type="text" name="appName" value="${esc(s.appName)}" maxlength="60"></label>
      <span class="check field--wide"><input type="checkbox" name="startNextWorkingDay" ${s.startNextWorkingDay !== false ? 'checked' : ''}> New work starts the next working day after it is scheduled (not the same day)</span>
      <div class="form-actions field--wide"><button type="submit" class="btn btn--primary">Save</button></div>
    </form>`;
  box.querySelector('form').addEventListener('submit', async event => {
    event.preventDefault();
    try {
      const { settings } = await post('/api/settings', formData(event.target));
      setup.settings = settings;
      toast('Saved.');
      await ctx.reload();
    } catch (e) { toast(e.message); }
  });
}

async function drawActivity(ctx, box) {
  box.innerHTML = '<section class="panel"><p class="muted">Loading…</p></section>';
  try {
    const { history } = await get('/api/activity');
    box.innerHTML = `<section class="panel"><div class="panel__head"><h2>Recent activity in Content Base</h2></div>
      ${history.length ? `<ul class="log">${history.map(h => `<li><span class="log__when">${esc(formatStamp(h.at))}, ${esc(h.by || 'system')}</span> ${esc(h.action)}${h.note ? `: ${esc(h.note)}` : ''}${h.entity === 'piece' ? ` <a href="#/content/${esc(h.entityId)}">open</a>` : ''}</li>`).join('')}</ul>` : '<p class="empty">Nothing yet.</p>'}</section>`;
  } catch (e) {
    box.innerHTML = `<section class="panel"><p class="warn">${esc(e.message)}</p></section>`;
  }
}
