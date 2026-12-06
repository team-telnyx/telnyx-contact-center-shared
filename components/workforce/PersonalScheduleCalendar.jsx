"use client";
import { useRef, useState } from 'react';
import { addDays, format, isSameDay, startOfDay } from 'date-fns';
import { ArrowDownToLine, ArrowLeftRight, CalendarDays, ChevronLeft, ChevronRight, Clock3, Globe2 } from 'lucide-react';
import { Calendar } from '@/components/ui/calendar';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Sheet, SheetContent, SheetTitle, SheetDescription } from '@/components/ui/sheet';
import { useUiText } from '@/components/i18n/use-ui-text';
import { BASE, ErrorState } from './shared';
import { activityColors, activityLabels, calendarPeriods, formatDuration, sameDayAs, weekStart } from './personal-calendar.mjs';
import ShiftTradeForm from './ShiftTradeForm';
import './personal-schedule.css';

function ActivityBar({ shift, unit, start, end, onActivity, time, tUi }) {
  const span = end - start;
  return <div className="ps-track">
    {shift.activities.map(a => {
      const left = Math.max(start, Date.parse(a.start)), right = Math.min(end, Date.parse(a.end));
      if (right <= left) return null;
      const label = tUi(activityLabels[a.type] || a.type);
      const group = a.groupId && unit?.groups?.find(g => g.id === a.groupId);
      const caption = [label, group?.name].filter(Boolean).join(' · ') + ' · ' + time.formatRange(new Date(a.start), new Date(a.end));
      return <button key={a.id} type="button" className="ps-segment" title={caption} aria-label={caption}
        style={{ left: (left - start) / span * 100 + '%', width: (right - left) / span * 100 + '%', backgroundColor: activityColors[a.type] }}
        onClick={() => onActivity(a.id)}>
        {(right - left) / span > 0.13 && <span>{group?.name || label}</span>}
      </button>;
    })}
  </div>;
}

function ShiftDetails({ shift, unit, initialActivity, tUi }) {
  const [selectedId, setSelectedId] = useState(initialActivity);
  const [trade, setTrade] = useState(false);
  const [openedAt] = useState(() => Date.now());
  const activity = shift.activities.find(a => a.id === selectedId) || shift.activities[0];
  const time = new Intl.DateTimeFormat(tUi.locale, { hour: '2-digit', minute: '2-digit' });
  const date = new Intl.DateTimeFormat(tUi.locale, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const group = unit?.groups?.find(g => g.id === activity.groupId);
  const canTrade = Boolean(unit && shift.id && !shift.locked && Date.parse(shift.start) > openedAt);
  const title = tUi(activityLabels[activity.type] || activity.type);
  return <>
    <header className="border-b bg-card px-6 pb-5 pt-6">
      <SheetDescription className="mb-1 flex items-center gap-2"><CalendarDays className="size-4" />{tUi('Shift details')}</SheetDescription>
      <SheetTitle className="pr-5 text-2xl tracking-tight">{date.formatRange(new Date(shift.start), new Date(shift.end))}</SheetTitle>
      <p className="mt-2 text-sm text-muted-foreground">{unit && unit.name + ' · '}{tUi('Revision')} {shift.revision}</p>
    </header>
    {trade ? <div className="min-h-0 flex-1 space-y-4 overflow-auto p-5 sm:p-6">
      <Button size="sm" variant="ghost" onClick={() => setTrade(false)}><ChevronLeft />{tUi('Shift details')}</Button>
      <h3 className="flex items-center gap-2 text-lg font-semibold"><ArrowLeftRight className="size-4" />{tUi('Whole-shift trade')}</h3>
      <ShiftTradeForm shift={shift} />
    </div> : <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-5 sm:p-6">
      <section className="space-y-3 rounded-xl border bg-card p-4">
        <div className="flex flex-wrap items-baseline justify-between gap-2"><span className="text-xl font-semibold tabular-nums">{time.formatRange(new Date(shift.start), new Date(shift.end))}</span><span className="text-sm text-muted-foreground">{formatDuration(shift.start, shift.end, tUi.locale)}</span></div>
        <ActivityBar shift={shift} unit={unit} start={Date.parse(shift.start)} end={Date.parse(shift.end)} onActivity={setSelectedId} time={time} tUi={tUi} />
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground"><Globe2 className="size-3.5" />{zone}{shift.timezone && shift.timezone !== zone && ' · ' + tUi('Planning timezone') + ' ' + shift.timezone}</p>
      </section>
      <section aria-live="polite" className="rounded-xl border bg-card p-4">
        <h3 className="mb-3 flex items-center gap-2 font-semibold"><span className="h-4 w-1 rounded-full" style={{ backgroundColor: activityColors[activity.type] }} />{title}</h3>
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-2 text-sm [&_dt]:text-muted-foreground [&_dd]:text-right">
          <dt>{tUi('Time')}</dt><dd>{time.formatRange(new Date(activity.start), new Date(activity.end))}</dd>
          <dt>{tUi('Duration')}</dt><dd>{formatDuration(activity.start, activity.end, tUi.locale)}</dd>
          {activity.paid != null && <><dt>{tUi('Paid')}</dt><dd>{activity.paid ? tUi('Yes') : tUi('No')}</dd></>}
          {activity.groupId && <><dt>{tUi('Workload')}</dt><dd>{group?.name || activity.groupId}</dd></>}
        </dl>
      </section>
      <section>
        <h3 className="mb-3 text-sm font-semibold">{tUi('Activities')}</h3>
        <div className="overflow-hidden rounded-xl border bg-card">
          {shift.activities.map(a => <button key={a.id} type="button" aria-pressed={a.id === activity.id} onClick={() => setSelectedId(a.id)} className="ps-activity-row">
            <time className="tabular-nums text-muted-foreground">{time.format(new Date(a.start))}</time>
            <span className="flex min-w-0 items-center gap-2 font-medium"><i className="size-2 shrink-0 rounded-full" style={{ backgroundColor: activityColors[a.type] }} />{tUi(activityLabels[a.type] || a.type)}</span>
            <span className="text-right text-muted-foreground">{formatDuration(a.start, a.end, tUi.locale)}</span>
          </button>)}
        </div>
      </section>

    </div>}
    {canTrade && !trade && <footer className="border-t bg-card p-4"><Button className="w-full" onClick={() => setTrade(true)}><ArrowLeftRight />{tUi('Find a shift trade')}</Button></footer>}
  </>;
}

export default function PersonalScheduleCalendar({ day, onDay, schedule, units = [], unitId, onRefresh, actions }) {
  const tUi = useUiText();
  const [selection, setSelection] = useState(null);
  const trigger = useRef(null);
  const shifts = schedule.shifts || [];
  const selectedShift = shifts.find(s => s.key === selection?.key);
  const week = weekStart(day);
  const days = Array.from({ length: 7 }, (_, i) => addDays(week, i));
  const { monthFrom, monthTo } = calendarPeriods(day);
  const monthShifts = shifts.filter(s => s.start < monthTo && s.end > monthFrom);
  const hours = monthShifts.reduce((sum, s) => sum + Math.min(Date.parse(s.end), Date.parse(monthTo)) - Math.max(Date.parse(s.start), Date.parse(monthFrom)), 0) / 3600000;
  const time = new Intl.DateTimeFormat(tUi.locale, { hour: '2-digit', minute: '2-digit' });
  const date = new Intl.DateTimeFormat(tUi.locale, { month: 'short', day: 'numeric' });
  const query = new URLSearchParams({ from: monthFrom, to: monthTo });
  if (unitId) query.set('unitId', unitId);
  const legend = [...new Set(monthShifts.flatMap(s => s.activities.map(a => a.type)))];
  function inspect(shift, activityId) {
    trigger.current = document.activeElement;
    setSelection({ key: shift.key, activityId });
  }
  return <section className="ps-calendar rounded-2xl border bg-card text-card-foreground" data-testid="agent-shift-schedule">
    <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3">
      <h3 className="flex items-center gap-2 text-sm font-semibold"><CalendarDays className="size-4 text-emerald-600 dark:text-emerald-400" />{tUi('Published schedules')}</h3>
      <div className="flex flex-wrap items-center gap-2">{actions}<Button asChild size="sm" variant="outline"><a href={BASE + 'me/calendar?' + query} download><ArrowDownToLine />{tUi('Download calendar')}</a></Button></div>
    </div>
    <div className="ps-layout">
      <aside className="ps-sidebar">
        <Calendar mode="single" required selected={day} month={day} onMonthChange={onDay} onSelect={v => v && onDay(v)}
          weekStartsOn={1} showOutsideDays={false} modifiers={{ scheduled: d => shifts.some(s => sameDayAs(s, d)) }}
          modifiersClassNames={{ scheduled: 'ps-scheduled' }} className="mx-auto bg-transparent p-0" />
        {schedule.loading ? <Skeleton className="mt-4 h-10 w-full" /> : schedule.shifts && <div className="ps-totals">
          <div><span>{tUi('Shifts')}</span><strong>{monthShifts.length}</strong></div>
          <div><span>{tUi('Scheduled time')}</span><strong>{new Intl.NumberFormat(tUi.locale, { style: 'unit', unit: 'hour', maximumFractionDigits: 2 }).format(hours)}</strong></div>
        </div>}
      </aside>
      <div className="min-w-0 p-4 sm:p-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <div><h4 className="text-xl font-semibold tracking-tight">{date.formatRange(days[0], days[6])}</h4>
            <p className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground"><Globe2 className="size-3.5" />{time.resolvedOptions().timeZone}</p></div>
          <div className="flex items-center gap-1">
            <Button size="icon" variant="ghost" aria-label={tUi('Previous week')} onClick={() => onDay(addDays(day, -7))}><ChevronLeft /></Button>
            <Button size="sm" variant="outline" onClick={() => onDay(new Date())}>{tUi('Today')}</Button>
            <Button size="icon" variant="ghost" aria-label={tUi('Next week')} onClick={() => onDay(addDays(day, 7))}><ChevronRight /></Button>
          </div>
        </div>
        {schedule.loading ? <div aria-busy="true" className="space-y-2">{days.map(d => <Skeleton className="h-11 w-full" key={+d} />)}</div>
          : schedule.error ? <div className="space-y-2"><ErrorState error={schedule.error} /><Button size="sm" variant="outline" onClick={onRefresh}>{tUi('Retry')}</Button></div>
          : <><div className="ps-week">{days.map(d => {
            const rows = shifts.filter(s => sameDayAs(s, d));
            return <div key={+d} className="ps-day" data-selected={isSameDay(d, day)} data-date={format(d, 'yyyy-MM-dd')}>
              <button type="button" className="ps-date" onClick={() => onDay(d)} aria-label={d.toLocaleDateString(tUi.locale, { dateStyle: 'full' })} aria-pressed={isSameDay(d, day)}>
                <span>{d.toLocaleDateString(tUi.locale, { weekday: 'short' })}</span><strong>{d.getDate()}</strong>
              </button>
              <div className="min-w-0 space-y-2">{rows.length ? rows.map(s => {
                const start = Math.max(Date.parse(s.start), +startOfDay(d)), end = Math.min(Date.parse(s.end), +addDays(startOfDay(d), 1));
                return <div key={s.key}>
                  <button className="ps-hours" type="button" onClick={() => inspect(s)}><Clock3 className="size-3" />{time.formatRange(new Date(start), new Date(end))}<ChevronRight className="size-3" /></button>
                  <ActivityBar shift={s} unit={units.find(u => u.id === s.unitId)} start={start} end={end} onActivity={id => inspect(s, id)} time={time} tUi={tUi} />
                </div>;
              }) : <span className="text-xs text-muted-foreground">{tUi('No published shift')}</span>}</div>
            </div>;
          })}</div>
            {legend.length > 0 && <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1.5 text-xs text-muted-foreground">{legend.map(type => <span key={type} className="flex items-center gap-1.5"><i className="size-2 rounded-full" style={{ backgroundColor: activityColors[type] }} />{tUi(activityLabels[type] || type)}</span>)}</div>}
          </>}
      </div>
    </div>
    <Sheet open={Boolean(selectedShift)} onOpenChange={open => { if (!open) setSelection(null); }}>
      {selectedShift && <SheetContent side="end" className="w-full gap-0 sm:max-w-md" onCloseAutoFocus={event => {
        if (trigger.current?.isConnected) { event.preventDefault(); trigger.current.focus(); }
      }}><ShiftDetails key={selectedShift.key} shift={selectedShift} unit={units.find(u => u.id === selectedShift.unitId)} initialActivity={selection.activityId} tUi={tUi} /></SheetContent>}
    </Sheet>
  </section>;
}
