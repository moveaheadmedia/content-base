// An in-memory stand-in for the ClickUp client, shaped like the "Content Booking Demo 2"
// list. Used by the tests, and by `CLICKUP_FAKE=1` to try the app without touching ClickUp.

let seq = 1000;
const nid = () => `fk${(seq++).toString(36)}`;

const dropdown = (id, name, names) => ({
  id, name, type: 'drop_down',
  type_config: { options: names.map((n, i) => ({ id: `${id}-o${i}`, name: n, orderindex: i })) },
});

export function demoFields() {
  return [
    dropdown('f-client', 'Client', ['Harbour View Hotel', 'Green Leaf Café', 'Lotus Spa Bangkok', 'Summit Legal']),
    dropdown('f-type', 'Content Type', ['Blog', 'OPC', 'FAQs']),
    dropdown('f-lang', 'Language', ['English', 'Thai']),
    { id: 'f-words', name: 'Target Words', type: 'number', type_config: {} },
    dropdown('f-am', 'Account Manager', ['Jordan Lee', 'Casey Brown']),
    dropdown('f-writer', 'Content Writer', ['Ava Reed', 'Leo Grant', 'Pim Suda']),
    { id: 'f-booked', name: 'Date Booked', type: 'date', type_config: {} },
    { id: 'f-pref', name: 'AM Preferred Date', type: 'date', type_config: {} },
    { id: 'f-latest', name: 'AM Latest Date', type: 'date', type_config: {} },
    { id: 'f-ref', name: 'Ref', type: 'short_text', type_config: {} },
    { id: 'f-notes', name: 'Notes', type: 'text', type_config: {} },
    { id: 'f-rate', name: 'Rate (per word)', type: 'number', type_config: {} },
    { id: 'f-cost', name: 'Writer Cost', type: 'number', type_config: {} },
    dropdown('f-team', 'Team', ['SEO / CM', 'AM', 'Content', 'Writer', 'Links', 'Client', 'Graphics & Dev']),
  ];
}

export function createFakeClickUp({ listId = '901421951888', members = [], fields = demoFields() } = {}) {
  const tasks = new Map();
  const calls = [];
  const list = {
    id: listId, name: 'Content Booking Demo 2', space: { id: 'sp1' },
    statuses: [{ status: 'to do', type: 'open' }, { status: 'in progress', type: 'custom' }, { status: 'complete', type: 'closed' }],
  };
  const statusObj = s => {
    const hit = list.statuses.find(x => x.status === s) || list.statuses[0];
    return { status: hit.status, type: hit.type };
  };
  const now = () => String(Date.now() + calls.length); // strictly increasing "date_updated"
  const memberById = id => members.find(m => m.id === Number(id));
  const user = id => ({ id: Number(id), username: memberById(id)?.name || `user ${id}`, email: memberById(id)?.email || '' });
  const fieldById = id => fields.find(f => f.id === id);
  const cfValue = (f, value) => (f.type === 'drop_down' ? f.type_config.options.find(o => o.id === value)?.orderindex ?? null : value);
  const view = t => structuredClone({
    ...t,
    custom_fields: fields.map(f => ({ id: f.id, name: f.name, type: f.type, type_config: f.type_config, value: t.cf[f.id] ?? undefined })),
    cf: undefined,
  });

  const api = {
    calls,
    tasks,
    connected: true,
    async getList(id) { calls.push(['getList', id]); if (id !== listId) throw Object.assign(new Error('ClickUp GET /list failed (404)'), { status: 404 }); return structuredClone(list); },
    async getFields() { calls.push(['getFields']); return structuredClone(fields); },
    async getTeams() { calls.push(['getTeams']); return [{ id: '9014737652', name: 'Fake', members: members.map(m => ({ user: { id: m.id, username: m.name, email: m.email || '', role: m.guest ? 4 : 3 } })) }]; },
    async listAllTasks(id, { updatedGt } = {}) {
      calls.push(['listAllTasks', id, updatedGt || 0]);
      return [...tasks.values()].filter(t => !updatedGt || Number(t.date_updated) > updatedGt).map(view);
    },
    async getTask(id, { subtasks } = {}) {
      calls.push(['getTask', id]);
      const t = tasks.get(id);
      if (!t) throw Object.assign(new Error('ClickUp GET /task failed (404)'), { status: 404 });
      const v = view(t);
      if (subtasks) v.subtasks = [...tasks.values()].filter(x => x.parent === id).map(x => ({ id: x.id, name: x.name }));
      return v;
    },
    async createTask(lid, body) {
      calls.push(['createTask', body.name]);
      const id = nid();
      const t = {
        id, name: body.name, parent: body.parent || null, url: `https://app.clickup.com/t/${id}`,
        markdown_description: body.markdown_description || '', status: statusObj(body.status),
        priority: body.priority ? { id: String(body.priority) } : null,
        assignees: (body.assignees || []).map(user), tags: (body.tags || []).map(n => ({ name: n })),
        start_date: body.start_date ? String(body.start_date) : null, due_date: body.due_date ? String(body.due_date) : null,
        time_estimate: body.time_estimate || null, date_created: now(), date_updated: now(), date_done: null, date_closed: null,
        dependencies: [], cf: {},
      };
      for (const c of body.custom_fields || []) { const f = fieldById(c.id); if (f) t.cf[c.id] = cfValue(f, c.value); }
      if (t.status.type === 'closed') t.date_closed = t.date_done = now();
      tasks.set(id, t);
      // Test hook: the Nth create succeeds in ClickUp but the answer is lost (like a 502 after the fact).
      if (api.loseCreateAnswer && --api.loseCreateAnswer === 0) throw Object.assign(new Error('ClickUp POST /list/x/task failed (502): Bad gateway'), { status: 502 });
      return view(t);
    },
    async updateTask(id, body) {
      calls.push(['updateTask', id, Object.keys(body).join(',')]);
      const t = tasks.get(id);
      if (!t) throw new Error('no task');
      if (body.status) { t.status = statusObj(body.status); if (t.status.type === 'closed') t.date_closed = t.date_done = now(); }
      for (const k of ['start_date', 'due_date', 'name', 'markdown_description']) if (body[k] !== undefined) t[k] = typeof body[k] === 'number' ? String(body[k]) : body[k];
      if (body.assignees) {
        const rem = new Set((body.assignees.rem || []).map(Number));
        t.assignees = t.assignees.filter(a => !rem.has(a.id));
        for (const a of body.assignees.add || []) if (!t.assignees.some(x => x.id === Number(a))) t.assignees.push(user(a));
      }
      t.date_updated = now();
      return view(t);
    },
    async setField(taskId, fieldId, value) {
      calls.push(['setField', taskId, fieldId]);
      const t = tasks.get(taskId);
      t.cf[fieldId] = cfValue(fieldById(fieldId), value);
      t.date_updated = now();
      return {};
    },
    async clearField(taskId, fieldId) { delete tasks.get(taskId).cf[fieldId]; return {}; },
    async addDependency(taskId, dependsOn) {
      calls.push(['addDependency', taskId, dependsOn]);
      tasks.get(taskId).dependencies.push({ task_id: taskId, depends_on: dependsOn });
      return {};
    },
    async createField(lid, body) { calls.push(['createField', body.name]); const f = { id: `f-${nid()}`, name: body.name, type: body.type, type_config: {} }; fields.push(f); return { field: f }; },
    async addComment() { return {}; },
  };
  return api;
}
