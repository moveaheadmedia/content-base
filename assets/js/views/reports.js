// Reports: words requested each month, what each writer delivered (on time or late, and
// what it cost), and the totals per client and per AM. Everything comes from the ClickUp list.

import { addMonths, monthKey, monthLabel } from '../dates.js';
import { esc, money, on, words } from '../ui.js';

let month = '';

const sum = (list, f) => list.reduce((s, x) => s + (Number(f(x)) || 0), 0);
const pct = (a, b) => (b ? `${Math.round((a / b) * 100)}%` : '—');

export function renderReports(ctx) {
  const { el, store, today } = ctx;
  if (!month) month = monthKey(today);
  const seeCost = ctx.can('see-cost');
  const pieces = store.pieces;

  ctx.setHeader({
    title: 'Reports',
    subtitle: 'Words requested and delivered, per month, writer, client and AM.',
    actions: '<button type="button" class="btn" data-act="csv">Download all pieces (CSV)</button>',
  });

  // ---- 12 months of requests -------------------------------------------------------------------
  const months = Array.from({ length: 12 }, (_, i) => addMonths(monthKey(today), -11 + i));
  const byMonth = months.map(m => {
    const req = pieces.filter(p => monthKey(p.dateBooked) === m);
    const del = pieces.filter(p => monthKey(p.writing?.done) === m);
    return { m, req: req.length, reqWords: sum(req, p => p.words), del: del.length, delWords: sum(del, p => p.words), cost: sum(del, p => p.cost) };
  });
  const maxWords = Math.max(1, ...byMonth.map(r => Math.max(r.reqWords, r.delWords)));

  // ---- the chosen month ---------------------------------------------------------------------------
  const requested = pieces.filter(p => monthKey(p.dateBooked) === month);
  const delivered = pieces.filter(p => monthKey(p.writing?.done) === month);
  const onTime = p => p.writing?.due && p.writing.done <= p.writing.due;
  const approved = pieces.filter(p => p.closed && monthKey(p.dateDone) === month);

  const writerRows = store.writers.map(w => {
    const mine = delivered.filter(p => store.writerOf(p)?.id === w.id);
    const booked = pieces.filter(p => store.writerOf(p)?.id === w.id && p.writing?.due && monthKey(p.writing.due) === month);
    const late = mine.filter(p => !onTime(p));
    return { w, n: mine.length, words: sum(mine, p => p.words), onTime: mine.length - late.length, late: late.length, cost: sum(mine, p => p.cost), booked: booked.length, bookedWords: sum(booked, p => p.words) };
  }).filter(r => r.n || r.booked).sort((a, b) => b.words - a.words || b.bookedWords - a.bookedWords);

  const group = (list, key) => {
    const map = new Map();
    for (const p of list) {
      const k = key(p) || '(not set)';
      const r = map.get(k) || { k, n: 0, words: 0, cost: 0 };
      r.n++; r.words += Number(p.words) || 0; r.cost += Number(p.cost) || 0;
      map.set(k, r);
    }
    return [...map.values()].sort((a, b) => b.words - a.words);
  };
  const clientRows = group(requested, p => p.client);
  const amRows = group(requested, p => p.am || p.requestedBy);
  const typeRows = group(requested, p => [p.type, p.language].filter(Boolean).join(' · '));

  const strip = [
    ['Requested', `${requested.length}`, `${words(sum(requested, p => p.words))} words`],
    ['Delivered by writers', `${delivered.length}`, `${words(sum(delivered, p => p.words))} words`],
    ['On time', pct(delivered.filter(onTime).length, delivered.length), `${delivered.filter(onTime).length} of ${delivered.length}`],
    ['Finished (approved)', `${approved.length}`, `${words(sum(approved, p => p.words))} words`],
    ...(seeCost ? [['Writer cost', money(sum(delivered, p => p.cost)), 'for delivered pieces']] : []),
  ];

  const table = (head, rows, empty) => (rows.length ? `
    <div class="table-scroll"><table class="table table--compact"><thead><tr>${head.map(h => `<th${h.num ? ' class="num"' : ''}>${esc(h.label)}</th>`).join('')}</tr></thead>
    <tbody>${rows.join('')}</tbody></table></div>` : `<p class="empty">${esc(empty)}</p>`);

  el.innerHTML = `
    <section class="panel">
      <div class="panel__head">
        <h2>Last 12 months</h2>
        <p class="muted">Words requested (by request date) and delivered by writers (by the day the writing step was completed).</p>
      </div>
      <div class="bars" role="table" aria-label="Words per month">
        ${byMonth.map(r => `
          <button type="button" class="bars__col${r.m === month ? ' is-chosen' : ''}" data-month="${r.m}" title="${esc(monthLabel(r.m))}: ${words(r.reqWords)} words requested, ${words(r.delWords)} delivered">
            <span class="bars__pair">
              <span class="bars__bar bars__bar--req" style="height:${Math.round((r.reqWords / maxWords) * 100)}%"></span>
              <span class="bars__bar bars__bar--del" style="height:${Math.round((r.delWords / maxWords) * 100)}%"></span>
            </span>
            <span class="bars__label">${esc(monthLabel(r.m).slice(0, 3))}</span>
          </button>`).join('')}
      </div>
      <ul class="legend"><li><span class="key key--req"></span>Requested</li><li><span class="key key--del"></span>Delivered</li><li>Click a month to see its details below.</li></ul>
    </section>

    <section class="panel">
      <div class="panel__head">
        <h2>${esc(monthLabel(month))}</h2>
        <div class="seg" role="group" aria-label="Change month">
          <button type="button" data-step="-1">‹ Previous</button>
          <button type="button" data-step="0">This month</button>
          <button type="button" data-step="1">Next ›</button>
        </div>
      </div>
      <div class="strip strip--static">${strip.map(([l, n, sub]) => `<div class="strip__item"><span class="strip__num">${esc(n)}</span><span class="strip__label">${esc(l)}</span><span class="muted">${esc(sub)}</span></div>`).join('')}</div>
    </section>

    <section class="panel table-panel">
      <div class="panel__head"><h2>Writers in ${esc(monthLabel(month))}</h2></div>
      ${table([{ label: 'Writer' }, { label: 'Delivered', num: true }, { label: 'Words delivered', num: true }, { label: 'On time', num: true }, { label: 'Late', num: true }, ...(seeCost ? [{ label: 'Cost', num: true }] : []), { label: 'Due this month', num: true }, { label: 'Words due', num: true }],
        writerRows.map(r => `<tr><td><a href="#/content?writer=${esc(r.w.id)}">${esc(r.w.name)}</a></td><td class="num">${r.n}</td><td class="num">${words(r.words)}</td><td class="num">${r.onTime} <span class="muted">${pct(r.onTime, r.n)}</span></td><td class="num">${r.late ? `<span class="flag flag--overdue">${r.late}</span>` : '0'}</td>${seeCost ? `<td class="num">${esc(money(r.cost))}</td>` : ''}<td class="num">${r.booked}</td><td class="num">${words(r.bookedWords)}</td></tr>`),
        'No writer delivered or had work due this month.')}
    </section>

    <div class="dash-cols">
      <section class="panel table-panel">
        <div class="panel__head"><h2>Requested per client</h2></div>
        ${table([{ label: 'Client' }, { label: 'Pieces', num: true }, { label: 'Words', num: true }], clientRows.map(r => `<tr><td>${esc(r.k)}</td><td class="num">${r.n}</td><td class="num">${words(r.words)}</td></tr>`), 'Nothing requested this month.')}
      </section>
      <section class="panel table-panel">
        <div class="panel__head"><h2>Requested per AM</h2></div>
        ${table([{ label: 'AM' }, { label: 'Pieces', num: true }, { label: 'Words', num: true }], amRows.map(r => `<tr><td>${esc(r.k)}</td><td class="num">${r.n}</td><td class="num">${words(r.words)}</td></tr>`), 'Nothing requested this month.')}
        <div class="panel__head"><h2>Requested per type and language</h2></div>
        ${table([{ label: 'Type · language' }, { label: 'Pieces', num: true }, { label: 'Words', num: true }], typeRows.map(r => `<tr><td>${esc(r.k)}</td><td class="num">${r.n}</td><td class="num">${words(r.words)}</td></tr>`), 'Nothing requested this month.')}
      </section>
    </div>`;

  on(el, 'click', '[data-month]', (event, btn) => { month = btn.dataset.month; ctx.refresh(); });
  on(el, 'click', '[data-step]', (event, btn) => {
    const n = Number(btn.dataset.step);
    month = n === 0 ? monthKey(today) : addMonths(month, n);
    ctx.refresh();
  });
  document.querySelector('[data-act="csv"]')?.addEventListener('click', () => downloadCsv(ctx));
}

function downloadCsv(ctx) {
  const { store } = ctx;
  const seeCost = ctx.can('see-cost');
  const cols = [
    ['Ref', p => p.ref], ['Title', p => p.title], ['Client', p => p.client], ['Type', p => p.type], ['Language', p => p.language],
    ['Words', p => p.words], ['Priority', p => p.priority], ['AM', p => p.am || p.requestedBy], ['Writer', p => p.writer],
    ['Stage', p => p.stage.label], ['ClickUp status', p => p.status], ['Requested', p => p.dateBooked], ['AM preferred', p => p.amPreferred],
    ['AM latest', p => p.amLatest], ['Writing start', p => p.writing?.start], ['Writer due', p => p.writing?.due], ['Writer delivered', p => p.writing?.done],
    ['Finished', p => (p.closed ? p.dateDone : '')], ...(seeCost ? [['Rate', p => p.rate], ['Cost', p => p.cost]] : []), ['Brief', p => p.briefLink], ['ClickUp', p => p.url],
  ];
  const cell = v => {
    let s = String(v ?? '');
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // keep spreadsheets from running it as a formula
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [cols.map(c => c[0]).join(','), ...store.pieces.map(p => cols.map(([, f]) => cell(f(p))).join(','))];
  const blob = new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `content-base-pieces-${store.today}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

