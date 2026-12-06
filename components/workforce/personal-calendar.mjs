import { addDays, addMonths, startOfDay, startOfMonth, startOfWeek } from 'date-fns';

export const weekStart = date => startOfWeek(date, { weekStartsOn: 1 });
export const sameDayAs = (shift, date) =>
  Date.parse(shift.start) < +addDays(startOfDay(date), 1) && Date.parse(shift.end) > +startOfDay(date);

export function calendarPeriods(date) {
  const month = startOfMonth(date);
  const next = addMonths(month, 1);
  // A shift can span two days. Load the complete shifts at the edges of the calendar grid.
  return {
    monthFrom: month.toISOString(), monthTo: next.toISOString(),
    from: addDays(weekStart(month), -2).toISOString(),
    to: addDays(weekStart(addDays(next, -1)), 9).toISOString(),
  };
}

export const activityColors = {
  on_queue: '#15803d', break: '#a16207', meal: '#92400e', training: '#6d28d9',
  meeting: '#0369a1', coaching: '#4338ca', time_off: '#71717a', unavailable: '#52525b',
};
export const activityLabels = {
  on_queue: 'On queue', break: 'Break', meal: 'Meal', training: 'Training', meeting: 'Meeting',
  coaching: 'Coaching', time_off: 'Time off', unavailable: 'Unavailable',
};

export function groupCalendarRows(rows) {
  const shifts = new Map();
  for (const row of rows) {
    const data = row.data || {};
    const key = JSON.stringify([row.schedule_id, data.shiftId || row.id]);
    const start = data.shiftStart || row.starts_at, end = data.shiftEnd || row.ends_at;
    if (!shifts.has(key)) shifts.set(key, {
      key, id: data.shiftId, unitId: row.unit_id, scheduleId: row.schedule_id, revision: row.revision,
      start, end, locked: data.shiftLocked === true, timezone: data.timezone, activities: [],
    });
    const shift = shifts.get(key);
    if (start < shift.start) shift.start = start;
    if (end > shift.end) shift.end = end;
    shift.activities.push({ id: data.activityId || row.id, type: row.activity, groupId: row.group_id,
      start: row.starts_at, end: row.ends_at, paid: data.paid });
  }
  for (const shift of shifts.values()) shift.activities.sort((a, b) => a.start.localeCompare(b.start));
  return [...shifts.values()].sort((a, b) => a.start.localeCompare(b.start));
}

export function formatDuration(start, end, locale) {
  const minutes = Math.round((Date.parse(end) - Date.parse(start)) / 60000);
  const format = (value, unit) => new Intl.NumberFormat(locale, { style: 'unit', unit, unitDisplay: 'short' }).format(value);
  return [minutes >= 60 && format(Math.floor(minutes / 60), 'hour'),
    (minutes % 60 !== 0 || !minutes) && format(minutes % 60, 'minute')].filter(Boolean).join(' ');
}
