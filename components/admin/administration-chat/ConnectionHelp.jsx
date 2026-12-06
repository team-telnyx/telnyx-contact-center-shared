'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import styles from './chat.module.css';
import { BookOpen, CircleHelp } from 'lucide-react';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from '@/components/ui/sheet';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { ChatCodeBlock } from '@/components/ai-elements/ChatCodeBlock';
import { useUiText } from '@/components/i18n/use-ui-text';
import { clientExamples } from '@/lib/admin-chat/client-examples.mjs';

export function ConnectionHelp({ workspace }) {
  const tUi = useUiText(),
    [open, setOpen] = useState(false),
    [data, setData] = useState(null),
    [error, setError] = useState(false),
    [attempt, retry] = useState(0);
  useEffect(() => {
    if (!open) return;
    const c = new AbortController();
    setData(null);
    setError(false);
    fetch('/api/admin/administration-chat?connection=1&workspace=' + workspace, { cache: 'no-store', signal: c.signal })
      .then(async (r) => {
        if (!r.ok) throw Error();
        return r.json();
      })
      .then((info) => {
        if (!c.signal.aborted) setData(info);
      })
      .catch(() => {
        if (!c.signal.aborted) setError(true);
      });
    return () => c.abort();
  }, [open, workspace, attempt]);
  const example = data ? clientExamples(data) : {};
  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger asChild>
        <Button
          type="button"
          size="icon"
          variant="ghost"
          title={tUi('Connect an MCP client')}
          aria-label={tUi('Connect an MCP client')}
        >
          <CircleHelp />
        </Button>
      </SheetTrigger>
      <SheetContent side="right" className={styles.connectionPanel}>
        <SheetHeader>
          <SheetTitle>{tUi('Connect an MCP client')}</SheetTitle>
          <SheetDescription>
            {tUi('Use AI Copilot from another application with your Contact Center account.')}
          </SheetDescription>
        </SheetHeader>
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 pb-6 text-sm">
          {error ? (
            <div role="alert">
              {tUi('Could not load connection settings.')}{' '}
              <Button type="button" variant="link" onClick={() => retry((n) => n + 1)}>
                {tUi('Retry')}
              </Button>
            </div>
          ) : !data ? (
            <div className="space-y-3" aria-busy="true">
              <Skeleton className="h-16 w-full" />
              <Skeleton className="h-8 w-2/3" />
              <Skeleton className="h-32 w-full" />
            </div>
          ) : (
            <>
              {!data.enabled && (
                <p role="status" className="rounded-md border p-3">
                  {tUi('Check the public Contact Center URL and OAuth provider settings.')}
                </p>
              )}
              {data.resource && (
                <ChatCodeBlock code={data.resource} label={tUi('MCP server URL')} lineNumbers={false} />
              )}
              {data.issuer && (
                <div>
                  <div className="text-xs font-medium text-muted-foreground">{tUi('OAuth issuer')}</div>
                  <code className="break-all">{data.issuer}</code>
                </div>
              )}
              {data.resource && (
                <>
                  <p className="font-medium">OAuth 2.0 · Authorization Code · PKCE (S256)</p>
                  <p>
                    {tUi(
                      'Sign in in your browser and approve the requested access. Each tool uses your current permissions and data scope.',
                    )}
                  </p>
                  <div>
                    <div className="text-xs font-medium text-muted-foreground">{tUi('Scopes for this workspace')}</div>
                    <div className="flex flex-wrap gap-1">
                      {data.scopes.map((scope) => (
                        <code key={scope} className="rounded bg-muted px-1.5 py-0.5 text-xs">
                          {scope}
                        </code>
                      ))}
                    </div>
                  </div>
                  <p>{tUi('Each application has its own client ID, shared by its users. Each person signs in and approves access with their own Contact Center account.')}</p>
                  <Tabs defaultValue="claudeDesktop">
                    <TabsList aria-label={tUi('MCP client')}>
                      <TabsTrigger value="claudeDesktop">Claude Desktop</TabsTrigger>
                      <TabsTrigger value="claude">Claude Code</TabsTrigger>
                      <TabsTrigger value="codex">Codex</TabsTrigger>
                      <TabsTrigger value="chatgpt">ChatGPT</TabsTrigger>
                    </TabsList>
                    <TabsContent value="claudeDesktop" className="space-y-3">
                      <p>{tUi('In Claude Desktop, add a custom connector with the MCP server URL above. Choose “Use your own OAuth client”.')}</p>
                      {data.clients.claudeDesktop ? (
                        <ChatCodeBlock label={tUi('OAuth client ID')} code={data.clients.claudeDesktop} />
                      ) : (
                        <p role="status">{tUi('Ask your identity administrator for the Claude Desktop client ID.')}</p>
                      )}
                      {data.native && <p>{tUi('Leave the client secret field empty.')}</p>}
                      <ChatCodeBlock label={tUi('OAuth redirect URL')} code={data.claudeDesktopRedirectUri} />
                    </TabsContent>
                    <TabsContent value="claude" className="space-y-3">
                      {data.clients.claude ? (
                        <ChatCodeBlock label={tUi('OAuth client ID')} code={data.clients.claude} />
                      ) : (
                        <p>
                          {tUi(
                            'Get the registered public client ID from your identity administrator and replace the placeholder.',
                          )}
                        </p>
                      )}
                      <p>
                        {tUi('Run these commands in the terminal. The second command opens browser authorization.')}
                      </p>
                      <ChatCodeBlock language="bash" code={example.claude} lineNumbers={false} />
                    </TabsContent>
                    <TabsContent value="codex" className="space-y-3">
                      {data.clients.codex ? (
                        <ChatCodeBlock label={tUi('OAuth client ID')} code={data.clients.codex} />
                      ) : (
                        <p>
                          {tUi(
                            'Get the registered public client ID from your identity administrator and replace the placeholder.',
                          )}
                        </p>
                      )}
                      <p>
                        {tUi(
                          'Add this entry to your Codex config.toml. The callback returns the browser to the local Codex client.',
                        )}
                      </p>
                      <ChatCodeBlock
                        label="$CODEX_HOME/config.toml"
                        language="toml"
                        code={example.codex}
                        lineNumbers={false}
                      />
                      <p>{tUi('Sign in with the scopes for this workspace.')}</p>
                      <ChatCodeBlock language="bash" code={example.login} lineNumbers={false} />
                    </TabsContent>
                    <TabsContent value="chatgpt" className="space-y-3">
                      <p>
                        {tUi(
                          'If Contact Center is published in your ChatGPT workspace, open it in Apps, select Connect and sign in to Contact Center.',
                        )}
                      </p>
                      <p>
                        {tUi(
                          'For a new app, a workspace administrator or authorized developer opens Workspace settings → Apps → Create, enters the MCP server URL and selects OAuth.',
                        )}
                      </p>
                      {data.clients.chatgpt ? (
                        <ChatCodeBlock label={tUi('OAuth client ID')} code={data.clients.chatgpt} lineNumbers={false} />
                      ) : (
                        <p role="status" className="rounded-md border p-3">
                          {tUi('The ChatGPT client has not been configured for this installation.')}
                        </p>
                      )}
                      <p>
                        {tUi(
                          'The installation administrator registers the exact HTTPS callback shown by ChatGPT and supplies the client secret privately during app setup. Each user authorizes their own connection.',
                        )}
                      </p>
                      {data.resource?.startsWith('http:') && (
                        <p>
                          {tUi(
                            'ChatGPT needs a reachable HTTPS endpoint or a configured Secure MCP Tunnel. This address is local.',
                          )}
                        </p>
                      )}
                    </TabsContent>
                  </Tabs>
                  <div>
                    <h3 className="font-semibold">{tUi('Test the connection')}</h3>
                    <p>
                      {tUi('Ask “Which tools can I use?” Review or revoke your connection in AI Copilot → MCP access.')}
                    </p>
                  </div>
                </>
              )}
            </>
          )}
          <Link href="/help/connect-mcp" className="inline-flex items-center gap-2 underline underline-offset-4">
            <BookOpen className="size-4" />
            {tUi('Full MCP connection guide')}
          </Link>
        </div>
      </SheetContent>
    </Sheet>
  );
}
