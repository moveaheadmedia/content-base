// Content Base service: keeps a local copy of the ClickUp list, turns it into pieces, and
// runs the ClickUp work (new requests, scheduling) as resumable background jobs.

import { addDays, weekday, WEEKDAY_KEYS } from '../assets/js/dates.js';
import { createClickUp } from './clickup.js';
import { buildPieces, CREATABLE_FIELDS, FIELD_NAMES, fieldMap, optionIdByName, optionsOf, PRIORITY_IDS, REQUIRED_FIELDS } from './pieces.js';
import { addWorkingDaysSkipping, dateInTz, isISODate, msForDate, todayInTz } from './time.js';
import { chainAfterWriting, DEFAULT_STEPS, mainDescription, stepsFromTemplate, writingDescription } from './workflow.js';

const FULL_SYNC_EVERY = 30 * 60000;
const FRESH_FOR = 30000;
const META_FOR = 10 * 60000;
const MEMBERS_FOR = 60 * 60000;

export const DEFAULT_SETTINGS = {
  appName: 'Content Base',
  listId: '',
  templateTaskId: '',
  teamId: '',
  assign: { owner: [], content: [], links: [], cm: [], qc: {} },
  startNextWorkingDay: true,
};

export function createService({ db, config, clickup: injected, log = console.log }) {
  const tz = config.timezone;
  const clickup = injected || createClickUp({ token: config.clickupToken, log });

  let meta = null; // { listId, list, fields, at }
  let members = null; // { at, list }
  let pieces = [];
  let piecesKey = '';
  let lastSync = 0;
  let lastFull = 0;
  let syncError = '';
  let syncing = null;

  // ---- settings ------------------------------------------------------------------------------
  function settings() {
    const s = { ...DEFAULT_SETTINGS, ...(db.getSetting('settings', {}) || {}) };
    s.assign = { ...DEFAULT_SETTINGS.assign, ...(s.assign || {}) };
    if (!s.listId) s.listId = config.clickupListId || '';
    if (!s.templateTaskId) s.templateTaskId = config.clickupTemplateTaskId || '';
    if (!s.teamId) s.teamId = config.clickupTeamId || '';
    return s;
  }
  function saveSettings(patch) {
    const cur = { ...DEFAULT_SETTINGS, ...(db.getSetting('settings', {}) || {}) };
    const next = { ...cur, ...patch, assign: { ...DEFAULT_SETTINGS.assign, ...(cur.assign || {}), ...(patch.assign || {}) } };
    db.setSetting('settings', next);
    if (patch.listId !== undefined && patch.listId !== cur.listId) { meta = null; lastSync = 0; lastFull = 0; }
    if (patch.templateTaskId !== undefined && patch.templateTaskId !== cur.templateTaskId) db.setSetting('templateCache', null);
    return settings();
  }

  const today = () => todayInTz(tz);
  const holidaySet = () => new Set(db.holidays().map(h => h.date));

  // ---- ClickUp list, fields, members ----------------------------------------------------------
  async function listMeta({ force = false } = {}) {
    const { listId } = settings();
    if (!listId) throw new Error('No ClickUp list is set. An admin sets it under Settings, ClickUp.');
    if (!force && meta && meta.listId === listId && Date.now() - meta.at < META_FOR) return meta;
    const [list, fields] = await Promise.all([clickup.getList(listId), clickup.getFields(listId)]);
    meta = { listId, list, fields, F: fieldMap(fields), at: Date.now() };
    if (!settings().teamId && list?.space?.id) {
      // The workspace id is needed for the member list; take it from the first workspace that has the list.
      try {
        const teams = await clickup.getTeams();
        if (teams.length === 1) saveSettings({ teamId: String(teams[0].id) });
      } catch { /* member list stays empty */ }
    }
    return meta;
  }

  async function memberList({ force = false } = {}) {
    if (!force && members && Date.now() - members.at < MEMBERS_FOR) return members.list;
    const teams = await clickup.getTeams();
    const { teamId } = settings();
    const team = teams.find(t => String(t.id) === String(teamId)) || (teams.length === 1 ? teams[0] : null);
    const list = (team?.members || []).map(m => ({
      id: Number(m.user.id), name: m.user.username || m.user.email, email: m.user.email || '',
      guest: m.user.role === 4, role: m.user.role,
    })).sort((a, b) => a.name.localeCompare(b.name));
    members = { at: Date.now(), list };
    return list;
  }

  const statusNames = () => (meta?.list?.statuses || []).map(s => s.status);
  const statusOf = type => (meta?.list?.statuses || []).find(s => s.type === type)?.status;
  const openStatus = () => (statusNames().includes('booked') ? 'booked' : statusOf('open') || statusNames()[0] || 'to do');
  const closedStatus = () => statusOf('closed') || statusOf('done') || 'complete';
  const pickStatus = wanted => {
    const names = statusNames();
    const hit = names.find(n => n.toLowerCase() === String(wanted || '').toLowerCase());
    if (hit) return hit;
    return names.find(n => n.toLowerCase() === 'in progress') || null;
  };

  // ---- workflow steps (from the approved template task) --------------------------------------
  async function workflowSteps({ force = false } = {}) {
    const { templateTaskId } = settings();
    if (!templateTaskId) return { steps: DEFAULT_STEPS, source: 'built-in', fetchedAt: null };
    const cached = db.getSetting('templateCache', null);
    if (!force && cached && cached.taskId === templateTaskId && cached.steps?.length) {
      return { steps: cached.steps, source: 'template', taskId: templateTaskId, name: cached.name, fetchedAt: cached.fetchedAt };
    }
    try {
      const main = await clickup.getTask(templateTaskId, { subtasks: true });
      const subs = [];
      for (const s of main.subtasks || []) subs.push(await clickup.getTask(s.id));
      const teamField = (meta?.F?.team) || null;
      const steps = stepsFromTemplate(subs, { tz, teamField });
      if (!steps.some(s => s.kind === 'writing')) throw new Error('the template has no writing step ("NN · Writer: ...")');
      const value = { taskId: templateTaskId, name: main.name, fetchedAt: new Date().toISOString(), steps };
      db.setSetting('templateCache', value);
      return { steps, source: 'template', taskId: templateTaskId, name: main.name, fetchedAt: value.fetchedAt };
    } catch (error) {
      log(`Template ${templateTaskId} could not be read (${error.message}); using the built-in steps.`);
      if (cached?.steps?.length) return { steps: cached.steps, source: 'template', taskId: cached.taskId, name: cached.name, fetchedAt: cached.fetchedAt, warning: error.message };
      return { steps: DEFAULT_STEPS, source: 'built-in', fetchedAt: null, warning: error.message };
    }
  }

  // ---- syncing the list -----------------------------------------------------------------------
  // Adds what the app itself knows about a piece (from the request sent through the form):
  // who asked for it, and the brief link when the list has no Brief Link field.
  function rebuildPieces() {
    const requests = new Map(db.jobs({ limit: 100000 }).filter(j => j.type === 'request' && j.taskId).map(j => [j.taskId, j]));
    const names = new Map(db.users().map(u => [u.id, u.name]));
    pieces = buildPieces(db.allTasks(), { fields: meta?.fields || [], tz }).map(p => {
      const j = requests.get(p.id);
      if (!j) return p;
      return {
        ...p,
        briefLink: p.briefLink || j.payload.briefLink || '',
        requestedBy: names.get(j.userId) || '',
        requestId: j.id,
        amPreferred: p.amPreferred || j.payload.amPreferred || '',
        amLatest: p.amLatest || j.payload.amLatest || '',
      };
    });
    piecesKey = `${lastSync}`;
  }

  async function sync({ full = false } = {}) {
    if (syncing) return syncing;
    syncing = (async () => {
      const started = Date.now();
      try {
        const m = await listMeta();
        const lastList = db.getSetting('syncedListId', '');
        if (full || lastList !== m.listId || !lastFull || started - lastFull > FULL_SYNC_EVERY) {
          const tasks = await clickup.listAllTasks(m.listId);
          db.replaceTasks(tasks);
          db.setSetting('syncedListId', m.listId);
          lastFull = started;
        } else {
          const since = Math.max(0, db.maxTaskUpdated() - 5 * 60000);
          const tasks = await clickup.listAllTasks(m.listId, { updatedGt: since });
          if (tasks.length) db.putTasks(tasks);
        }
        lastSync = started;
        syncError = '';
      } catch (error) {
        syncError = error.message;
        log(`ClickUp sync failed: ${error.message}`);
        if (!meta) throw error;
      } finally {
        rebuildPieces();
        syncing = null;
      }
    })();
    return syncing;
  }

  async function fresh() {
    if (Date.now() - lastSync > FRESH_FOR) {
      try { await sync(); } catch { /* served from the local copy, with syncError set */ }
    }
    if (!pieces.length && db.allTasks().length) rebuildPieces();
    return pieces;
  }

  // Re-reads one piece straight from ClickUp (main task and its subtasks) into the local copy.
  async function refreshPiece(taskId) {
    const main = await clickup.getTask(taskId, { subtasks: true, markdown: false });
    const subs = await Promise.all((main.subtasks || []).map(s => clickup.getTask(s.id, { markdown: false })));
    db.putTasks([main, ...subs]);
    rebuildPieces();
    return pieces.find(p => p.id === taskId) || null;
  }

  // ---- people -----------------------------------------------------------------------------------
  const amName = u => (u?.amOption || u?.name || '').trim();
  function amUserForPiece(piece) {
    const n = String(piece.am || '').trim().toLowerCase();
    const users = db.users().filter(u => u.active);
    const byField = n && users.find(u => amName(u).toLowerCase() === n);
    if (byField) return byField;
    const job = db.jobs({ limit: 1000 }).find(j => j.type === 'request' && j.taskId === piece.id);
    return job ? db.userById(job.payload.amUserId || job.userId) : null;
  }
  const writerForPiece = piece => {
    const n = String(piece.writer || '').trim().toLowerCase();
    const ws = db.writers();
    return (n && ws.find(w => (w.optionName || w.name).trim().toLowerCase() === n))
      || ws.find(w => w.clickupUserId && piece.writing?.assignees.some(a => a.id === w.clickupUserId)) || null;
  };

  // Who gets each step when a piece is scheduled.
  function assigneesFor(step, { am, writer, language, date }) {
    const a = settings().assign;
    const ids = list => (list || []).map(Number).filter(Boolean);
    switch (step.role) {
      case 'am': case 'client': return am?.clickupUserId ? [am.clickupUserId] : [];
      case 'writer': return writer?.clickupUserId ? [writer.clickupUserId] : [];
      case 'links': return ids(a.links);
      case 'cm': return ids(a.cm);
      case 'qc': {
        const day = date ? WEEKDAY_KEYS[weekday(date)] : '';
        const rota = a.qc?.[language] || a.qc?.['*'] || {};
        const who = ids(rota[day]);
        return who.length ? who : ids(a.content);
      }
      case 'content': return ids(a.content);
      default: return [];
    }
  }

  // ---- jobs -----------------------------------------------------------------------------------------
  let running = false;
  const listeners = new Set();
  const onJob = fn => { listeners.add(fn); return () => listeners.delete(fn); };

  function kick() {
    if (running) return;
    running = true;
    (async () => {
      try {
        for (let job = db.nextJob(); job; job = db.nextJob()) {
          db.updateJob(job.id, { status: 'running' });
          const save = state => { job.state = state; db.updateJob(job.id, { state }); };
          try {
            const handler = { request: runRequest, schedule: runSchedule }[job.type];
            if (!handler) throw new Error(`Unknown job type ${job.type}`);
            const taskId = await handler(job, save);
            db.updateJob(job.id, { status: 'done', taskId: taskId || undefined, error: '' });
          } catch (error) {
            log(`Job ${job.id} (${job.type}) failed: ${error.message}`);
            db.updateJob(job.id, { status: 'failed', error: error.message });
          }
          for (const fn of listeners) fn(db.job(job.id));
        }
      } finally {
        running = false;
      }
    })();
  }

  function nextRef() {
    const max = pieces.reduce((m, p) => Math.max(m, Number(/^C-(\d+)$/.exec(p.ref || '')?.[1]) || 0), 0);
    const n = Math.max(max, Number(db.getSetting('refCounter', 0)) || 0) + 1;
    db.setSetting('refCounter', n);
    return `C-${String(n).padStart(4, '0')}`;
  }

  // A new request: the main task with the booking fields, one subtask per step, each step
  // waiting on the one before. The booking step is closed straight away (the form is the
  // booking) and the review step goes to the content team, which notifies them.
  async function runRequest(job, save) {
    const p = job.payload;
    const state = { ...job.state, subtasks: { ...(job.state.subtasks || {}) }, deps: { ...(job.state.deps || {}) } };
    const m = await listMeta();
    const F = m.F;
    const { steps } = await workflowSteps();
    if (!state.ref) { state.ref = nextRef(); save(state); }

    const client = db.client(p.clientId);
    if (!client) throw new Error('The client of this request no longer exists in Content Base.');
    const am = db.userById(p.amUserId);
    const clientOption = client.optionName || client.name;
    const cf = [];
    const put = (key, value) => { if (F[key] && value !== '' && value !== null && value !== undefined) cf.push({ id: F[key].id, value }); };
    put('client', optionIdByName(F.client, clientOption));
    put('type', optionIdByName(F.type, p.type));
    put('language', optionIdByName(F.language, p.language));
    put('words', Number(p.words));
    put('am', optionIdByName(F.am, amName(am)));
    put('dateBooked', msForDate(p.requestedOn));
    put('amPreferred', msForDate(p.amPreferred));
    put('amLatest', msForDate(p.amLatest));
    put('ref', state.ref);
    put('notes', p.notes);
    put('briefLink', p.briefLink);
    put('guideline', client.guidelineUrl);

    const a = settings().assign;
    const owners = (a.owner?.length ? a.owner : a.content || []).map(Number).filter(Boolean);
    const mainName = `${p.title} — ${client.name}`;
    if (!state.mainId && state.mainPending) {
      // A previous try may have created the main task before it failed: reuse it.
      const since = Date.parse(job.createdAt) - 120000;
      const found = (await clickup.listAllTasks(m.listId, { updatedGt: since })).find(t => !t.parent && t.name === mainName);
      if (found) { state.mainId = found.id; state.url = found.url; save(state); }
    }
    if (!state.mainId) {
      state.mainPending = true;
      save(state);
      const main = await clickup.createTask(m.listId, {
        name: mainName,
        markdown_description: mainDescription({
          ...p, clientName: client.name, amName: am?.name, guidelineUrl: client.guidelineUrl, requestId: `#${job.id}`, requestedOn: p.requestedOn,
        }),
        status: openStatus(),
        priority: PRIORITY_IDS[p.priority] || 3,
        assignees: owners,
        start_date: msForDate(p.requestedOn), start_date_time: false,
        due_date: msForDate(p.amPreferred || p.amLatest) || undefined, due_date_time: false,
        custom_fields: cf,
        notify_all: false,
      });
      state.mainId = main.id;
      state.url = main.url;
      save(state);
    }

    const reviewDue = settings().startNextWorkingDay ? addWorkingDaysSkipping(p.requestedOn, 1, holidaySet()) : p.requestedOn;
    if (state.subPending || state.depPending) {
      // Resuming: steps (and links between them) made before the failure are reused, not made twice.
      const main = await clickup.getTask(state.mainId, { subtasks: true, markdown: false });
      for (const sub of main.subtasks || []) {
        const st = steps.find(x => x.name === sub.name);
        if (st && !state.subtasks[st.num]) state.subtasks[st.num] = sub.id;
      }
      if (state.depPending && state.subtasks[state.depPending]) {
        const t = await clickup.getTask(state.subtasks[state.depPending], { markdown: false });
        const prev = steps[steps.findIndex(x => x.num === state.depPending) - 1];
        if (prev && (t.dependencies || []).some(d => d.task_id === t.id && d.depends_on === state.subtasks[prev.num])) state.deps[state.depPending] = true;
      }
      save(state);
    }
    for (const s of steps) {
      if (state.subtasks[s.num]) continue;
      const teamOpt = optionIdByName(F.team, s.team);
      const body = {
        name: s.name,
        parent: state.mainId,
        markdown_description: s.description,
        status: s.kind === 'booking' ? closedStatus() : openStatus(),
        priority: PRIORITY_IDS[p.priority] || 3,
        tags: s.tags || [],
        time_estimate: s.timeEstimate || undefined,
        custom_fields: teamOpt ? [{ id: F.team.id, value: teamOpt }] : [],
        notify_all: false,
      };
      if (s.kind === 'booking') Object.assign(body, { start_date: msForDate(p.requestedOn), due_date: msForDate(p.requestedOn), start_date_time: false, due_date_time: false });
      if (s.kind === 'review') Object.assign(body, { assignees: assigneesFor(s, { am }), start_date: msForDate(p.requestedOn), due_date: msForDate(reviewDue), start_date_time: false, due_date_time: false });
      state.subPending = s.num;
      save(state);
      const t = await clickup.createTask(m.listId, body);
      state.subtasks[s.num] = t.id;
      save(state);
    }

    for (let i = 1; i < steps.length; i++) {
      const s = steps[i];
      if (state.deps[s.num]) continue;
      state.depPending = s.num;
      save(state);
      await clickup.addDependency(state.subtasks[s.num], state.subtasks[steps[i - 1].num]);
      state.deps[s.num] = true;
      save(state);
    }

    db.log({ userId: job.userId, action: 'requested', entity: 'piece', entityId: state.mainId, note: `${state.ref} ${p.title} — ${client.name} (${p.words} words)` });
    await refreshPiece(state.mainId).catch(e => log(`refresh after request failed: ${e.message}`));
    return state.mainId;
  }

  // Scheduling: writer and dates on the writing step, the later steps dated from the
  // writer's due date and handed to their people, the review step closed. `moves` are other
  // pieces of the same writer pushed to a later due date by this booking.
  async function runSchedule(job, save) {
    const p = job.payload;
    const state = { ...job.state, done: { ...(job.state.done || {}) } };
    const m = await listMeta();
    const F = m.F;
    const { steps } = await workflowSteps();
    const writer = db.writer(p.writerId);
    if (!writer) throw new Error('That writer no longer exists.');
    const once = async (key, fn) => { if (state.done[key]) return; await fn(); state.done[key] = true; save(state); };

    const plan = [{ taskId: p.taskId, start: p.start, due: p.due, main: true }, ...(p.moves || []).map(x => ({ ...x, main: false }))];
    for (const item of plan) {
      const piece = (await refreshPiece(item.taskId)) || pieces.find(x => x.id === item.taskId);
      if (!piece) throw new Error(`ClickUp task ${item.taskId} was not found in the list.`);
      const am = amUserForPiece(piece);
      const wStep = piece.steps.find(s => s.role === 'writer' && !s.optional);
      if (!wStep) throw new Error(`"${piece.title}" has no writing step.`);
      const k = item.taskId;
      state.wasNew = state.wasNew || {};
      if (state.wasNew[k] === undefined) { state.wasNew[k] = piece.stage.key === 'new'; save(state); }

      if (item.main) {
        const opt = optionIdByName(F.writer, writer.optionName || writer.name);
        if (opt) await once(`${k}:writer`, () => clickup.setField(k, F.writer.id, opt));
        else state.warnings = [...new Set([...(state.warnings || []), `"${writer.optionName || writer.name}" is not an option of the Content Writer field in ClickUp, so the field was left as it was. Add the option in ClickUp.`])];
        // Always written (also 0), so a change of writer never leaves the old writer's rate and cost.
        if (F.rate) await once(`${k}:rate`, () => clickup.setField(k, F.rate.id, Number(writer.rate) || 0));
        if (F.cost) await once(`${k}:cost`, () => clickup.setField(k, F.cost.id, +((Number(writer.rate) || 0) * (piece.words || 0)).toFixed(2)));
      }

      const tmpl = steps.find(s => s.num === wStep.num) || steps.find(s => s.kind === 'writing');
      const client = db.clients().find(c => (c.optionName || c.name).toLowerCase() === String(piece.client).toLowerCase());
      await once(`${k}:writing`, () => clickup.updateTask(wStep.id, {
        start_date: msForDate(item.start || item.due), start_date_time: false,
        due_date: msForDate(item.due), due_date_time: false,
        ...(item.main ? {
          assignees: {
            add: writer.clickupUserId ? [writer.clickupUserId] : [],
            rem: wStep.assignees.map(x => x.id).filter(id => id !== writer.clickupUserId),
          },
          markdown_description: writingDescription(tmpl || { description: '' }, {
            briefLink: piece.briefLink, guidelineUrl: client?.guidelineUrl, type: piece.type, language: piece.language,
            words: piece.words, start: item.start || item.due, due: item.due,
          }),
        } : {}),
      }));

      // Later steps: dates from the chain; people only where nobody is assigned yet.
      const tmplSteps = steps.length ? steps : DEFAULT_STEPS;
      const chainSteps = piece.steps.map(s => {
        const t = tmplSteps.find(x => x.num === s.num);
        return { ...s, gap: t?.gap ?? 1, days: t?.days ?? 0, kind: s.id === wStep.id ? 'writing' : '' };
      });
      const dates = chainAfterWriting(chainSteps, item.due, { holidays: holidaySet() });
      let lastDue = item.due;
      for (const s of piece.steps) {
        const d = dates[s.num];
        if (!d) continue;
        lastDue = d.due;
        if (s.closed) continue;
        // Writer steps (the revision step) follow the writer chosen now; other steps keep anyone
        // already assigned in ClickUp and otherwise go to their team.
        const pieceWriter = item.main ? writer : (writerForPiece(piece) || writer);
        let assignees = null;
        if (s.role === 'writer' && pieceWriter.clickupUserId) {
          const writerIds = new Set(db.writers().map(x => x.clickupUserId).filter(Boolean));
          const rem = s.assignees.map(a => a.id).filter(id => writerIds.has(id) && id !== pieceWriter.clickupUserId);
          const add = s.assignees.some(a => a.id === pieceWriter.clickupUserId) ? [] : [pieceWriter.clickupUserId];
          if (add.length || rem.length) assignees = { add, rem };
        } else if (!s.assignees.length) {
          const who = assigneesFor(s, { am, writer: pieceWriter, language: piece.language, date: d.start });
          if (who.length) assignees = { add: who, rem: [] };
        }
        await once(`${k}:${s.num}`, () => clickup.updateTask(s.id, {
          start_date: msForDate(d.start), start_date_time: false, due_date: msForDate(d.due), due_date_time: false,
          ...(assignees ? { assignees } : {}),
        }));
      }

      if (item.main && p.closeReview !== false) {
        const review = piece.steps.find(s => s.id === piece.reviewStepId);
        if (review && !review.closed) await once(`${k}:review`, () => clickup.updateTask(review.id, { status: closedStatus() }));
      }

      const after = item.main ? pickStatus(tmpl?.after || afterFromDescription(tmpl?.description) || 'with writer') : null;
      await once(`${k}:main`, () => clickup.updateTask(k, {
        ...(after && !piece.closed && piece.status !== after && state.wasNew[k] ? { status: after } : {}),
        due_date: msForDate(lastDue), due_date_time: false,
      }));

      db.log({
        userId: job.userId, action: item.main ? 'scheduled' : 'moved', entity: 'piece', entityId: k,
        note: item.main ? `${writer.name}, ${item.start || item.due} to ${item.due}` : `Writer due date moved to ${item.due} (pushed by another booking)`,
      });
      await refreshPiece(k).catch(e => log(`refresh after schedule failed: ${e.message}`));
    }
    return p.taskId;
  }

  const afterFromDescription = text => /\*\*Main task status after this step:\*\*\s*([^\n]+)/i.exec(text || '')?.[1]?.trim() || '';

  // ---- requests (validated input -> job) ----------------------------------------------------------
  async function validateRequest(input, me) {
    const problems = [];
    const t = today();
    const m = await listMeta().catch(() => null);
    const F = m?.F || {};
    const client = db.client(Number(input.clientId));
    if (!client || !client.active) problems.push('Choose a client.');
    const title = String(input.title || '').trim().replace(/\s+/g, ' ');
    if (title.length < 3) problems.push('Add a working title or topic.');
    if (title.length > 180) problems.push('Keep the title under 180 characters.');
    if (/—/.test(title)) problems.push('Leave out the long dash (—) in the title: ClickUp task names use it to separate the client.');
    const words = Math.round(Number(input.words));
    if (!(words >= 50 && words <= 50000)) problems.push('Target words must be between 50 and 50,000.');
    const pick = (key, value, label) => {
      const opts = optionsOf(F[key]).map(o => o.name);
      if (!value) return '';
      if (opts.length && !opts.some(o => o.toLowerCase() === String(value).toLowerCase())) problems.push(`${label} "${value}" is not one of the options in ClickUp.`);
      return String(value).trim();
    };
    const type = pick('type', input.type, 'Content type');
    const language = pick('language', input.language || client?.language, 'Language');
    if (!type && optionsOf(F.type).length) problems.push('Choose the content type.');
    if (!language && optionsOf(F.language).length) problems.push('Choose the language.');
    const briefLink = String(input.briefLink || '').trim();
    if (briefLink && !/^https:\/\/\S+$/i.test(briefLink)) problems.push('The brief link must start with https://');
    const amPreferred = String(input.amPreferred || '').trim();
    const amLatest = String(input.amLatest || '').trim();
    if (amPreferred && !isISODate(amPreferred)) problems.push('The preferred date is not a valid date.');
    if (amLatest && !isISODate(amLatest)) problems.push('The latest date is not a valid date.');
    if (amPreferred && amPreferred < t) problems.push('The preferred date is in the past.');
    if (amLatest && amLatest < t) problems.push('The latest date is in the past.');
    if (amPreferred && amLatest && amLatest < amPreferred) problems.push('The latest date is before the preferred date.');
    const priority = ['Urgent', 'High', 'Normal'].includes(input.priority) ? input.priority : 'Normal';
    const notes = String(input.notes || '').trim();
    if (notes.length > 3000) problems.push('Keep the notes under 3,000 characters.');
    let amUserId = me.id;
    if (me.role === 'admin' && input.amUserId) {
      const u = db.userById(Number(input.amUserId));
      if (!u || !u.active) problems.push('Choose an active AM.');
      else amUserId = u.id;
    }
    return { problems, payload: { clientId: client?.id, title, words, type, language, briefLink, amPreferred, amLatest, priority, notes, amUserId, requestedOn: t } };
  }

  async function requestContent(input, me) {
    const { problems, payload } = await validateRequest(input, me);
    if (problems.length) return { problems };
    const job = db.addJob({ type: 'request', userId: me.id, payload });
    kick();
    return { job };
  }

  async function schedule(input, me) {
    const problems = [];
    const all = await fresh();
    const piece = all.find(p => p.id === String(input.taskId));
    if (!piece) problems.push('That piece is not in the ClickUp list any more.');
    else if (piece.closed || !piece.writing || piece.writing.closed) problems.push('This piece is finished or its writing step is already done, so it cannot be scheduled.');
    const writer = db.writer(Number(input.writerId));
    if (!writer || !writer.active) problems.push('Choose an active writer.');
    else if (!writer.clickupUserId) problems.push(`${writer.name} has no ClickUp account linked yet (Writers page), so the writing step cannot be assigned.`);
    if (!isISODate(input.due)) problems.push('Choose the due date.');
    if (input.start && !isISODate(input.start)) problems.push('The start date is not a valid date.');
    if (input.start && input.due && input.start > input.due) problems.push('The start date is after the due date.');
    const moves = Array.isArray(input.moves) ? input.moves.filter(x => x && x.taskId && isISODate(x.due) && (!x.start || isISODate(x.start))) : [];
    for (const mv of moves) if (!all.some(p => p.id === String(mv.taskId))) problems.push(`Piece ${mv.taskId} to move is not in the list.`);
    if (problems.length) return { problems };
    const job = db.addJob({
      type: 'schedule', userId: me.id,
      payload: { taskId: piece.id, writerId: writer.id, start: input.start || input.due, due: input.due, closeReview: input.closeReview !== false, moves: moves.map(x => ({ taskId: String(x.taskId), start: x.start || x.due, due: x.due })) },
    });
    kick();
    return { job };
  }

  function retryJob(id) {
    const job = db.job(id);
    if (!job || job.status !== 'failed') return null;
    db.updateJob(id, { status: 'queued', error: '' });
    kick();
    return db.job(id);
  }

  // ---- list setup checks ------------------------------------------------------------------------------
  async function setupReport() {
    const s = settings();
    const out = { connected: clickup.connected, listId: s.listId, problems: [], fields: {}, missingOptions: {} };
    if (!clickup.connected) { out.problems.push('CLICKUP_TOKEN is not set on the server.'); return out; }
    if (!s.listId) { out.problems.push('No ClickUp list is set.'); return out; }
    let m;
    try { m = await listMeta({ force: true }); } catch (error) { out.problems.push(error.message); return out; }
    out.listName = m.list?.name;
    out.statuses = (m.list?.statuses || []).map(x => ({ status: x.status, type: x.type }));
    for (const [key, name] of Object.entries(FIELD_NAMES)) {
      out.fields[key] = { name, present: Boolean(m.F[key]), type: m.F[key]?.type || CREATABLE_FIELDS[key]?.type || '', required: REQUIRED_FIELDS.includes(key), creatable: Boolean(CREATABLE_FIELDS[key]) };
      if (!m.F[key] && REQUIRED_FIELDS.includes(key)) out.problems.push(`The list has no "${name}" field.`);
    }
    const missing = (key, names) => {
      const f = m.F[key];
      if (!f) return [];
      const have = new Set(optionsOf(f).map(o => o.name.trim().toLowerCase()));
      return [...new Set(names.filter(Boolean).filter(n => !have.has(n.trim().toLowerCase())))];
    };
    out.missingOptions.client = missing('client', db.clients().filter(c => c.active).map(c => c.optionName || c.name));
    out.missingOptions.writer = missing('writer', db.writers().filter(w => w.active).map(w => w.optionName || w.name));
    out.missingOptions.am = missing('am', db.users().filter(u => u.active && u.role === 'am').map(amName));
    const wf = await workflowSteps();
    out.workflow = { source: wf.source, taskId: wf.taskId || '', name: wf.name || '', fetchedAt: wf.fetchedAt, warning: wf.warning || '', steps: wf.steps.map(x => ({ num: x.num, team: x.team, title: x.title, role: x.role, kind: x.kind, optional: x.optional, gap: x.gap, days: x.days })) };
    const teamMissing = missing('team', wf.steps.map(x => x.team));
    if (teamMissing.length) out.problems.push(`The Team field has no option for: ${teamMissing.join(', ')}.`);
    return out;
  }

  async function createMissingFields(keys) {
    const m = await listMeta({ force: true });
    const made = [];
    for (const key of keys) {
      if (!CREATABLE_FIELDS[key] || m.F[key]) continue;
      await clickup.createField(m.listId, { name: FIELD_NAMES[key], type: CREATABLE_FIELDS[key].type });
      made.push(FIELD_NAMES[key]);
    }
    await listMeta({ force: true });
    return made;
  }

  // Adds clients and writers that exist as dropdown options in ClickUp but not here yet.
  async function importFromClickUp() {
    const m = await listMeta({ force: true });
    const added = { clients: [], writers: [] };
    const haveC = new Set(db.clients().map(c => (c.optionName || c.name).toLowerCase()));
    for (const o of optionsOf(m.F.client)) {
      if (haveC.has(o.name.toLowerCase())) continue;
      db.saveClient({ name: o.name, optionName: o.name });
      added.clients.push(o.name);
    }
    const haveW = new Set(db.writers().map(w => (w.optionName || w.name).toLowerCase()));
    for (const o of optionsOf(m.F.writer)) {
      if (haveW.has(o.name.toLowerCase())) continue;
      db.saveWriter({ name: o.name, optionName: o.name, rate: 0.03, capacity: { mon: 1000, tue: 1000, wed: 1000, thu: 1000, fri: 1000 }, languages: [] });
      added.writers.push(o.name);
    }
    return added;
  }

  return {
    clickup, settings, saveSettings, today, listMeta, memberList, workflowSteps, sync, fresh, refreshPiece,
    requestContent, schedule, retryJob, kick, onJob, setupReport, createMissingFields, importFromClickUp,
    amUserForPiece, amName,
    get pieces() { return pieces; },
    get status() { return { lastSync, lastFull, syncError, piecesKey }; },
    statusNames, openStatus, closedStatus,
    optionsFor: key => optionsOf(meta?.F?.[key]).map(o => o.name),
  };
}

export { addDays, dateInTz };
