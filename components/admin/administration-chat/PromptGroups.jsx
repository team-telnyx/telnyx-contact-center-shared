'use client';

import { PromptGroupRows } from '@/components/ui/prompt-group-rows';
import {
  ChartColumn,
  Activity, ClipboardCheck, FileChartColumn, GitBranch, History, ListFilter, Megaphone, MonitorCheck, Search, ShieldCheck, Workflow,
  CalendarDays,
  ListChecks,
  Bot,
  Headset,
  BookOpen,
  Mail,
  MessageSquare,
  Network,
  Users,
} from 'lucide-react';
import { Skeleton } from '@/components/ui/skeleton';
import { usePromptGroups } from './usePromptGroups';
import { reportTemplates } from '@/lib/admin-chat/report-templates.mjs';
import { useUiText } from '@/components/i18n/use-ui-text';

const icons = {
  'interaction-diagnostics': Search,
  'flow-inspection': GitBranch,
  'workflow-inspection': Workflow,
  'presence-statuses': Activity,
  'system-audit': ShieldCheck,
  'report-exports': FileChartColumn,
  'assistant-analytics': Bot,
  monitoring: MonitorCheck,
  'team-performance': ChartColumn,
  'service-exceptions': ListFilter,
  'incident-review': History,
  staffing: Users,
  'quality-coaching': ClipboardCheck,
  'campaign-results': Megaphone,
  'assisted-service': Headset,
  'workflow-health': Workflow,
  'my-calls': Headset,
  'my-wfm': CalendarDays,
  personal: ChartColumn,
  help: BookOpen,
  reporting: ChartColumn,
  schedules: CalendarDays,
  wrapup: ListChecks,
  queues: Network,
  teams: Users,
  users: Users,
  voice: Headset,
  sms: MessageSquare,
  email: Mail,
  assistants: Bot,
  'telnyx-conversations': Bot,
};

export function PromptGroups({ onChoose, workspace = 'admin' }) {
  const tUi = useUiText();
  const { groups, error, reload } = usePromptGroups(workspace, workspace, 'chat', tUi.locale);
  if (error)
    return (
      <div role="alert" className="flex items-center gap-3 text-xs">
        {tUi('Could not load prompt groups.')}{' '}
        <button type="button" className="underline" onClick={reload}>
          {tUi('Retry')}
        </button>
      </div>
    );
  if (!groups)
    return (
      <div aria-busy="true" className="space-y-2">
        <Skeleton className="h-7 w-2/3" />
        <Skeleton className="h-6 w-1/2" />
      </div>
    );
  return (
    <PromptGroupRows
      groups={groups}
      icons={icons}
      onChoose={(prompt, group) => onChoose(
        prompt, group, reportTemplates.find((t) => t.prompt === prompt || tUi(t.prompt) === prompt)?.id,
      )}
    />
  );
}
