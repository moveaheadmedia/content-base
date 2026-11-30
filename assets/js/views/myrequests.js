// My requests (AMs): what they asked for, where each piece is now, and a link to ClickUp.

import { post } from '../api.js';
import { formatDate } from '../dates.js';
import { esc, flagsFor, flagTags, ICONS, on, priorityTag, safeUrl, stageChip, toast, words } from '../ui.js';

export function renderMyRequests(ctx) {
  const { el, store, today } = ctx;
  const pieces = [...store.pieces].sort((a, b) => (b.dateBooked || '').localeCompare(a.dateBooked || ''));
  const pending = store.jobs.filter(j => j.type === 'request' && j.status !== 'done');

  ctx.setHeader({
    title: 'My requests',
    subtitle: 'Your content requests and where each one is. Comment and review in ClickUp.',
    actions: `<a class="btn btn--primary" href="#/request">${ICONS.request}<span>Request content</span></a>`,
  });

  const open = pieces.filter(p => !p.closed);
  const done = pieces.filter(p => p.closed);
  const row = p => {
    const writing = p.writing?.due ? `Writer due ${formatDate(p.writing.due)}` : 'Writer not chosen yet';
    return `
      <tr>
        <td class="t-id">${esc(p.ref || '')}</td>
        <td class="t-title"><a href="${esc(safeUrl(p.url))}" target="_blank" rel="noopener noreferrer">${esc(p.title)}</a><span class="t-sub">${esc(p.client)} · ${esc(p.type)} · ${esc(p.language)} · ${words(p.words)} words</span></td>
        <td>${stageChip(p)} ${p.priority !== 'Normal' ? priorityTag(p.priority) : ''} ${flagTags(flagsFor(p, { today }))}</td>
        <td class="t-date">${esc(p.closed ? `Done ${formatDate(p.dateDone)}` : writing)}</td>
        <td class="t-date">${esc(formatDate(p.dateBooked))}</td>
      </tr>`;
  };
  const table = (list, empty) => (list.length ? `
    <div class="table-scroll"><table class="table">
      <thead><tr><th>Ref</th><th>Piece</th><th>Where it is</th><th>Dates</th><th>Requested</th></tr></thead>
      <tbody>${list.map(row).join('')}</tbody>
    </table></div>` : `<p class="empty">${esc(empty)}</p>`);

  el.innerHTML = `
    ${pending.length ? `
      <section class="panel">
        <div class="panel__head"><h2>Being sent to ClickUp</h2></div>
        <ul class="items">${pending.map(j => `
          <li class="item"><span class="item__main"><span class="item__title">${esc(j.payload.title)}</span>
            <span class="item__sub">${j.status === 'failed' ? `Failed: ${esc(j.error)}` : 'Working on it…'}</span></span>
            ${j.status === 'failed' ? `<button class="btn btn--small" type="button" data-retry="${esc(j.id)}">Try again</button>` : ''}
          </li>`).join('')}</ul>
      </section>` : ''}
    <section class="panel table-panel">
      <div class="panel__head"><h2>In progress (${open.length})</h2></div>
      ${table(open, 'Nothing in progress. Requests you send appear here.')}
    </section>
    <section class="panel table-panel">
      <div class="panel__head"><h2>Finished (${done.length})</h2></div>
      ${table(done.slice(0, 50), 'Nothing finished yet.')}
    </section>`;

  on(el, 'click', '[data-retry]', async (event, btn) => {
    btn.disabled = true;
    try {
      await post(`/api/jobs/${btn.dataset.retry}/retry`);
      toast('Trying again. This takes about half a minute.');
      setTimeout(() => ctx.reload(), 4000);
    } catch (e) {
      toast(e.message);
      btn.disabled = false;
    }
  });
}
