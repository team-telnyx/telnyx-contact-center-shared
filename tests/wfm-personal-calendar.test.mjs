import test from 'node:test';
import assert from 'node:assert/strict';
import { calendarPeriods, groupCalendarRows, sameDayAs } from '../components/workforce/personal-calendar.mjs';

test('local month includes both boundary weeks and complete overnight shifts', () => {
  const { monthFrom, monthTo, from, to } = calendarPeriods(new Date(2026, 11, 15));
  assert.equal(monthFrom, new Date(2026, 11, 1).toISOString());
  assert.equal(monthTo, new Date(2027, 0, 1).toISOString());
  assert.equal(from, new Date(2026, 10, 28).toISOString());
  assert.equal(to, new Date(2027, 0, 6).toISOString());
  const overnight = { start: new Date(2026, 11, 31, 23).toISOString(), end: new Date(2027, 0, 1, 4).toISOString() };
  assert(sameDayAs(overnight, new Date(2026, 11, 31)));
  assert(sameDayAs(overnight, new Date(2027, 0, 1)));
  assert(!sameDayAs({ ...overnight, end: monthTo }, new Date(2027, 0, 1)));
});

test('calendar rows merge across pages only within the same schedule and shift', () => {
  const row = { id: 'a', schedule_id: 'one', unit_id: 'unit', revision: 3, starts_at: '2026-12-01T08:00:00Z',
    ends_at: '2026-12-01T10:00:00Z', activity: 'training', data: { shiftId: 'am', paid: true } };
  const last = { ...row, id: 'b', starts_at: row.ends_at, ends_at: '2026-12-01T10:15:00Z', activity: 'break' };
  const shifts = groupCalendarRows([last, { ...row, schedule_id: 'two' }, row]);
  assert.equal(shifts.length, 2);
  const own = shifts.find(s => s.scheduleId === 'one');
  assert.equal(own.start, row.starts_at);
  assert.equal(own.end, last.ends_at);
  assert.deepEqual(own.activities.map(a => [a.id, a.type, a.paid]), [['a','training',true],['b','break',true]]);
  const [legacy] = groupCalendarRows([{ ...row, data: {} }]);
  assert.equal(legacy.id, undefined);
  assert.equal(legacy.activities[0].id, row.id);
});
