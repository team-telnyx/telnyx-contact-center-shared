'use client';
import styles from './chat.module.css';
import { useMemo } from 'react';
import { defaultComponents, useIsCodeFenceIncomplete } from 'streamdown';
import { ChatCodeBlock } from '@/components/ai-elements/ChatCodeBlock';
import dynamic from 'next/dynamic';
import { Skeleton } from '@/components/ui/skeleton';
import { BookOpen, ExternalLink } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card';
import { useUiText } from '@/components/i18n/use-ui-text';

const MessageResponse = dynamic(
  () => import('@/components/ai-elements/message-response').then((m) => m.MessageResponse),
  {
    loading: () => <Skeleton className="h-5 w-48 max-w-full" />,
  },
);

function referenceUrl(value) {
  if (typeof value !== 'string') return null;
  try {
    if (value.startsWith('/help/') && !value.includes('\\')) {
      const url = new URL(value, 'https://help.invalid');
      return url.pathname.startsWith('/help/') ? url.pathname + url.search + url.hash : null;
    }
    const url = new URL(value);
    return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

export function messageSources(parts) {
  const sources = new Map();
  function add(url, title, excerpt) {
    const href = referenceUrl(url);
    if (!href || sources.has(href)) return;
    const host = href.startsWith('/') ? '' : new URL(href).hostname;
    sources.set(href, { href, title: title || host || href, excerpt, host, number: sources.size + 1 });
  }
  for (const part of parts) {
    if (part.type === 'source-url') add(part.url, part.title);
    if (part.state !== 'output-available') continue;
    if (['tool-configuration_guide','tool-contact_center_help'].includes(part.type))
      add(part.output?.articleHref, part.output?.title, part.output?.summary);
    if (part.type === 'tool-web_search') {
      for (const source of part.output?.sources || []) add(source.url, source.title, source.excerpt);
    }
  }
  return sources;
}

function Citation({ source, children }) {
  const label = children || source.host || source.title;
  return (
    <HoverCard openDelay={100} closeDelay={100}>
      <HoverCardTrigger asChild>
        <Button
          variant="secondary"
          size="sm"
          asChild
          className="mx-0.5 inline-flex h-auto max-w-full gap-1 rounded-md px-1.5 py-0 align-baseline text-xs font-medium"
        >
          <a
            href={source.href}
            target={source.host ? '_blank' : undefined}
            rel="noreferrer"
            aria-label={source.number + '. ' + source.title}
          >
            <span className="truncate">{label}</span>
            <sup>{source.number}</sup>
          </a>
        </Button>
      </HoverCardTrigger>
      <HoverCardContent align="start" className="space-y-1 break-words text-sm">
        <strong>{source.title}</strong>
        {source.excerpt && <p className="line-clamp-3 text-muted-foreground">{source.excerpt}</p>}
        <a
          className="inline-flex items-center gap-1 underline"
          href={source.href}
          target={source.host ? '_blank' : undefined}
          rel="noreferrer"
        >
          {source.host || source.href}
          {source.host ? <ExternalLink className="size-3" /> : <BookOpen className="size-3" />}
        </a>
      </HoverCardContent>
    </HoverCard>
  );
}

export function Sources({ sources }) {
  const tUi = useUiText();
  if (!sources.size) return null;
  return (
    <div aria-label={tUi('Sources')} className="flex flex-wrap items-baseline gap-1 text-xs text-muted-foreground">
      <span>{tUi('Sources')}</span>
      {[...sources.values()].map((s) => (
        <Citation key={s.href} source={s} />
      ))}
    </div>
  );
}

const excludedElements = ['img'];

function MarkdownCode(props) {
  const incomplete = useIsCodeFenceIncomplete();
  const language = /(?:^|\s)language-(\S+)/.exec(props.className || '')?.[1] || 'text';
  if (!('data-block' in props) || language === 'mermaid' || typeof props.children !== 'string') {
    const Code = defaultComponents.code;
    return <Code {...props} />;
  }
  const meta = props.node?.properties?.metastring || '';
  const start = Number(/\bstartLine=(\d+)/i.exec(meta)?.[1]);
  return <ChatCodeBlock code={props.children.replace(/\n$/, '')} language={language} incomplete={incomplete}
    lineNumbers={!/\bnoLineNumbers\b/i.test(meta)} startLine={start > 0 ? start : 1} />;
}

export function Answer({ text, sources, streaming }) {
  const components = useMemo(
    () => ({
      code: MarkdownCode,
      a(props) {
        const url = referenceUrl(props.href);
        if (!url) return <>{props.children}</>;
        const source = sources.get(url);
        if (source) return <Citation source={source}>{props.children}</Citation>;
        const Link = defaultComponents.a;
        return <Link {...props} href={url} />;
      },
    }),
    [sources],
  );
  return (
    <div data-slot="message-response" className={styles.response}>
      <MessageResponse isAnimating={streaming} skipHtml disallowedElements={excludedElements} components={components}>
        {text}
      </MessageResponse>
    </div>
  );
}
