"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import { IconBuilding, IconLayoutSidebarRight, IconAdjustments, IconCalendarStats, IconCalendarWeek, IconChartBar, IconDatabaseImport, IconExchange, IconGauge, IconHeartbeat, IconListCheck, IconRefresh, IconTrophy } from '@tabler/icons-react';
import { SupervisorPageHeader, SupervisorPageShell } from '@/components/contact-center/SupervisorPageLayout';
import { SectionRail, SECTION_RAIL_WIDTH } from '@/components/ui/section-rail';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { useAuth } from '@/components/auth-provider';
import { useUiText } from '@/components/i18n/use-ui-text';
import { WorkforceContext, api, Choice, Empty, ErrorState, Loading, Panel, useResource } from './shared';
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet';
import './workforce.css';
import Settings from './Settings';
import Overview from './Dashboard';
import Data from './Data';
import Forecasting from './Forecasting';
import Schedules from './Schedules';
import { Analytics, Engagement, Requests, ShiftMarket } from './Operations';
const sectionDefinitions = [{
  id: 'overview',
  label: 'Dashboard',
  icon: IconGauge
}, {
  id: 'forecasting',
  label: 'Forecasting',
  icon: IconChartBar
}, {
  id: 'schedules',
  label: 'Schedules',
  icon: IconCalendarWeek
}, {
  id: 'intraday',
  label: 'Intraday',
  icon: IconHeartbeat
}, {
  id: 'requests',
  label: 'Requests',
  icon: IconListCheck
}, {
  id: 'shift-market',
  label: 'Shift market',
  icon: IconExchange
}, {
  id: 'engagement',
  label: 'Engagement',
  icon: IconTrophy
}, {
  id: 'reports',
  label: 'Reports',
  icon: IconCalendarStats
}, {
  id: 'data',
  label: 'Traffic data',
  icon: IconDatabaseImport
}, {
  id: 'settings',
  label: 'Configuration',
  icon: IconAdjustments
}];
const sections = ['overview', 'units', 'settings', 'data', 'forecasting', 'schedules', 'requests', 'shift-market', 'intraday', 'engagement', 'reports'].map(id => id === 'units' ? {id, label:'Units', icon:IconBuilding, description:'1. Create and manage planning units'} : sectionDefinitions.find(s => s.id === id));
const subscribeWidth = callback => { const media = window.matchMedia('(min-width: 1280px)'); media.addEventListener('change', callback); return () => media.removeEventListener('change', callback); };
export default function WorkforceWorkspace() {
  const t = useUiText(),
    search = useSearchParams(),
    router = useRouter(),
    {
      can,
      canScreen,
      loaded
    } = useAuth(),
    [selected, setSelected] = useState(search.get('unit') || ''), [host, setHost] = useState(null), [propertiesOpen, setPropertiesOpen] = useState(false), wide = useSyncExternalStore(subscribeWidth, () => window.innerWidth >= 1280, () => false),
    [creating, setCreating] = useState(false),
    [refresh, setRefresh] = useState(0),
    lastJobs = useRef('');
  const units = useResource(loaded ? 'units?pageSize=100' : null, refresh),
    unit = units.data?.items.find(u => u.id === selected) || units.data?.items[0],
    requested = search.get('section') || 'overview',
    visible = sections.filter(s => !loaded || canScreen('supervisor.workforce.' + s.id)),
    section = visible.some(s => s.id === requested) ? requested : visible[0]?.id || 'overview';
  const choose = id => {
      setCreating(false);
      setPropertiesOpen(false);
      router.replace('/supervisor/workforce?section=' + id + (unit ? '&unit=' + unit.id : ''), {
        scroll: false
      });
    },
    changed = () => setRefresh(v => v + 1);
  useEffect(() => {
    if (!unit?.id || !can('workforce:read')) return;
    const controller = new AbortController();
    const tick = async () => {
      try {
        const result = await api(`units/${unit.id}/jobs?pageSize=10`, {
            signal: controller.signal
          }),
          key = result.items.map(j => j.id + ':' + j.status).join('|');
        if (lastJobs.current && lastJobs.current !== key) setRefresh(v => v + 1);
        lastJobs.current = key;
      } catch {/* The foreground resource renders failures; polling never substitutes empty data. */}
    };
    const timer = setInterval(tick, 4000);
    return () => {
      clearInterval(timer);
      controller.abort();
      lastJobs.current = '';
    };
  }, [unit?.id, can]);
  const directory = useResource(unit ? `units/${unit.id}/directory` : null, refresh);
  const labels = Object.fromEntries([...(directory.data?.agents || []), ...(directory.data?.groups || []), ...(directory.data?.workPlans || [])].map(item => [item.id, item.name]));
  const props = {
    unit,
    refresh,
    onChanged: changed,
    can
  };
  const chooseUnit = item => { setSelected(item.id); setCreating(false); router.replace('/supervisor/workforce?section=' + section + '&unit=' + item.id, {scroll:false}); };
  let content;
  if (!loaded || units.loading || (unit && directory.loading)) content = <Loading />;
  else if (units.error || directory.error) content = <ErrorState error={units.error || directory.error} />;
  else if (section === 'units' || !unit) content = <Settings key={creating ? 'new' : unit?.id || 'new'} showUnits units={units.data.items} unit={creating ? undefined : unit} canConfigure={can('workforce:configure')} onChooseUnit={chooseUnit} onCreateUnit={() => {setCreating(true); setPropertiesOpen(true);}} onSaved={item => { if(item?.id) setSelected(item.id); setCreating(false); changed(); }} />;
  else if (section === 'settings') content = <Settings key={unit.id} initialTab={search.get('tab') || 'groups'} unit={unit} canConfigure={can('workforce:configure')} onSaved={changed} />;
  else if (section === 'data') content = <Data key={unit.id} {...props} />;
  else if (section === 'forecasting') content = <Forecasting key={unit.id} {...props} />;
  else if (section === 'schedules') content = <Schedules key={unit.id} {...props} />;
  else if (section === 'requests') content = <Requests key={unit.id} {...props} />;
  else if (section === 'shift-market') content = <ShiftMarket key={unit.id} {...props} />;
  else if (section === 'engagement') content = <Engagement key={unit.id} {...props} />;
  else if (['intraday', 'reports'].includes(section)) content = <Analytics key={unit.id + section} mode={section} {...props} />;
  else content = <Overview {...props} units={units.data.items} onSelect={choose} onUnit={chooseUnit} />;
  const inspector = <div ref={setHost} className="h-full min-h-0" data-testid="workforce-properties" />;
  return <WorkforceContext.Provider value={{host, labels, simulation:directory.data?.simulation, openProperties:()=>{if(!wide)setPropertiesOpen(true);}}}><SupervisorPageShell className="bg-background"><SupervisorPageHeader title={t('Workforce')} icon={IconCalendarStats} badges={<>{unit ? <Badge variant="outline">{unit.timezone}</Badge> : null}{unit?.config.sandbox ? <Badge variant="outline">{t('Sandbox · simulated planning')}</Badge> : null}</>} actions={<><div className="w-52"><Choice value={unit?.id || ''} onChange={id=>{ const item=units.data?.items.find(u=>u.id===id); if(item)chooseUnit(item); }} options={(units.data?.items || []).map(u=>({value:u.id,label:u.name}))} disabled={units.loading} /></div><Button variant="outline" size="icon" aria-label={t('Refresh Workforce')} onClick={changed}><IconRefresh className="size-4" /></Button>{!wide ? <Button variant="outline" size="icon" aria-label="Open properties" onClick={()=>setPropertiesOpen(true)}><IconLayoutSidebarRight className="size-4" /></Button>:null}</>} /><div className="grid min-h-0 flex-1 gap-3 p-3" style={{gridTemplateColumns:wide ? `${SECTION_RAIL_WIDTH} minmax(0, 1fr) 380px` : `${SECTION_RAIL_WIDTH} minmax(0, 1fr)`}}><SectionRail items={sections} activeId={section} onSelect={choose} screenGroup="supervisor.workforce" ariaLabel="Workforce sections" /><div className="min-h-0 min-w-0 overflow-hidden" data-testid="workforce-content">{content}</div>{wide ? <aside className="min-h-0 overflow-hidden rounded-2xl border bg-card shadow-sm">{inspector}</aside> : <Sheet open={propertiesOpen} onOpenChange={setPropertiesOpen}><SheetContent className="w-full max-w-md gap-0 p-0"><SheetTitle className="sr-only">Workforce properties</SheetTitle>{inspector}</SheetContent></Sheet>}</div></SupervisorPageShell></WorkforceContext.Provider>;
}
