// Everything the page knows, loaded in one call from the server (GET /api/state), plus
// lookups the screens share. Pieces come from ClickUp; the rest is the app's own data.

import { get } from './api.js';
import { planWriter } from './schedule.js';
import { isWriting } from './ui.js';

const lower = s => String(s || '').trim().toLowerCase();

export function createStore() {
  let s = null;
  let maps = {};

  const index = () => {
    const byId = list => new Map((list || []).map(x => [x.id, x]));
    maps = {
      writers: byId(s.writers),
      clients: byId(s.clients),
      users: byId(s.users),
      pieces: byId(s.pieces),
      writerByName: new Map((s.writers || []).map(w => [lower(w.optionName || w.name), w])),
      writerByUser: new Map((s.writers || []).filter(w => w.clickupUserId).map(w => [w.clickupUserId, w])),
      clientByName: new Map((s.clients || []).map(c => [lower(c.optionName || c.name), c])),
    };
  };

  const store = {
    async load() {
      s = await get('/api/state');
      index();
      return s;
    },

    get loaded() { return Boolean(s); },
    get me() { return s.me; },
    get today() { return s.today; },
    get appName() { return s.appName || 'Content Base'; },
    get clickup() { return s.clickup; },
    get options() { return s.options; },
    get steps() { return s.steps || []; },
    get settings() { return s.settings || {}; },
    get pieces() { return s.pieces || []; },
    get writers() { return s.writers || []; },
    get clients() { return s.clients || []; },
    get users() { return s.users || []; },
    get timeoff() { return s.timeoff || []; },
    get holidays() { return s.holidays || []; },
    get jobs() { return s.jobs || []; },

    piece: id => maps.pieces.get(id) || null,
    writer: id => maps.writers.get(Number(id)) || null,
    client: id => maps.clients.get(Number(id)) || null,
    user: id => maps.users.get(Number(id)) || null,
    ams: () => (s.users || []).filter(u => u.role === 'am' && u.active),

    // The writer record behind a piece: the Content Writer field first, then the person
    // assigned to the writing step.
    writerOf(piece) {
      return maps.writerByName.get(lower(piece.writer))
        || (piece.writing?.assignees || []).map(a => maps.writerByUser.get(a.id)).find(Boolean)
        || null;
    },
    clientOf: piece => maps.clientByName.get(lower(piece.client)) || null,

    // The writer's booked pieces as the scheduler sees them: each keeps its ClickUp due date.
    openPiecesOf(writer, { except } = {}) {
      return (s.pieces || [])
        .filter(p => p.id !== except && isWriting(p) && store.writerOf(p)?.id === writer.id)
        .map(p => ({ id: p.id, title: p.title, client: p.client, words: p.words, priority: p.priority, dateBooked: p.dateBooked, dueDate: p.writing.due, startDate: p.writing.start, pinned: true }));
    },

    planFor(writer, { except } = {}) {
      return planWriter({ writer, pieces: store.openPiecesOf(writer, { except }), timeOff: store.timeoffAsPlan(), holidays: s.holidays || [], start: s.today });
    },

    timeoffAsPlan: () => (s.timeoff || []).map(t => ({ ...t, writerId: t.writerId })),
  };
  return store;
}
