// The content workflow: the steps each piece gets as ClickUp subtasks, read from the
// approved template task in ClickUp (or the built-in copy of it), and the date rules
// that chain the steps after the writer's due date.

import { dateInTz, addWorkingDaysSkipping } from './time.js';

const calendarDays = (from, to) => Math.round((Date.parse(to + 'T00:00:00Z') - Date.parse(from + 'T00:00:00Z')) / 86400000);

export const OPTIONAL_PREFIX = '(if client feedback) ';
const STEP_NAME = /^(\d{1,2})\s*·\s*(\(if client feedback\)\s*)?([^:]+):\s*(.*)$/i;

// The built-in copy of the approved 11-step workflow (ClickUp task 86bcf3f2f, 2026-10-08),
// without staff names (this repository is public; the template in ClickUp keeps them).
// Used when no template task is set or it cannot be read. `gap` = working days after the
// previous step's due date; `days` = working days from the step's start to its due date.
const D = (team, title, what, done, after, extra = {}) => ({ team, title, what, done, after, ...extra });
export const DEFAULT_STEPS = markSteps([
  D('AM', 'Book the content (fill the booking fields on the main task)',
    'Fill Client, Content Type, Language, Target Words, Brief Link (the approved brief from the CM\'s own workflow), Date Booked, Booked By, AM Preferred Date and AM Latest Date on the main task. This is the booking; there is no sheet.',
    'All booking fields filled. Completing this step notifies the content team (assigned to the next step).', 'booked', { gap: 0, days: 0 }),
  D('Content', 'Review the brief, choose the writer, set the dates and assign the writing step',
    'One sitting, three checks. (1) Open Brief Link and confirm the brief has everything a writer needs; if not, comment here tagging the CM. (2) Pick the client\'s usual writer (each client is tied to one writer for tone and quality; the backup only for sickness, leave, urgency or a client reassignment); set Content Writer on the main task. (3) Set start/due dates on the next step \'Write the content\' from the writer\'s daily capacity, their booked leave and public holidays, then assign that step to the writer\'s guest account and paste the brief link, word count and due date into it (guests only see steps assigned to them). No email: ClickUp notifies the writer, who confirms by moving the step to \'in progress\'.',
    'Brief confirmed, Content Writer set, writing step dated and assigned, writer has acknowledged.', 'content team review', { gap: 1, days: 0 }),
  D('Writer', 'Write the content and submit it on this step',
    'Write the content in a Google Doc / Word doc, then attach it or paste the link in a comment on this step and mark the step complete. No email. If you will be late, change this step\'s due date or comment here: every later step shifts with it and the AM is notified automatically.',
    'Document attached or linked on this step and step completed; content team sets Date Received and Content Link on the main task.', 'with writer', { gap: 1, days: 4 }),
  D('Links', 'Format the document, update the MAM tracker, post the final link',
    'Format the doc, update the MAM tracker, mark the work complete there, and paste the final link into Content Link on the main task. Completing this step notifies the content team (assigned to the next step); no Slack message needed.',
    'Final link in Content Link.', 'links team format', { gap: 1, days: 0 }),
  D('Content', 'QC the content, add the summary (blogs) and hand over to the AM',
    'QC all blog and OPC content; write the summary for blogs and post it as a comment on the main task. Who QCs depends on the language and the weekday (the QC rota in Content Base settings). Set QC By on the main task. Completing this step notifies the AM (assigned to the next step and a watcher on the main task); this replaces the post on the link-building Slack channel.',
    'QC passed, summary added, QC By set, AM notified.', 'content team qc', { gap: 1, days: 0 }),
  D('AM', 'QC the content and send it to the client',
    'Open Content Link, QC it, and send it to the client for approval. Note the date sent in a comment.',
    'Content sent to the client.', 'am review', { gap: 1, days: 0 }),
  D('Client', 'Client reviews the content: approves or shares feedback',
    'Client reads the content and replies with approval or edits. The AM records the outcome in a comment on this step. Approved with no changes: set Date Approved on the main task, close the four optional revision steps below, and close the main task as complete. Feedback: continue with the revision loop.',
    'Client has replied and the outcome is recorded here.', 'am review', { gap: 1, days: 2 }),
  D('AM', 'Post the client\'s edits for the content team',
    'Only if the client sent feedback. Paste the client\'s feedback into a comment on this step (no separate task) and complete it; the content team is notified.',
    'Feedback is on the ticket.', 'need revissions', { gap: 0, days: 0, optional: true }),
  D('Content', 'Pass the feedback to the writer and update the content guidelines',
    'Only if the client sent feedback. Copy the feedback into the next step, assign it to the writer (guest), and update the client\'s content guidelines so the same feedback is not repeated. No email.',
    'Writer assigned on the revision step with the feedback; guidelines updated.', 'need revissions', { gap: 0, days: 0, optional: true }),
  D('Writer', 'Complete the revisions (2-3 days) and submit on this step',
    'Only if the client sent feedback. Revise the content and attach or link the final version in a comment on this step, then mark it complete.',
    'Revised content on this step; Content Link updated if the doc changed.', 'need revissions', { gap: 1, days: 2, optional: true }),
  D('Content', 'Review the revisions and hand back to the AM',
    'Only if the client sent feedback. Check the revisions against the feedback and comment on the main task tagging the AM; completing this step notifies them. The AM then re-sends to the client (back to the client review step) and, once approved, sets Date Approved and closes the main task.',
    'AM alerted; piece goes back to the client for approval.', 'am review', { gap: 0, days: 0, optional: true }),
].map((s, i) => finishStep({
  ...s,
  num: String(i + 1).padStart(2, '0'),
  description: `**Team:** ${s.team}\n\n**What:** ${s.what}\n\n**Done when:** ${s.done}\n\n**Main task status after this step:** ${s.after}\n\n_Blocked by the previous step; the next step is waiting on this one._`,
  tags: ['team-' + s.team.toLowerCase().replace(/[^a-z]+/g, '-').replace(/(^-|-$)/g, '')].concat(s.optional ? ['optional'] : []),
  timeEstimate: null,
})));

export function parseStepName(name) {
  const m = STEP_NAME.exec(String(name || '').trim());
  if (!m) return null;
  return { num: m[1].padStart(2, '0'), optional: Boolean(m[2]), team: m[3].trim(), title: m[4].trim() };
}

export function stepName(s) {
  return `${s.num} · ${s.optional ? OPTIONAL_PREFIX : ''}${s.team}: ${s.title}`;
}

// What a step is for, from its team and wording.
export function roleOf(team, title = '') {
  const t = String(team).trim().toLowerCase();
  if (t === 'am' || t.startsWith('account')) return 'am';
  if (t.startsWith('writer')) return 'writer';
  if (t.startsWith('links')) return 'links';
  if (t.startsWith('client')) return 'client';
  if (t.startsWith('content')) return /\bqc\b/i.test(title) ? 'qc' : 'content';
  if (t.includes('seo') || t.includes('cm')) return 'cm';
  return 'other';
}

function finishStep(s) {
  const role = roleOf(s.team, s.title);
  return { ...s, role, name: stepName(s) };
}

// Marks the steps the app treats specially: the booking step (closed when the request is
// sent), the review step (closed when the admin schedules), and the writing step.
export function markSteps(steps) {
  const out = steps.map(s => ({ ...s, kind: '' }));
  const w = out.findIndex(s => s.role === 'writer' && !s.optional);
  if (w >= 0) {
    out[w].kind = 'writing';
    const review = [...out.slice(0, w)].reverse().find(s => s.role === 'content');
    if (review) review.kind = 'review';
    const booking = out.slice(0, w).find(s => s.role === 'am');
    if (booking) booking.kind = 'booking';
  }
  return out;
}

/**
 * Builds the steps from the approved template task: its subtasks (read one by one so the
 * descriptions come with them), in step-number order. Gaps and lengths come from the
 * template's own dates, counted in working days.
 */
export function stepsFromTemplate(subtasks, { tz, teamField } = {}) {
  const teamName = task => {
    const f = (task.custom_fields || []).find(x => x.id === teamField?.id || x.name === 'Team');
    if (!f || f.value === undefined || f.value === null) return '';
    const opt = (f.type_config?.options || []).find(o => o.orderindex === Number(f.value) || o.id === f.value);
    return opt?.name || '';
  };
  const rows = subtasks
    .map(t => ({ t, p: parseStepName(t.name) }))
    .filter(x => x.p)
    .sort((a, b) => Number(a.p.num) - Number(b.p.num));
  let prevDue = '';
  return markSteps(rows.map(({ t, p }) => {
    const start = dateInTz(t.start_date, tz) || dateInTz(t.due_date, tz);
    const due = dateInTz(t.due_date, tz) || start;
    // The template's dates were laid out one calendar day per step (weekends included), so
    // its gaps are counted in calendar days and then applied as working days.
    const gap = prevDue && start ? Math.max(0, calendarDays(prevDue, start)) : 1;
    const days = start && due ? Math.max(0, calendarDays(start, due)) : 0;
    if (due) prevDue = due;
    return finishStep({
      num: p.num,
      team: teamName(t) || p.team,
      title: p.title,
      optional: p.optional || (t.tags || []).some(tag => tag.name === 'optional'),
      description: t.markdown_description || t.text_content || t.description || '',
      tags: (t.tags || []).map(tag => tag.name),
      timeEstimate: t.time_estimate || null,
      gap,
      days,
      templateTaskId: t.id,
    });
  }));
}

/**
 * Dates for every step after the writing step, chained from the writer's due date.
 * Returns { [num]: { start, due } }.
 */
export function chainAfterWriting(steps, writerDue, { holidays = new Set() } = {}) {
  const out = {};
  const w = steps.findIndex(s => s.kind === 'writing');
  if (w < 0 || !writerDue) return out;
  let prevDue = writerDue;
  for (const s of steps.slice(w + 1)) {
    const start = addWorkingDaysSkipping(prevDue, s.gap ?? 1, holidays);
    const due = addWorkingDaysSkipping(start, s.days ?? 0, holidays);
    out[s.num] = { start, due };
    prevDue = due;
  }
  return out;
}

// ---- Texts written into ClickUp -----------------------------------------------------------

const line = (label, value) => (value ? `**${label}:** ${value}` : '');
const words = n => Number(n || 0).toLocaleString('en-GB');
const dmy = s => (s ? s.split('-').reverse().join('/') : '');

export function mainDescription(r) {
  return [
    line('Requested by', `${r.amName || r.requestedByName || ''}${r.requestedOn ? ` on ${dmy(r.requestedOn)}` : ''}`),
    line('Client', r.clientName),
    line('Content', [r.type, r.language, r.words ? `${words(r.words)} words` : ''].filter(Boolean).join(' · ')),
    line('Brief', r.briefLink),
    line('Content guidelines', r.guidelineUrl),
    line('AM preferred date', dmy(r.amPreferred)),
    line('AM latest date', dmy(r.amLatest)),
    line('Priority', r.priority),
    r.notes ? `**Notes:**\n${r.notes}` : '',
    '',
    'One subtask per step, each blocked by the previous one; each says which status to move this task to when it is done.',
    `_Booked through Content Base${r.requestId ? ` (request ${r.requestId})` : ''}. The Content Team Admin sets the writer and the dates in the Content Base dashboard._`,
  ].filter(x => x !== '').join('\n\n');
}

export function writingDescription(step, p) {
  const head = [
    line('Brief', p.briefLink),
    line('Content guidelines', p.guidelineUrl),
    line('Content', [p.type, p.language, p.words ? `${words(p.words)} words` : ''].filter(Boolean).join(' · ')),
    line('Write between', p.start && p.due ? `${dmy(p.start)} and ${dmy(p.due)} (due ${dmy(p.due)})` : ''),
  ].filter(Boolean);
  return head.length ? `${head.join('\n\n')}\n\n---\n\n${step.description}` : step.description;
}
