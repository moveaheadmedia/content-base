// Dates between ClickUp (milliseconds) and Content Base ('YYYY-MM-DD').
//
// ClickUp keeps a date-only value as a moment in time (it comes back as 04:00 in the
// creator's time zone), so it is always read in the team's time zone (Asia/Bangkok by
// default). Dates are written as 12:00 UTC on that day, which is the same calendar day
// everywhere from UTC-11 to UTC+11.

import { addDays, isWeekend } from '../assets/js/dates.js';

const formats = new Map();
const fmt = tz => {
  if (!formats.has(tz)) formats.set(tz, new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }));
  return formats.get(tz);
};

export function dateInTz(ms, tz) {
  if (ms === null || ms === undefined || ms === '') return '';
  const n = Number(ms);
  if (!Number.isFinite(n)) return '';
  return fmt(tz).format(new Date(n));
}

export function todayInTz(tz, now = new Date()) {
  return fmt(tz).format(now);
}

export function msForDate(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || ''))) return null;
  const [y, m, d] = date.split('-').map(Number);
  return Date.UTC(y, m - 1, d, 12);
}

// A real calendar date: 2026-02-30 is refused (it would otherwise roll over into March).
export const isISODate = s => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(s || ''))) return false;
  const t = Date.parse(s + 'T00:00:00Z');
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === s;
};

// Working days skip weekends and the public holidays in `holidays` (a Set of dates).
export function isWorkingDay(date, holidays = new Set()) {
  return !isWeekend(date) && !holidays.has(date);
}

export function addWorkingDaysSkipping(date, n, holidays = new Set()) {
  let d = date;
  if (n === 0) {
    while (!isWorkingDay(d, holidays)) d = addDays(d, 1);
    return d;
  }
  const step = n < 0 ? -1 : 1;
  for (let left = Math.abs(n); left > 0;) {
    d = addDays(d, step);
    if (isWorkingDay(d, holidays)) left--;
  }
  return d;
}

// Working days after `from` up to and including `to` (0 when the same day).
export function workingDaysBetweenSkipping(from, to, holidays = new Set()) {
  if (!from || !to || from === to) return 0;
  const step = to > from ? 1 : -1;
  let count = 0;
  for (let d = from; d !== to;) {
    d = addDays(d, step);
    if (isWorkingDay(d, holidays)) count += step;
  }
  return count;
}
