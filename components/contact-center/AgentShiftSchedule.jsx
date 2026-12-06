"use client";
import { useState } from 'react';
import Link from 'next/link';
import { useAuth } from '@/components/auth-provider';
import { useUiText } from '@/components/i18n/use-ui-text';
import { Button } from '@/components/ui/button';
import PersonalScheduleCalendar from '@/components/workforce/PersonalScheduleCalendar';
import { usePublishedSchedule } from '@/components/workforce/use-published-schedule';
import { useResource } from '@/components/workforce/shared';

export default function AgentShiftSchedule() {
  const { user, can, canScreen } = useAuth();
  const tUi = useUiText();
  const [day, setDay] = useState(() => new Date());
  const [refresh, setRefresh] = useState(0);
  const allowed = Boolean(user && can('workforce:self'));
  const units = useResource(allowed ? 'me/units?pageSize=100' : null, refresh);
  const schedule = usePublishedSchedule(allowed ? user.id : null, day, refresh);
  if (!allowed) return null;
  return <PersonalScheduleCalendar day={day} onDay={setDay} schedule={schedule} units={units.data?.items}
    onRefresh={() => setRefresh(n => n + 1)}
    actions={canScreen('agent.workforce') && <Button asChild size="sm" variant="ghost"><Link href="/agent/workforce">{tUi('My Workforce')}</Link></Button>} />;
}
