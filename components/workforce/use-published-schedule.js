"use client";
import { useEffect, useState } from 'react';
import { api } from './shared';
import { calendarPeriods, groupCalendarRows } from './personal-calendar.mjs';

export function usePublishedSchedule(userId, day, refresh, unitId) {
  const { from, to } = calendarPeriods(day);
  const query = new URLSearchParams({ from, to, pageSize: '100' });
  if (unitId) query.set('unitId', unitId);
  const path = 'me/schedule?' + query;
  const [state, setState] = useState(null);
  useEffect(() => {
    if (!userId) return;
    const controller = new AbortController();
    async function read() {
      const rows = [];
      let page = 1;
      while (!controller.signal.aborted) {
        const response = await api(path + '&page=' + page, { signal: controller.signal });
        rows.push(...response.items);
        if (!response.pagination.hasMore) break;
        page++;
      }
      if (!controller.signal.aborted) setState({ userId, path, refresh, asOf: Date.now(), shifts: groupCalendarRows(rows) });
    }
    read().catch(error => {
      if (!controller.signal.aborted) setState({ userId, path, refresh, error });
    });
    return () => controller.abort();
  }, [userId, path, refresh]);
  if (!userId || state?.userId !== userId || state.path !== path || state.refresh !== refresh) return { loading: true };
  return state;
}
