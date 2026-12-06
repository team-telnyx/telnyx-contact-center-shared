'use client';
import styles from './chat.module.css';
import { useMemo } from 'react';
import { Download, Bot, CheckCircle2, CircleAlert, LoaderCircle, Paperclip, Square, Volume2, Wrench } from 'lucide-react';
import { getToolName, isToolUIPart } from 'ai';
import { Avatar, AvatarImage, AvatarFallback } from '@/components/ui/avatar';
import { useAuth } from '@/components/auth-provider';
import { getUserInitials, profileImage } from '@/lib/users/profile-image.mjs';
import { GeneratedImage } from './GeneratedImage';
import { ChatReport } from './ChatReport';
import { ConversationMeasurements } from './ConversationMeasurements';
import { Button } from '@/components/ui/button';
import { ChatCodeBlock } from '@/components/ai-elements/ChatCodeBlock';
import { Message, MessageContent, MessageFooter } from '@/components/ui/message';
import { Bubble, BubbleContent } from '@/components/ui/bubble';
import {
  MessageScrollerProvider,
  MessageScroller,
  MessageScrollerViewport,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerButton,
} from '@/components/ui/message-scroller';
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceDescription,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from '@/components/ui/trace';
import { useUiText } from '@/components/i18n/use-ui-text';
import { Answer, messageSources, Sources } from './Answer';
import { conversationFallback } from '@/lib/admin-chat/conversation-results.mjs';
import {OperationReview} from './OperationReview';
import { QueueChange } from './QueueChange';
const toolLabels = {
  list_my_calls: 'Read my calls',
  list_my_missed_offers: 'Read my missed offers',
  my_performance: 'Read my performance',
  my_schedule: 'Read my schedule',
  list_supervisor_exceptions: 'Inspect service exceptions',
  describe_supervisor_reports: 'Explore reporting data',
  generate_supervisor_report: 'Generate supervisor report',
  read_supervisor_report: 'Read report results',
  get_queue_staffing: 'Inspect queue staffing',
  generate_queue_report: 'Generate queue report',
  generate_assistant_period_report: 'Generate assistant period report',
  list_reporting_queues: 'List reporting queues',
  list_ai_assistants: 'List AI assistants',
  list_email_mailboxes: 'List email mailboxes',
  list_voice_applications: 'List voice applications',
  list_messaging_profiles: 'List messaging profiles',
  list_teams: 'List teams',
  list_skills: 'List skills',
  list_wrapup_codes: 'List wrap-up codes',
  list_schedules: 'List schedules',
  propose_queue_description: 'Prepare queue description',
  list_queues: 'List queues',
  configuration_guide: 'Configuration guide',
  web_search: 'Web search',
};

function statusOf(part) {
  if (['output-error', 'output-denied'].includes(part.state)) return 'error';
  return part.state === 'output-available' ? 'complete' : 'running';
}

function ToolTrace({ steps, sources, streaming }) {
  const tUi = useUiText();
  const calls = steps.filter(isToolUIPart);
  const statuses = calls.map(statusOf);
  const summary = statuses.includes('error') ? 'error' : statuses.includes('running') ? 'running' : 'complete';
  const Icon = summary === 'error' ? CircleAlert : summary === 'running' ? LoaderCircle : CheckCircle2;
  const statusLabel = (state) =>
    state === 'error' ? tUi('Error') : state === 'complete' ? tUi('Completed') : tUi('Running');
  return (
    <Trace>
      <TraceCollapsible>
        <TraceCollapsibleTrigger>
          <TraceLine status={summary}>
            <TraceIcon>
              <Icon className={summary === 'running' ? 'animate-spin motion-reduce:animate-none' : ''} />
            </TraceIcon>
            <TraceTitle>
              {tUi('Tool calls')} · {calls.length}
            </TraceTitle>
            <TraceDescription className={summary === 'error' ? 'text-destructive' : 'sr-only'}>
              {statusLabel(summary)}
            </TraceDescription>
          </TraceLine>
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent>
          <Trace>
            {steps.map((part, i) => {
              if (part.type === 'text')
                return (
                  <Answer key={i} text={part.text} sources={sources} streaming={streaming} />
                );
              const name = getToolName(part),
                state = statusOf(part);
              const input = part.input === undefined ? part.rawInput : part.input;
              return (
                <TraceCollapsible key={part.toolCallId}>
                  <TraceCollapsibleTrigger>
                    <TraceLine status={state}>
                      <TraceIcon>
                        <Wrench />
                      </TraceIcon>
                      <TraceTitle>{tUi(toolLabels[name] || name)}</TraceTitle>
                      <TraceDescription>{statusLabel(state)}</TraceDescription>
                    </TraceLine>
                  </TraceCollapsibleTrigger>
                  <TraceCollapsibleContent className="space-y-2 text-sm">
                    {input !== undefined && <ChatCodeBlock label={tUi('Input')} language="json"
                      code={part.input === undefined && typeof part.rawInput === 'string' ? part.rawInput : JSON.stringify(input, null, 2)} incomplete={part.state === 'input-streaming'} />}
                    {part.output !== undefined && <ChatCodeBlock label={tUi('Output')} language="json"
                      code={JSON.stringify(part.output, null, 2)} />}
                    {state === 'error' && <ChatCodeBlock label={tUi('Error')} language="text"
                      code={part.errorText || part.approval?.reason || tUi('The tool could not complete this request.')} />}
                  </TraceCollapsibleContent>
                </TraceCollapsible>
              );
            })}
          </Trace>
        </TraceCollapsibleContent>
      </TraceCollapsible>
    </Trace>
  );
}

function Turn({ message, playing, onSpeak, streaming }) {
  const tUi = useUiText();
  const { user: profile } = useAuth();
  const user = message.role === 'user';
  const parts = message.parts;
  const sources = useMemo(() => messageSources(parts), [parts]);
  const lastTool = parts.findLastIndex(isToolUIPart);
  const steps = parts.slice(0, lastTool + 1).filter((p) => isToolUIPart(p) || (p.type === 'text' && p.text));
  const answer = parts
    .slice(lastTool + 1)
    .filter((p) => p.type === 'text' && p.text)
    .map((p) => p.text)
    .join('\n\n').trim() || (!user && !streaming ? conversationFallback(parts, tUi) : '');
  const stop = playing === message.id;
  return (
    <Message align={user ? 'end' : 'start'}>
      <Avatar className="mt-0.5 size-8 shrink-0 border sm:size-9" aria-label={user ? tUi('You') : tUi('AI assistant')}>
        <AvatarImage className="object-cover" src={user ? profileImage(profile) : '/images/copilot-robot.webp'} alt={user ? (profile?.name || tUi('You')) : tUi('AI assistant')} />
        <AvatarFallback>{user ? getUserInitials(profile) : <Bot className="size-4" />}</AvatarFallback>
      </Avatar>
      <MessageContent className={user ? styles.userTurn : styles.assistantTurn}>
        {!user && steps.length > 0 && <ToolTrace steps={steps} sources={sources} streaming={streaming} />}
        {answer && (
          <Bubble variant={user ? 'secondary' : 'ghost'} align={user ? 'end' : 'start'}>
            <BubbleContent className="min-w-0">
              {user ? (
                <span className="whitespace-pre-wrap">{answer}</span>
              ) : (
                <Answer text={answer} sources={sources} streaming={streaming} />
              )}
            </BubbleContent>
          </Bubble>
        )}
        {parts
          .filter((p) => p.type === 'tool-propose_queue_description' && p.state === 'output-available' && p.output?.id)
          .map((p) => (
            <QueueChange key={p.toolCallId} proposal={p.output} disabled={streaming} />
          ))}
        {parts
          .filter((p) => p.type === 'data-attachments')
          .map((p, i) => (
            <MessageFooter key={i} className="gap-1">
              <Paperclip className="size-3" />
              {p.data.join(', ')}
            </MessageFooter>
          ))}
        {!user && parts.filter(p=>isToolUIPart(p)&&p.state==='output-available'&&getToolName(p).startsWith('propose_')&&p.output?.operationId)
          .map(p=><OperationReview key={p.toolCallId} id={p.output.operationId}/> )}
        {!user && parts.filter(p => p.type === 'tool-analyze_recent_assistant_conversations' && p.state === 'output-available' && Array.isArray(p.output?.items))
          .map(p => <ConversationMeasurements key={p.toolCallId} report={p.output} />)}
        {!user && parts.filter(p => isToolUIPart(p) && ['generate_queue_report','generate_supervisor_report'].includes(getToolName(p)) && p.state === 'output-available' && p.output?.runId)
          .map(p => <ChatReport key={p.toolCallId} runId={p.output.runId} />)}
        {!user && parts.filter(p => ['tool-export_report_document','tool-export_report_chart'].includes(p.type)
          && p.state === 'output-available' && p.output?.runId).map(({toolCallId, output}) => (
            <Button asChild variant="outline" size="sm" key={toolCallId}>
              <a download href={'/api/contact-center/ai-reporting/runs/' + encodeURIComponent(output.runId) +
                '/export?' + new URLSearchParams({format:output.format, widget:output.widget})}>
                <Download />{tUi('Download')} {output.format === 'pptx' ? 'PowerPoint' : output.format === 'docx' ? 'Word' : 'PNG'}
              </a>
            </Button>
          ))}
        {!user && parts.filter(p=>p.type==='data-generated-image').map(p=><GeneratedImage key={p.data.id} id={p.data.id} model={p.data.model}/>)}
        {!user && !streaming && parts.filter(p=>p.type==='tool-generate_image' && p.state==='output-available' && p.output?.id)
          .map(p=><GeneratedImage key={p.toolCallId} id={p.output.id} model={p.output.model}/>)}
        {!user && parts.filter(p=>p.type==='tool-render_call_app_flow' && p.state==='output-available' && p.output?.diagram)
          .map(p=><figure key={p.toolCallId} className="my-2 min-w-0">
            <figcaption className="mb-1 text-sm font-medium">{p.output.name}</figcaption>
            <Answer text={['```mermaid', p.output.diagram, '```'].join('\n')} sources={sources} streaming={false}/>
          </figure>)}
        {!user && <Sources sources={sources} />}
        {!user && answer && (
          <MessageFooter>
            <Button
              type="button"
              size="icon"
              variant="ghost"
              className="size-7"
              aria-label={stop ? tUi('Stop playback') : tUi('Read response aloud')}
              onClick={() => onSpeak(answer, message.id)}
            >
              {stop ? <Square className="size-4" /> : <Volume2 className="size-4" />}
            </Button>
          </MessageFooter>
        )}
      </MessageContent>
    </Message>
  );
}

export function Transcript({ messages, busy, onSpeak, playing }) {
  const tUi = useUiText();
  return (
    <MessageScrollerProvider autoScroll>
      <MessageScroller className="min-h-0 flex-1">
        <MessageScrollerViewport role="log" aria-label={tUi('Conversation')}>
          <MessageScrollerContent className="gap-5 px-4 pb-5 sm:px-6">
            {messages.map((message) => (
              <MessageScrollerItem key={message.id} messageId={message.id} scrollAnchor={message.role === 'user'}>
                <Turn message={message} onSpeak={onSpeak} playing={playing} streaming={busy && message.id === messages.at(-1)?.id} />
              </MessageScrollerItem>
            ))}
            {busy && (
              <span role="status" className="text-xs text-muted-foreground">
                {tUi('Responding…')}
              </span>
            )}
          </MessageScrollerContent>
        </MessageScrollerViewport>
        <MessageScrollerButton aria-label={tUi('Scroll to latest reply')} className={styles.scrollButton + " size-8 rounded-full"} />
      </MessageScroller>
    </MessageScrollerProvider>
  );
}
