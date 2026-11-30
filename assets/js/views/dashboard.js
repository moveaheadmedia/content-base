// Dashboard: new requests to schedule, each writer's week, what is late, and what is due next.

import { post } from '../api.js';
import { addDays, formatDate, formatDay, relativeDay, weekDates } from '../dates.js';
import { dayCapacity, PRIORITY_RANK } from '../schedule.js';
import { esc, flagsFor, flagTags, ICONS, isWriting, on, priorityTag, QUICK, stageChip, thisWeek, toast, words } from '../ui.js';

let weekOffset = 0;

export function renderDashboard(ctx) {
  const { store, today, el } = ctx;
  const pieces = store.pieces;
  const timeOff = store.timeoff;
  const holidays = store.holidays;
  const writers = store.writers.filter(w => w.active || pieces.some(p => isWriting(p) && store.writerOf(p)?.id === w.id));

  const { start: weekStart } = thisWeek(today);
  const days = weekDates(addDays(weekStart, 7 * weekOffset));
  const range = `${formatDate(days[0]).slice(0, 5)} to ${formatDate(days[4])}`;
  const weekName = { '-1': 'Last week', 0: 'This week', 1: 'Next week' }[weekOffset] || `Week of ${formatDate(days[0])}`;
  const allPast = days[4] < today;
  const somePast = days[0] < today;

  ctx.setHeader({
    title: 'Dashboard',
    subtitle: `Today is ${formatDay(today)}/${today.slice(0, 4)}`,
    actions: ctx.can('request') ? `<a class="btn btn--primary" href="#/request">${ICONS.request}<span>Request content</span></a>` : '',
  });

  // ---- Attention strip ----------------------------------------------------
  const strip = ['new', 'overdue', 'week', 'review', 'revisions', 'urgent'].map(key => {
    const n = pieces.filter(p => QUICK[key].test(p, { today })).length;
    const alert = n > 0 && (key === 'overdue' || key === 'urgent' || key === 'new');
    return `
      <a class="strip__item${alert ? ' is-alert' : ''}" href="#/content?quick=${key}">
        <span class="strip__num">${n}</span>
        <span class="strip__label">${esc(QUICK[key].label)}</span>
      </a>`;
  }).join('');

  // ---- Writer week ----------------------------------------------------------
  const rows = writers.map(w => {
    const plan = store.planFor(w);
    const mine = pieces.filter(p => store.writerOf(p)?.id === w.id);
    let used = 0, cap = 0, delivered = 0;
    const cells = days.map(d => {
      const holiday = holidays.find(h => h.date === d);
      const off = timeOff.find(t => t.writerId === w.id && d >= t.from && d <= t.to);
      if (holiday || off) {
        return `<div class="cell cell--off${d < today ? ' cell--past' : ''}" role="cell"><span class="cell__tag">${esc(holiday ? holiday.name : off.reason)}</span></div>`;
      }
      if (d < today) {
        const that = mine.filter(p => p.writing?.done === d);
        const n = that.reduce((sum, p) => sum + (Number(p.words) || 0), 0);
        const late = that.filter(p => p.writing.due && p.writing.done > p.writing.due).length;
        delivered += n;
        if (!n) return '<div class="cell cell--past" role="cell"><span class="cell__num">No delivery</span></div>';
        return `
          <div class="cell cell--past cell--done" role="cell" title="${esc(that.map(p => p.title).join(', '))}">
            <span class="cell__num"><strong>${words(n)}</strong> delivered</span>
            ${late ? `<span class="flag flag--overdue">${late} late</span>` : ''}
          </div>`;
      }
      const capacity = dayCapacity(w, d, { timeOff, holidays });
      if (!capacity) return '<div class="cell cell--none" role="cell"><span class="cell__num">No hours</span></div>';
      const booked = plan.days[d]?.used || 0;
      used += booked;
      cap += capacity;
      const pct = Math.round((booked / capacity) * 100);
      const state = booked >= capacity ? ' cell--full' : booked === 0 ? ' cell--free' : '';
      return `
        <div class="cell${state}" role="cell" title="${words(booked)} of ${words(capacity)} words booked">
          <span class="meter" aria-hidden="true"><span style="width:${pct}%"></span></span>
          <span class="cell__num">${booked === 0 ? 'Free' : `${words(booked)} / ${words(capacity)}`}</span>
        </div>`;
    }).join('');
    const over = Object.values(plan.pieces).filter(x => !x.fits).length;
    return `
      <div class="board__row" role="row">
        <div class="board__writer" role="rowheader">
          <a href="#/content?writer=${esc(w.id)}">${esc(w.name)}</a>${w.active ? '' : '<span class="flag flag--risk">Inactive</span>'}
          <span>${esc(w.type)}${w.languages?.length ? `, ${esc(w.languages.join(', '))}` : ''}</span>
          ${over ? `<span class="flag flag--overdue" title="Booked pieces don’t fit the daily limits and time off">${over} over capacity</span>` : ''}
        </div>
        ${cells}
        <div class="board__total" role="cell">
          ${allPast ? '' : cap ? `<span class="board__plan">${words(used)} <span>/ ${words(cap)}</span></span>` : '<span class="board__done">No time left</span>'}
          ${allPast ? `<span class="board__plan">${words(delivered)} delivered</span>` : somePast && delivered ? `<span class="board__done">${words(delivered)} delivered</span>` : ''}
        </div>
      </div>`;
  }).join('');

  const head = days.map(d => `
    <div class="board__day${d === today ? ' is-today' : ''}" role="columnheader">
      ${esc(formatDay(d))}${d === today ? '<span>Today</span>' : ''}
    </div>`).join('');

  // ---- To schedule ---------------------------------------------------------
  const toSchedule = pieces.filter(p => p.stage.key === 'new')
    .sort((a, b) => (PRIORITY_RANK[a.priority] ?? 2) - (PRIORITY_RANK[b.priority] ?? 2) || (a.amPreferred || '9').localeCompare(b.amPreferred || '9') || (a.dateBooked || '').localeCompare(b.dateBooked || ''));
  const newList = toSchedule.length ? toSchedule.slice(0, 10).map(p => `
    <li>
      <a class="item" href="#/content/${esc(p.id)}">
        <span class="item__main">
          <span class="item__title">${esc(p.title)}</span>
          <span class="item__sub">${esc(p.client)}, ${words(p.words)} words, from ${esc(p.am || p.requestedBy || 'AM')}${p.amPreferred ? `, wanted ${esc(formatDate(p.amPreferred))}` : ''}</span>
        </span>
        <span class="item__tags">${p.priority !== 'Normal' ? priorityTag(p.priority) : ''}${flagTags(flagsFor(p, { today }))}</span>
      </a>
    </li>`).join('') : '<li class="empty-line">No new requests waiting.</li>';

  // ---- Late or at risk -------------------------------------------------------
  const severity = { overdue: 0, past: 1, risk: 2 };
  const flagged = pieces.filter(p => p.stage.key !== 'new')
    .map(p => ({ p, flags: flagsFor(p, { today }) }))
    .filter(x => x.flags.length)
    .sort((a, b) => severity[a.flags[0].kind] - severity[b.flags[0].kind]);
  const lateList = flagged.length ? flagged.slice(0, 8).map(({ p, flags }) => `
    <li>
      <a class="item" href="#/content/${esc(p.id)}">
        <span class="item__main">
          <span class="item__title">${esc(p.title)}</span>
          <span class="item__sub">${esc(p.client)}, ${esc(p.writer || 'no writer')}${p.writing?.due ? `, writer due ${esc(formatDate(p.writing.due))}` : ''}</span>
        </span>
        <span class="item__tags">${flagTags(flags)}${stageChip(p)}</span>
      </a>
    </li>`).join('') : '<li class="empty-line">Nothing is late or at risk.</li>';

  // ---- Due next ---------------------------------------------------------------
  const next = pieces.filter(p => isWriting(p) && p.writing.due >= today)
    .sort((a, b) => a.writing.due.localeCompare(b.writing.due) || (PRIORITY_RANK[a.priority] ?? 2) - (PRIORITY_RANK[b.priority] ?? 2))
    .slice(0, 7);
  const dueNext = next.length ? next.map(p => `
    <li>
      <a class="item" href="#/content/${esc(p.id)}">
        <span class="item__date"><strong>${esc(formatDay(p.writing.due))}</strong><span>${esc(relativeDay(p.writing.due, today))}</span></span>
        <span class="item__main">
          <span class="item__title">${esc(p.title)}</span>
          <span class="item__sub">${esc(p.writer)}, ${words(p.words)} words</span>
        </span>
        <span class="item__tags">${p.priority !== 'Normal' ? priorityTag(p.priority) : ''}</span>
      </a>
    </li>`).join('') : '<li class="empty-line">Nothing is due from writers in the coming days.</li>';

  const failed = store.jobs.filter(j => j.status === 'failed');

  el.innerHTML = `
    ${failed.length && ctx.can('manage') ? `
      <section class="panel note--page warn" role="alert">
        <p><strong>${failed.length} ClickUp ${failed.length === 1 ? 'job' : 'jobs'} failed.</strong> ${failed.slice(0, 3).map(j => `${esc(j.type === 'request' ? `Request “${j.payload.title}”` : 'Scheduling')}: ${esc(j.error)} <button class="linkish" type="button" data-retry="${esc(j.id)}">Try again</button>`).join('<br>')}</p>
      </section>` : ''}
    <section class="strip" aria-label="Counts that need attention">${strip}</section>

    <div class="dash-cols">
      <section class="panel" aria-labelledby="new-title">
        <div class="panel__head"><h2 id="new-title">New requests to schedule (${toSchedule.length})</h2></div>
        <ul class="items">${newList}</ul>
      </section>
      <section class="panel" aria-labelledby="decide-title">
        <div class="panel__head"><h2 id="decide-title">Late or at risk</h2></div>
        <ul class="items">${lateList}</ul>
      </section>
    </div>

    <section class="panel board-panel" aria-labelledby="board-title">
      <div class="panel__head">
        <div>
          <h2 id="board-title">Writer week: ${esc(weekName)} <span class="board__range">${esc(range)}</span></h2>
          <p>${allPast ? 'What each writer delivered, day by day.' : 'Words booked for each writer against their daily limit, from the writing dates in ClickUp. Past days show what was delivered.'}</p>
        </div>
        <div class="seg" role="group" aria-label="Choose a week">
          <button type="button" data-week="prev" aria-label="Previous week">‹ Previous</button>
          <button type="button" data-week="now" aria-pressed="${weekOffset === 0}">This week</button>
          <button type="button" data-week="next" aria-label="Next week">Next ›</button>
        </div>
      </div>
      ${writers.length ? `
      <div class="board-scroll">
        <div class="board" role="table" aria-label="Writer week, ${esc(formatDate(days[0]))} to ${esc(formatDate(days[4]))}">
          <div class="board__row board__row--head" role="row">
            <div role="columnheader"><span class="sr-only">Writer</span></div>
            ${head}
            <div class="board__total" role="columnheader">Week</div>
          </div>
          ${rows}
        </div>
      </div>
      <ul class="legend" aria-label="Key">
        ${allPast ? '' : '<li><span class="key key--part"></span>Booked words / daily limit</li><li><span class="key key--full"></span>Full</li>'}
        <li><span class="key key--off"></span>Time off or holiday</li>
        ${somePast ? '<li><span class="key key--done"></span>Past day: words delivered</li>' : ''}
      </ul>` : '<p class="empty">Add your writers and their daily word limits on the Writers page.</p>'}
    </section>

    <section class="panel" aria-labelledby="next-title">
      <div class="panel__head"><h2 id="next-title">Writer due next</h2></div>
      <ul class="items">${dueNext}</ul>
    </section>`;

  on(el, 'click', '[data-week]', (event, btn) => {
    const move = btn.dataset.week;
    weekOffset = move === 'now' ? 0 : weekOffset + (move === 'next' ? 1 : -1);
    ctx.refresh();
  });
  on(el, 'click', '[data-retry]', async (event, btn) => {
    btn.disabled = true;
    try {
      await post(`/api/jobs/${btn.dataset.retry}/retry`);
      toast('Trying again in the background.');
      setTimeout(() => ctx.reload(), 5000);
    } catch (e) { toast(e.message); }
  });
}
