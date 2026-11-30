// Turns the raw ClickUp tasks of the content list into "pieces": one per main task, with
// its booking fields and its workflow steps (the subtasks named "NN · Team: ...").

import { dateInTz } from './time.js';
import { parseStepName, roleOf } from './workflow.js';

// The ClickUp custom fields Content Base reads and writes, by their names on the list.
export const FIELD_NAMES = {
  client: 'Client',
  type: 'Content Type',
  language: 'Language',
  words: 'Target Words',
  am: 'Account Manager',
  writer: 'Content Writer',
  dateBooked: 'Date Booked',
  amPreferred: 'AM Preferred Date',
  amLatest: 'AM Latest Date',
  ref: 'Ref',
  notes: 'Notes',
  rate: 'Rate (per word)',
  cost: 'Writer Cost',
  team: 'Team',
  briefLink: 'Brief Link',
  contentLink: 'Content Link',
  guideline: 'Content Guideline',
  dateApproved: 'Date Approved',
};

// Fields the app needs to work at all, and fields it can add to a list by itself.
export const REQUIRED_FIELDS = ['client', 'words', 'writer', 'team'];
export const CREATABLE_FIELDS = {
  briefLink: { type: 'url' },
  contentLink: { type: 'url' },
  guideline: { type: 'url' },
  dateApproved: { type: 'date' },
};

const PRIORITY_NAMES = { 1: 'Urgent', 2: 'High', 3: 'Normal', 4: 'Low' };
export const PRIORITY_IDS = { Urgent: 1, High: 2, Normal: 3, Low: 4 };

export function fieldMap(fields) {
  const byName = Object.fromEntries(fields.map(f => [f.name.trim().toLowerCase(), f]));
  return Object.fromEntries(Object.entries(FIELD_NAMES).map(([key, name]) => [key, byName[name.toLowerCase()] || null]));
}

export const optionsOf = field => (field?.type_config?.options || []).map(o => ({ id: o.id, name: o.name, orderindex: o.orderindex }));

export function optionIdByName(field, name) {
  if (!field || !name) return null;
  const n = String(name).trim().toLowerCase();
  return optionsOf(field).find(o => o.name.trim().toLowerCase() === n)?.id || null;
}

function readField(task, field, tz) {
  if (!field) return '';
  const cf = (task.custom_fields || []).find(x => x.id === field.id);
  if (!cf || cf.value === undefined || cf.value === null || cf.value === '') return '';
  switch (cf.type) {
    case 'drop_down': {
      const opts = cf.type_config?.options || field.type_config?.options || [];
      const o = opts.find(x => x.orderindex === Number(cf.value) || x.id === cf.value);
      return o ? o.name : '';
    }
    case 'date': return dateInTz(cf.value, tz);
    case 'number': case 'currency': return Number(cf.value);
    case 'users': return (cf.value || []).map(u => u.username || u.email || String(u.id)).join(', ');
    default: return typeof cf.value === 'object' ? JSON.stringify(cf.value) : String(cf.value);
  }
}

const isClosed = t => t.status?.type === 'closed' || t.status?.type === 'done';
const people = t => (t.assignees || []).map(a => ({ id: Number(a.id), name: a.username || a.email || String(a.id) }));

export function buildPieces(tasks, { fields, tz }) {
  const F = fieldMap(fields || []);
  const byParent = new Map();
  for (const t of tasks) {
    if (!t.parent) continue;
    if (!byParent.has(t.parent)) byParent.set(t.parent, []);
    byParent.get(t.parent).push(t);
  }

  const pieces = [];
  for (const t of tasks) {
    if (t.parent) continue;
    const steps = (byParent.get(t.id) || [])
      .map(s => ({ s, p: parseStepName(s.name) }))
      .filter(x => x.p)
      .sort((a, b) => Number(a.p.num) - Number(b.p.num))
      .map(({ s, p }) => {
        const team = readField(s, F.team, tz) || p.team;
        return {
          id: s.id,
          num: p.num,
          team,
          role: roleOf(team, p.title),
          title: p.title,
          optional: p.optional || (s.tags || []).some(tag => tag.name === 'optional'),
          status: s.status?.status || '',
          closed: isClosed(s),
          assignees: people(s),
          start: dateInTz(s.start_date, tz),
          due: dateInTz(s.due_date, tz),
          done: dateInTz(s.date_done || s.date_closed, tz),
          url: s.url || `https://app.clickup.com/t/${s.id}`,
        };
      });

    // A content piece is a main task with workflow steps; other tasks in the list are ignored.
    if (!steps.length) continue;

    const wi = steps.findIndex(s => s.role === 'writer' && !s.optional);
    const writing = wi >= 0 ? steps[wi] : null;
    const review = wi > 0 ? [...steps.slice(0, wi)].reverse().find(s => s.role === 'content') || null : null;
    const closed = isClosed(t);
    const current = closed ? null : steps.find(s => !s.closed) || null;
    const title = String(t.name || '').replace(/\s+—\s+[^—]+$/, '') || t.name;
    const words = Number(readField(t, F.words, tz)) || 0;
    const rate = Number(readField(t, F.rate, tz)) || 0;
    const scheduled = Boolean(writing && writing.due && writing.assignees.length);

    let stage;
    if (closed) stage = { key: 'done', label: 'Done', tone: 'done' };
    else if (!scheduled && (!writing || !writing.closed)) stage = { key: 'new', label: 'To schedule', tone: 'new' };
    else if (current) stage = { key: `s${current.num}`, num: current.num, label: `${current.team}: ${current.title}`, short: stageShort(current), tone: toneOf(current) };
    else stage = { key: 'closing', label: 'All steps done', tone: 'done' };

    pieces.push({
      id: t.id,
      url: t.url || `https://app.clickup.com/t/${t.id}`,
      name: t.name,
      title,
      status: t.status?.status || '',
      closed,
      priority: PRIORITY_NAMES[t.priority?.id] || (t.priority?.priority ? cap(t.priority.priority) : 'Normal'),
      client: readField(t, F.client, tz) || (/\s+—\s+([^—]+)$/.exec(t.name || '')?.[1] || ''),
      type: readField(t, F.type, tz),
      language: readField(t, F.language, tz),
      words,
      am: readField(t, F.am, tz),
      writer: readField(t, F.writer, tz),
      rate,
      cost: Number(readField(t, F.cost, tz)) || +(words * rate).toFixed(2),
      ref: readField(t, F.ref, tz),
      notes: readField(t, F.notes, tz),
      briefLink: readField(t, F.briefLink, tz),
      contentLink: readField(t, F.contentLink, tz),
      dateBooked: readField(t, F.dateBooked, tz) || dateInTz(t.date_created, tz),
      amPreferred: readField(t, F.amPreferred, tz),
      amLatest: readField(t, F.amLatest, tz),
      dateApproved: readField(t, F.dateApproved, tz),
      dateDone: dateInTz(t.date_done || t.date_closed, tz),
      start: dateInTz(t.start_date, tz),
      due: dateInTz(t.due_date, tz),
      created: dateInTz(t.date_created, tz),
      updated: Number(t.date_updated) || 0,
      creator: t.creator?.username || '',
      assignees: people(t),
      scheduled,
      writing: writing ? { id: writing.id, start: writing.start, due: writing.due, done: writing.done, closed: writing.closed, assignees: writing.assignees } : null,
      reviewStepId: review?.id || null,
      revisions: steps.filter(s => s.optional && s.role === 'writer' && s.closed).length,
      stage,
      steps,
    });
  }
  return pieces;
}

const cap = s => String(s).charAt(0).toUpperCase() + String(s).slice(1);

function toneOf(step) {
  if (step.optional) return 'rev';
  return { writer: 'writer', links: 'prod', qc: 'prod', content: 'prod', am: 'client', client: 'client' }[step.role] || 'prod';
}

function stageShort(step) {
  if (step.optional) return 'Revisions';
  return {
    writer: 'With writer', links: 'Formatting (Links)', qc: 'QC', content: 'Content team', am: 'With AM', client: 'With client', cm: 'SEO / CM',
  }[step.role] || step.team;
}
