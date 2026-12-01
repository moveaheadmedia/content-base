// The workflow steps (from the approved ClickUp template), the date chain after the
// writer's due date, the ClickUp → piece mapping, and the scheduler's "chosen date" plan.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chainAfterWriting, DEFAULT_STEPS, parseStepName, stepsFromTemplate } from '../server/workflow.js';
import { buildPieces } from '../server/pieces.js';
import { dateInTz, msForDate } from '../server/time.js';
import { demoFields } from '../server/fake-clickup.js';
import { planChoice } from '../assets/js/schedule.js';

const TZ = 'Asia/Bangkok';

test('step names are read the way the template writes them', () => {
  assert.deepEqual(parseStepName('03 · Writer: Write the content and submit it on this step'),
    { num: '03', optional: false, team: 'Writer', title: 'Write the content and submit it on this step' });
  assert.deepEqual(parseStepName('10 · (if client feedback) Writer: Complete the revisions (2-3 days) and submit on this step'),
    { num: '10', optional: true, team: 'Writer', title: 'Complete the revisions (2-3 days) and submit on this step' });
  assert.equal(parseStepName('Content For Centara'), null);
});

test('the built-in steps mark booking, review and writing', () => {
  assert.equal(DEFAULT_STEPS.length, 11);
  assert.deepEqual(DEFAULT_STEPS.filter(s => s.kind).map(s => `${s.num}:${s.kind}`), ['01:booking', '02:review', '03:writing']);
  assert.equal(DEFAULT_STEPS.find(s => s.num === '05').role, 'qc');
  assert.deepEqual(DEFAULT_STEPS.filter(s => s.optional).map(s => s.num), ['08', '09', '10', '11']);
});

test('gaps read from the real template (86bcf3f2f dates) match the built-in steps', () => {
  const mk = (n, name, s, d, tags = []) => ({ id: `t${n}`, name, start_date: String(s), due_date: String(d), tags: tags.map(x => ({ name: x })) });
  const subs = [
    mk(1, '01 · AM: Book', 1792098000000, 1792098000000), mk(2, '02 · Content: Review the brief', 1792184400000, 1792184400000),
    mk(3, '03 · Writer: Write', 1792270800000, 1792616400000), mk(4, '04 · Links: Format', 1792702800000, 1792702800000),
    mk(5, '05 · Content: QC the content', 1792789200000, 1792789200000), mk(6, '06 · AM: QC and send', 1792875600000, 1792875600000),
    mk(7, '07 · Client: Client reviews', 1792962000000, 1793134800000), mk(8, '08 · (if client feedback) AM: Post', 1793134800000, 1793134800000),
    mk(9, '09 · (if client feedback) Content: Pass', 1793134800000, 1793134800000), mk(10, '10 · (if client feedback) Writer: Complete', 1793221200000, 1793394000000),
    mk(11, '11 · (if client feedback) Content: Review', 1793394000000, 1793394000000),
  ].reverse();
  const steps = stepsFromTemplate(subs, { tz: TZ });
  assert.deepEqual(steps.map(s => s.num), DEFAULT_STEPS.map(s => s.num));
  assert.deepEqual(steps.slice(1).map(s => [s.gap, s.days]), DEFAULT_STEPS.slice(1).map(s => [s.gap, s.days]));
  assert.equal(steps.find(s => s.kind === 'writing').num, '03');
});

test('later steps are chained in working days and skip holidays', () => {
  const dates = chainAfterWriting(DEFAULT_STEPS, '2026-12-04', { holidays: new Set(['2026-12-10']) }); // Fri
  assert.deepEqual(dates['04'], { start: '2026-12-07', due: '2026-12-07' }); // Mon
  assert.deepEqual(dates['05'], { start: '2026-12-08', due: '2026-12-08' });
  assert.deepEqual(dates['06'], { start: '2026-12-09', due: '2026-12-09' });
  assert.deepEqual(dates['07'], { start: '2026-12-11', due: '2026-12-15' }); // skips the holiday and the weekend
});

test('ClickUp dates are read in Bangkok time and written as noon UTC', () => {
  const fourAmBangkok = Date.UTC(2026, 9, 13, 21); // how ClickUp keeps the date-only 14 Oct
  assert.equal(dateInTz(String(fourAmBangkok), TZ), '2026-10-14'); // still the 13th in UTC
  assert.equal(dateInTz(msForDate('2026-12-31'), TZ), '2026-12-31');
});

test('a main task with steps becomes a piece; its stage follows the first open step', () => {
  const fields = demoFields();
  const cf = (id, value) => ({ id, name: fields.find(f => f.id === id).name, type: fields.find(f => f.id === id).type, type_config: fields.find(f => f.id === id).type_config, value });
  const step = (n, name, closed, extra = {}) => ({ id: `s${n}`, parent: 'm1', name, status: { status: closed ? 'complete' : 'to do', type: closed ? 'closed' : 'open' }, assignees: [], custom_fields: [], ...extra });
  const tasks = [
    { id: 'm1', name: 'Spa Guide — Lotus Spa Bangkok', status: { status: 'in progress', type: 'custom' }, priority: { id: '2' }, date_created: String(msForDate('2026-11-30')), custom_fields: [cf('f-client', 2), cf('f-words', 1200), cf('f-writer', 2), cf('f-rate', 0.03)] },
    step(1, '01 · AM: Book', true), step(2, '02 · Content: Review', true),
    step(3, '03 · Writer: Write', false, { assignees: [{ id: 501, username: 'Pim' }], start_date: String(msForDate('2026-12-01')), due_date: String(msForDate('2026-12-03')) }),
    step(4, '04 · Links: Format', false), step(8, '08 · (if client feedback) AM: Post', false),
    { id: 'other', name: 'Content For Centara', status: { status: 'to do', type: 'open' } },
  ];
  const [p, ...rest] = buildPieces(tasks, { fields, tz: TZ });
  assert.equal(rest.length, 0); // tasks without steps are not pieces
  assert.equal(p.title, 'Spa Guide');
  assert.equal(p.client, 'Lotus Spa Bangkok');
  assert.equal(p.writer, 'Pim Suda');
  assert.equal(p.priority, 'High');
  assert.equal(p.cost, 36);
  assert.equal(p.scheduled, true);
  assert.equal(p.stage.short, 'With writer');
  assert.deepEqual(p.writing, { id: 's3', start: '2026-12-01', due: '2026-12-03', done: '', closed: false, assignees: [{ id: 501, name: 'Pim' }] });
});

test('choosing an earlier, booked-up date moves the writer’s later pieces', () => {
  const writer = { id: 1, capacity: { mon: 1000, tue: 1000, wed: 1000, thu: 1000, fri: 1000 } };
  const open = [
    { id: 'a', words: 2000, priority: 'Normal', dateBooked: '2026-11-20', dueDate: '2026-12-02', pinned: true },
    { id: 'b', words: 1000, priority: 'Normal', dateBooked: '2026-11-21', dueDate: '2026-12-03', pinned: true },
  ];
  const r = planChoice({ writer, openPieces: open, newPiece: { words: 1500, priority: 'High', dateBooked: '2026-11-30' }, chosenDue: '2026-12-02', today: '2026-11-30' });
  assert.equal(r.fits, true);
  assert.deepEqual(r.moved, [{ id: 'a', from: '2026-12-02', to: '2026-12-04' }, { id: 'b', from: '2026-12-03', to: '2026-12-07' }]);
  const none = planChoice({ writer, openPieces: open, newPiece: { words: 500, priority: 'Normal', dateBooked: '2026-11-30' }, chosenDue: '2026-12-08', today: '2026-11-30' });
  assert.deepEqual(none.moved, []);
});

test('a chosen date never plans writing before the next working day', () => {
  const writer = { id: 1, capacity: { mon: 1000, tue: 1000, wed: 1000, thu: 1000, fri: 1000 } };
  const r = planChoice({ writer, openPieces: [], newPiece: { words: 3000, priority: 'Normal', dateBooked: '2026-11-30' }, chosenDue: '2026-12-02', today: '2026-11-30' });
  assert.equal(r.start, '2026-12-01');
  assert.equal(r.fits, false); // only Tue and Wed are left: 2,000 of 3,000 words
});
