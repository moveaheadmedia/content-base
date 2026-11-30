// Pieces: every content piece in the ClickUp list, with filters, and a side panel per piece
// showing its workflow steps. Admins schedule (writer + dates) from the side panel.

import { get, post, waitForJob } from '../api.js';
import { PRIORITIES } from '../config.js';
import { addDays, formatDate, formatDay, formatStamp, monthKey, monthLabel, relativeDay } from '../dates.js';
import { dayCapacity, PRIORITY_RANK, planChoice, suggestDueDate } from '../schedule.js';
import {
  closeDrawer, esc, extLink, flagsFor, flagTags, ICONS, isWriting, money, on, openDrawer, options,
  priorityTag, QUICK, rateText, safeUrl, stageChip, toast, words,
} from '../ui.js';

const FILTER_KEYS = ['q', 'month', 'writer', 'client', 'am', 'stage', 'priority', 'language', 'type', 'quick'];
const blankFilters = () => Object.fromEntries(FILTER_KEYS.map(k => [k, '']));
const state = { ...blankFilters(), sort: 'writerDue', more: false, showDone: false };

const STAGE_GROUPS = [
  { value: 'new', label: 'To schedule', test: p => p.stage.key === 'new' },
  { value: 'writer', label: 'With writer', test: p => !p.closed && p.stage.key !== 'new' && p.steps.find(s => !s.closed)?.role === 'writer' && p.stage.tone !== 'rev' },
  { value: 'prod', label: 'Links and QC', test: p => !p.closed && ['links', 'qc', 'content'].includes(p.steps.find(s => !s.closed)?.role) && p.stage.key !== 'new' && p.stage.tone !== 'rev' },
  { value: 'am', label: 'With AM or client', test: p => !p.closed && ['am', 'client'].includes(p.steps.find(s => !s.closed)?.role) && p.stage.tone !== 'rev' },
  { value: 'rev', label: 'Revisions', test: p => p.stage.tone === 'rev' },
  { value: 'done', label: 'Done', test: p => p.closed || p.stage.key === 'closing' },
];

export function renderContent(ctx) {
  const { el, query } = ctx;
  const incoming = FILTER_KEYS.filter(k => query.has(k));
  if (incoming.length) {
    Object.assign(state, blankFilters());
    incoming.forEach(k => { state[k] = query.get(k); });
    if (state.quick || state.stage === 'done') state.showDone = state.stage === 'done';
    history.replaceState(null, '', ctx.param ? `#/content/${ctx.param}` : '#/content');
  }

  ctx.setHeader({
    title: 'Pieces',
    subtitle: 'Every piece in the ClickUp list, from request to client approval.',
    actions: `${ctx.can('request') ? `<a class="btn btn--primary" href="#/request">${ICONS.request}<span>Request content</span></a>` : ''}`,
  });

  el.innerHTML = `
    <section class="panel filters" aria-label="Filters">${filterBar(ctx)}</section>
    <section class="panel table-panel" aria-live="polite" id="results"></section>`;
  drawResults(ctx);
  bindFilters(ctx);

  on(el, 'click', 'tr[data-id]', (event, row) => {
    if (event.target.closest('a')) return;
    openPiece(ctx, row.dataset.id);
  });
  on(el, 'keydown', 'tr[data-id]', (event, row) => { if (event.key === 'Enter') openPiece(ctx, row.dataset.id); });
  if (ctx.param) openPiece(ctx, ctx.param);
}

// ---- Filters ------------------------------------------------------------------------------------

function filterBar(ctx) {
  const { store } = ctx;
  const pieces = store.pieces;
  const uniq = list => [...new Set(list.filter(Boolean))].sort((a, b) => a.localeCompare(b));
  const months = [...new Set(pieces.map(p => monthKey(p.dateBooked)).filter(Boolean))].sort().reverse();
  const select = (name, label, items, blank) =>
    `<label class="field field--inline"><span class="sr-only">${esc(label)}</span><select name="${name}" aria-label="${esc(label)}">${options(items, state[name], { blank })}</select></label>`;
  return `
    <div class="filters__row">
      <label class="search"><span class="sr-only">Search</span>
        <input type="search" name="q" value="${esc(state.q)}" placeholder="Search title, client, writer, AM or ref" autocomplete="off"></label>
      ${select('stage', 'Stage', STAGE_GROUPS.map(g => ({ value: g.value, label: g.label })), 'All open stages')}
      ${select('writer', 'Writer', store.writers.map(w => ({ value: String(w.id), label: w.name })), 'All writers')}
      ${select('client', 'Client', uniq(pieces.map(p => p.client)), 'All clients')}
      <button type="button" class="btn btn--small" data-act="more" aria-expanded="${state.more}" aria-controls="more-filters">More filters</button>
    </div>
    <div class="filters__row" id="more-filters" ${state.more ? '' : 'hidden'}>
      ${select('am', 'AM', uniq(pieces.map(p => p.am)), 'All AMs')}
      ${select('month', 'Month requested', months.map(m => ({ value: m, label: monthLabel(m) })), 'All months')}
      ${select('priority', 'Priority', PRIORITIES, 'Any priority')}
      ${select('language', 'Language', uniq(pieces.map(p => p.language)), 'All languages')}
      ${select('type', 'Content type', uniq(pieces.map(p => p.type)), 'All types')}
      <label class="check"><input type="checkbox" name="showDone" ${state.showDone ? 'checked' : ''}> Include finished pieces</label>
    </div>
    <div class="filters__row filters__row--quick">
      ${Object.entries(QUICK).map(([k, q]) => `<button type="button" class="chip-btn" data-quick="${k}" aria-pressed="${state.quick === k}">${esc(q.label)}</button>`).join('')}
      <span class="filters__tools">
        <label class="field field--inline"><span class="sr-only">Sort</span><select name="sort" aria-label="Sort">${options([
          { value: 'writerDue', label: 'Sort: writer due date' }, { value: 'booked', label: 'Sort: newest request' },
          { value: 'preferred', label: 'Sort: AM preferred date' }, { value: 'priority', label: 'Sort: priority' }], state.sort)}</select></label>
        <button type="button" class="linkish" data-act="clear">Clear filters</button>
      </span>
    </div>`;
}

function bindFilters(ctx) {
  const { el } = ctx;
  const bar = el.querySelector('.filters');
  bar.addEventListener('input', e => {
    if (e.target.name === 'q') { state.q = e.target.value; drawResults(ctx); }
  });
  bar.addEventListener('change', e => {
    const t = e.target;
    if (t.name === 'showDone') state.showDone = t.checked;
    else if (t.name in state) state[t.name] = t.value;
    drawResults(ctx);
  });
  on(bar, 'click', '[data-quick]', (event, btn) => {
    state.quick = state.quick === btn.dataset.quick ? '' : btn.dataset.quick;
    bar.querySelectorAll('[data-quick]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.quick === state.quick)));
    drawResults(ctx);
  });
  on(bar, 'click', '[data-act="more"]', (event, btn) => {
    state.more = !state.more;
    btn.setAttribute('aria-expanded', String(state.more));
    bar.querySelector('#more-filters').hidden = !state.more;
  });
  on(bar, 'click', '[data-act="clear"]', () => {
    Object.assign(state, blankFilters(), { showDone: false });
    bar.innerHTML = filterBar(ctx);
    drawResults(ctx);
  });
}

function filtered(ctx) {
  const { store, today } = ctx;
  const q = state.q.trim().toLowerCase();
  const group = STAGE_GROUPS.find(g => g.value === state.stage);
  const list = store.pieces.filter(p => {
    if (!state.showDone && !group && !state.quick && (p.closed || p.stage.key === 'closing')) return false;
    if (group && !group.test(p)) return false;
    if (state.quick && !QUICK[state.quick].test(p, { today })) return false;
    if (state.writer && String(store.writerOf(p)?.id || '') !== state.writer) return false;
    if (state.client && p.client !== state.client) return false;
    if (state.am && p.am !== state.am) return false;
    if (state.month && monthKey(p.dateBooked) !== state.month) return false;
    if (state.priority && p.priority !== state.priority) return false;
    if (state.language && p.language !== state.language) return false;
    if (state.type && p.type !== state.type) return false;
    if (q && ![p.title, p.client, p.writer, p.am, p.ref, p.requestedBy].some(v => String(v || '').toLowerCase().includes(q))) return false;
    return true;
  });
  const by = {
    writerDue: (a, b) => (a.writing?.due || (a.stage.key === 'new' ? '0' : '9')).localeCompare(b.writing?.due || (b.stage.key === 'new' ? '0' : '9')),
    booked: (a, b) => (b.dateBooked || '').localeCompare(a.dateBooked || ''),
    preferred: (a, b) => (a.amPreferred || '9').localeCompare(b.amPreferred || '9'),
    priority: (a, b) => (PRIORITY_RANK[a.priority] ?? 2) - (PRIORITY_RANK[b.priority] ?? 2),
  }[state.sort];
  return list.sort((a, b) => by(a, b) || (a.dateBooked || '').localeCompare(b.dateBooked || ''));
}

function drawResults(ctx) {
  const { el, today } = ctx;
  const box = el.querySelector('#results');
  const list = filtered(ctx);
  const totalWords = list.reduce((s, p) => s + (Number(p.words) || 0), 0);
  box.innerHTML = `
    <div class="results__head"><p><strong>${list.length}</strong> ${list.length === 1 ? 'piece' : 'pieces'}, ${words(totalWords)} words</p></div>
    ${list.length ? `
    <div class="table-scroll"><table class="table">
      <thead><tr>
        <th>Ref</th><th>Piece</th><th>Stage</th><th>Writer</th><th>Writer due</th><th>AM</th><th class="num">Words</th><th>Requested</th>
      </tr></thead>
      <tbody>${list.map(p => `
        <tr data-id="${esc(p.id)}" tabindex="0">
          <td class="t-id">${esc(p.ref)}</td>
          <td class="t-title"><span>${esc(p.title)}</span><span class="t-sub">${esc(p.client)} · ${esc(p.type)} · ${esc(p.language)}</span></td>
          <td><div class="stage-cell">${stageChip(p)}${p.priority !== 'Normal' ? priorityTag(p.priority) : ''}${flagTags(flagsFor(p, { today }))}</div></td>
          <td>${esc(p.writer || '—')}</td>
          <td class="t-date">${p.writing?.due ? `${esc(formatDate(p.writing.due))}${isWriting(p) ? `<span class="t-sub">${esc(relativeDay(p.writing.due, today))}</span>` : ''}` : (p.amPreferred ? `<span class="t-sub">wanted ${esc(formatDate(p.amPreferred))}</span>` : '—')}</td>
          <td>${esc(p.am || p.requestedBy || '')}</td>
          <td class="num">${words(p.words)}</td>
          <td class="t-date">${esc(formatDate(p.dateBooked))}</td>
        </tr>`).join('')}</tbody>
    </table></div>` : '<p class="empty">No pieces match these filters.</p>'}`;
}

// ---- One piece ------------------------------------------------------------------------------------

function openPiece(ctx, id) {
  const { store, today } = ctx;
  const p = store.piece(id);
  if (!p) { toast('That piece is not in the list any more.'); return; }
  if (location.hash !== `#/content/${id}`) history.replaceState(null, '', `#/content/${id}`);
  const client = store.clientOf(p);
  const writer = store.writerOf(p);
  const canSchedule = ctx.can('schedule') && !p.closed && p.writing && !p.writing.closed;

  const fact = (label, value) => (value ? `<div><dt>${esc(label)}</dt><dd>${value}</dd></div>` : '');
  const stepRows = p.steps.map(s => {
    const current = !p.closed && p.steps.find(x => !x.closed)?.id === s.id;
    return `
      <li class="step${s.closed ? ' step--done' : ''}${current ? ' step--current' : ''}${s.optional ? ' step--optional' : ''}">
        <span class="step__num">${esc(s.num)}</span>
        <span class="step__main">
          <a href="${esc(safeUrl(s.url))}" target="_blank" rel="noopener noreferrer">${esc(s.team)}: ${esc(s.title)}</a>
          <span class="t-sub">${s.assignees.length ? esc(s.assignees.map(a => a.name).join(', ')) : 'Nobody assigned'}${s.due ? ` · ${s.start && s.start !== s.due ? `${esc(formatDay(s.start))} to ` : ''}${esc(formatDay(s.due))}` : ''}${s.closed && s.done ? ` · done ${esc(formatDate(s.done))}` : ''}</span>
        </span>
        <span class="step__state">${s.closed ? 'Done' : current ? 'Now' : esc(s.status)}</span>
      </li>`;
  }).join('');

  const body = `
    <div class="piece-top">${stageChip(p, { long: true })}${p.priority !== 'Normal' ? priorityTag(p.priority) : ''}${flagTags(flagsFor(p, { today }))}</div>
    <dl class="facts">
      ${fact('Client', `${esc(p.client)}${client?.guidelineUrl ? ` · ${extLink(client.guidelineUrl, 'guidelines')}` : ''}`)}
      ${fact('Content', esc([p.type, p.language, `${words(p.words)} words`].filter(Boolean).join(' · ')))}
      ${fact('AM', esc(p.am || p.requestedBy || ''))}
      ${fact('Requested', esc(formatDate(p.dateBooked)))}
      ${fact('AM preferred date', esc(formatDate(p.amPreferred)))}
      ${fact('AM latest date', esc(formatDate(p.amLatest)))}
      ${fact('Writer', esc(p.writer || (p.writing?.assignees || []).map(a => a.name).join(', ')))}
      ${fact('Writing', p.writing?.due ? esc(`${formatDate(p.writing.start || p.writing.due)} to ${formatDate(p.writing.due)}`) : '')}
      ${ctx.can('see-cost') && p.rate ? fact('Cost', `${esc(money(p.cost))} <span class="muted">(${esc(rateText(p.rate))}/word)</span>`) : ''}
      ${fact('Brief', p.briefLink ? extLink(p.briefLink, 'Open the brief') : '<span class="muted">No brief link</span>')}
      ${fact('Content', p.contentLink ? extLink(p.contentLink, 'Open the content') : '')}
      ${fact('ClickUp', `<a href="${esc(safeUrl(p.url))}" target="_blank" rel="noopener noreferrer">Open the task ${ICONS.ext}</a>`)}
    </dl>
    ${p.notes ? `<section class="d-section"><h3>Notes</h3><p class="t-wrap">${esc(p.notes)}</p></section>` : ''}
    ${canSchedule ? `<section class="d-section" id="schedule-box"><h3>${p.scheduled ? 'Change the writer or dates' : 'Schedule it'}</h3><div data-schedule></div></section>` : ''}
    <section class="d-section"><h3>Workflow in ClickUp</h3><ol class="steps">${stepRows}</ol></section>
    ${ctx.can('see-cost') ? '<section class="d-section"><h3>History in Content Base</h3><div data-history><p class="muted">Loading…</p></div></section>' : ''}`;

  const panel = openDrawer({
    title: p.title, label: [p.ref, p.client].filter(Boolean).join(' · '), body, wide: true,
    onClose: () => { if (location.hash.startsWith('#/content/')) history.replaceState(null, '', '#/content'); },
  });

  if (canSchedule) drawScheduler(ctx, panel.querySelector('[data-schedule]'), p, writer || (client?.usualWriterId ? store.writer(client.usualWriterId) : null));
  if (ctx.can('see-cost')) {
    get(`/api/pieces/${encodeURIComponent(p.id)}/history`).then(({ history }) => {
      const box = panel.querySelector('[data-history]');
      if (!box) return;
      box.innerHTML = history.length ? `<ul class="log">${history.map(h => `<li><span class="log__when">${esc(formatStamp(h.at))}, ${esc(h.by)}</span> ${esc(h.action)}${h.note ? `: ${esc(h.note)}` : ''}</li>`).join('')}</ul>` : '<p class="muted">Nothing changed through Content Base yet. Changes made in ClickUp show there.</p>';
    }).catch(() => {});
  }
}

// ---- Scheduling -------------------------------------------------------------------------------------

function drawScheduler(ctx, box, piece, initialWriter) {
  const { store, today } = ctx;
  const client = store.clientOf(piece);
  const writers = store.writers.filter(w => w.active);
  const label = w => {
    const tags = [];
    if (client?.usualWriterId === w.id) tags.push('usual writer');
    if (client?.backupWriterId === w.id) tags.push('backup');
    if (piece.language && w.languages?.length && !w.languages.includes(piece.language)) tags.push(`no ${piece.language}`);
    if (!w.clickupUserId) tags.push('no ClickUp account linked');
    return `${w.name}${tags.length ? ` (${tags.join(', ')})` : ''}`;
  };
  let writerId = initialWriter?.id ? String(initialWriter.id) : '';
  let due = piece.scheduled ? piece.writing.due : '';
  let start = piece.scheduled ? piece.writing.start : '';
  let touched = false;

  box.innerHTML = `
    <form class="form-grid form-grid--tight" novalidate>
      <label class="field field--wide"><span class="field__label">Writer</span>
        <select name="writerId">${options(writers.map(w => ({ value: String(w.id), label: label(w) })), writerId, { blank: 'Choose a writer' })}</select></label>
      <div class="field--wide" data-cal></div>
      <label class="field"><span class="field__label">Start writing</span><input type="date" name="start" value="${esc(start)}"></label>
      <label class="field"><span class="field__label">Writer due date</span><input type="date" name="due" value="${esc(due)}"></label>
      <div class="field--wide" data-plan aria-live="polite"></div>
      ${piece.scheduled ? '' : '<label class="check field--wide"><input type="checkbox" name="closeReview" checked> I checked the brief: close the content team review step in ClickUp</label>'}
      <p class="form-error field--wide" role="alert" hidden></p>
      <div class="form-actions field--wide"><button class="btn btn--primary" type="submit">${piece.scheduled ? 'Save changes to ClickUp' : 'Schedule in ClickUp'}</button></div>
      <p class="field__hint field--wide">Saving assigns the writing step to the writer, dates every later step from the writer’s due date, gives each step to its team, and fills in Content Writer and the cost on the task. ClickUp notifies everyone.</p>
    </form>`;

  const form = box.querySelector('form');
  const cal = box.querySelector('[data-cal]');
  const planBox = box.querySelector('[data-plan]');
  const error = box.querySelector('.form-error');
  let lastPlan = null;

  const calendar = w => {
    const plan = store.planFor(w, { except: piece.id });
    const daysOut = [];
    for (let d = today; daysOut.length < 15; d = addDays(d, 1)) {
      const wd = new Date(d + 'T00:00:00Z').getUTCDay();
      if (wd === 0 || wd === 6) continue;
      daysOut.push(d);
    }
    return `
      <p class="field__label">${esc(w.name)}’s next three weeks</p>
      <div class="mini-cal">${daysOut.map(d => {
        const off = store.timeoff.find(t => t.writerId === w.id && d >= t.from && d <= t.to);
        const hol = store.holidays.find(h => h.date === d);
        const cap = dayCapacity(w, d, { timeOff: store.timeoff, holidays: store.holidays });
        const used = plan.days[d]?.used || 0;
        const chosen = lastPlan?.days?.find(x => x.date === d)?.words || 0;
        const cls = off || hol ? 'off' : !cap ? 'none' : used >= cap ? 'full' : used ? 'part' : 'free';
        const text = off ? off.reason : hol ? 'Holiday' : !cap ? 'No hours' : `${words(cap - used)} free`;
        return `<button type="button" class="mini-cal__day mini-cal__day--${cls}${d === due ? ' is-chosen' : ''}" data-day="${d}" title="${esc(`${formatDay(d)}: ${off ? off.reason : hol ? hol.name : `${words(used)} of ${words(cap)} words booked`}`)}">
          <span>${esc(formatDay(d))}</span><strong>${esc(text)}</strong>${chosen ? `<em>+${words(chosen)}</em>` : ''}</button>`;
      }).join('')}</div>
      <p class="field__hint">Click a day to make it the due date. Weekends, holidays and time off have no hours.</p>`;
  };

  const update = () => {
    const w = store.writer(writerId);
    if (!w) { cal.innerHTML = ''; planBox.innerHTML = '<p class="muted">Choose a writer to see their calendar and the earliest date.</p>'; return; }
    const open = store.openPiecesOf(w, { except: piece.id });
    const newPiece = { words: piece.words, priority: piece.priority, dateBooked: piece.dateBooked };
    const suggestion = suggestDueDate({ writer: w, openPieces: open, newPiece, timeOff: store.timeoff, holidays: store.holidays, today, startNextDay: store.settings.startNextWorkingDay !== false });
    if (!touched && !piece.scheduled && suggestion.due) {
      due = suggestion.due;
      start = suggestion.days[0]?.date || due;
      form.elements.due.value = due;
      form.elements.start.value = start;
    }
    lastPlan = due ? planChoice({ writer: w, openPieces: open, newPiece, chosenDue: due, timeOff: store.timeoff, holidays: store.holidays, today, startNextDay: store.settings.startNextWorkingDay !== false }) : null;
    if (touched && lastPlan && !form.elements.start.dataset.touched) {
      start = lastPlan.start;
      form.elements.start.value = start;
    }
    cal.innerHTML = calendar(w);

    const titles = Object.fromEntries(open.map(x => [x.id, `${x.title} (${x.client})`]));
    const notes = [];
    if (!w.clickupUserId) notes.push(`<p class="warn">${esc(w.name)} has no ClickUp account linked (Writers page), so the writing step cannot be assigned yet.</p>`);
    if (!Object.values(w.capacity || {}).some(n => n > 0)) notes.push(`<p class="warn">${esc(w.name)} has no daily word limits yet, so no date can be worked out. Set them on the Writers page.</p>`);
    if (suggestion.due) notes.push(`<p>Earliest realistic date: <strong>${esc(formatDay(suggestion.due))}/${esc(suggestion.due.slice(0, 4))}</strong> (${esc(relativeDay(suggestion.due, today))})${due && due !== suggestion.due ? ` <button type="button" class="linkish" data-act="use-suggested">Use it</button>` : ''}</p>`);
    if (due && piece.amLatest && due > piece.amLatest) notes.push(`<p class="warn">This is after the AM’s latest date, ${esc(formatDate(piece.amLatest))}.${client?.backupWriterId && String(client.backupWriterId) !== writerId ? ` <button type="button" class="linkish" data-act="backup">Try the backup writer</button>` : ''}</p>`);
    else if (due && piece.amPreferred && due > piece.amPreferred) notes.push(`<p class="note">This is after the AM’s preferred date, ${esc(formatDate(piece.amPreferred))}.</p>`);
    if (lastPlan && !lastPlan.fits) notes.push(`<p class="warn">${words(piece.words)} words don’t fit into ${esc(w.name)}’s free time by ${esc(formatDate(due))}, even after moving later work. Choose a later date or another writer.</p>`);
    if (lastPlan?.moved.length) {
      notes.push(`
        <div class="note"><p>${esc(formatDate(due))} is already booked up, so ${lastPlan.moved.length === 1 ? 'this piece moves' : `these ${lastPlan.moved.length} pieces move`} later:</p>
          <ul>${lastPlan.moved.map(m => `<li>${esc(titles[m.id] || m.id)}: ${esc(formatDay(m.from))} to <strong>${esc(formatDay(m.to))}</strong></li>`).join('')}</ul>
          <label class="check"><input type="checkbox" name="applyMoves" checked> Move their dates in ClickUp too (their writer and AM are notified)</label>
        </div>`);
    }
    planBox.innerHTML = notes.join('');
  };

  form.addEventListener('change', e => {
    const t = e.target;
    if (t.name === 'writerId') { writerId = t.value; if (!piece.scheduled) touched = false; }
    if (t.name === 'due') { due = t.value; touched = true; }
    if (t.name === 'start') { start = t.value; t.dataset.touched = '1'; }
    if (t.name !== 'applyMoves' && t.name !== 'closeReview') update();
  });
  on(box, 'click', '[data-day]', (event, btn) => {
    due = btn.dataset.day;
    touched = true;
    form.elements.due.value = due;
    update();
  });
  on(box, 'click', '[data-act="use-suggested"]', () => { touched = false; delete form.elements.start.dataset.touched; due = ''; update(); });
  on(box, 'click', '[data-act="backup"]', () => { writerId = String(client.backupWriterId); form.elements.writerId.value = writerId; touched = false; update(); });

  form.addEventListener('submit', async event => {
    event.preventDefault();
    const problems = [];
    const w = store.writer(writerId);
    if (!w) problems.push('Choose a writer.');
    if (!form.elements.due.value) problems.push('Choose the due date.');
    if (form.elements.start.value && form.elements.due.value && form.elements.start.value > form.elements.due.value) problems.push('The start date is after the due date.');
    if (problems.length) { error.textContent = problems.join(' '); error.hidden = false; return; }
    error.hidden = true;
    const applyMoves = form.elements.applyMoves ? form.elements.applyMoves.checked : false;
    const moves = applyMoves && lastPlan ? lastPlan.moved.map(m => ({ taskId: m.id, due: m.to, start: lastPlan.plan.pieces[m.id]?.days?.[0]?.date || m.to })) : [];
    const btn = form.querySelector('button[type="submit"]');
    btn.disabled = true;
    btn.textContent = 'Saving to ClickUp…';
    try {
      const { job } = await post('/api/schedule', {
        taskId: piece.id, writerId: w.id, start: form.elements.start.value || form.elements.due.value, due: form.elements.due.value,
        closeReview: form.elements.closeReview ? form.elements.closeReview.checked : false, moves,
      });
      const done = await waitForJob(job.id, j => { btn.textContent = `Saving to ClickUp… (${j.progress?.done || 0} changes)`; });
      if (done.status === 'done') {
        toast(`${piece.title}: scheduled with ${w.name}, due ${formatDate(form.elements.due.value)}.`);
        (done.warnings || []).forEach(x => toast(x));
        closeDrawer({ silent: true });
        await ctx.reload();
      } else {
        error.textContent = done.status === 'failed' ? `ClickUp: ${done.error} Saved steps are kept; press the button again to finish.` : 'Still working in the background. Refresh in a minute.';
        error.hidden = false;
        btn.disabled = false;
        btn.textContent = 'Try again';
        if (done.status === 'failed') {
          btn.onclick = async ev => {
            ev.preventDefault();
            btn.disabled = true;
            await post(`/api/jobs/${done.id}/retry`).catch(e => toast(e.message));
            const again = await waitForJob(done.id);
            if (again.status === 'done') { closeDrawer({ silent: true }); await ctx.reload(); } else { error.textContent = again.error; btn.disabled = false; }
          };
        }
      }
    } catch (e) {
      error.textContent = e.problems?.length ? e.problems.join(' ') : e.message;
      error.hidden = false;
      btn.disabled = false;
      btn.textContent = piece.scheduled ? 'Save changes to ClickUp' : 'Schedule in ClickUp';
    }
  });

  update();
}

