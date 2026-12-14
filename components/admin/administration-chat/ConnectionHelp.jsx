'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import styles from './chat.module.css';
import { BookOpen, ChevronDown, CircleHelp, KeyRound, ShieldCheck } from 'lucide-react';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from '@/components/ui/sheet';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { CodeBlockCopyButton } from '@/components/ai-elements/code-block';
import { useUiText } from '@/components/i18n/use-ui-text';
import { scopeLabels } from '@/lib/i18n/mcp-scopes.mjs';

function CopyField({ label, value }) {
  const tUi = useUiText();
  const [failed, setFailed] = useState(false);
  return (
    <div className="space-y-2">
      <h3 className="font-medium">{label}</h3>
      <div className="flex items-center gap-3 rounded-lg border bg-background px-3 py-2.5">
        <code dir="ltr" className="min-w-0 flex-1 select-all break-all text-sm">
          {value}
        </code>
        <CodeBlockCopyButton
          type="button"
          code={value}
          aria-label={tUi('Copy') + ' · ' + label}
          title={tUi('Copy')}
          onCopy={() => setFailed(false)}
          onError={() => setFailed(true)}
        />
      </div>
      {failed && <p role="alert">{tUi('Could not copy connection details')}</p>}
    </div>
  );
}

function ManualRegistration({ endpoint }) {
  const tUi = useUiText();
  const [uri, setUri] = useState('');
  const [busy, setBusy] = useState(false);
  const [clientId, setClientId] = useState('');
  const [error, setError] = useState(false);

  async function register(event) {
    event.preventDefault();
    event.stopPropagation();
    if (busy || clientId || !uri.trim()) return;
    setBusy(true);
    setError(false);
    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        mode: 'same-origin',
        credentials: 'omit',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          redirect_uris: [uri.trim()],
          token_endpoint_auth_method: 'none',
          grant_types: ['authorization_code', 'refresh_token'],
          response_types: ['code'],
        }),
      });
      if (!response.ok) throw Error();
      const result = await response.json();
      if (!result.client_id) throw Error();
      setClientId(result.client_id);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }

  if (!endpoint) return <p>{tUi('Register the exact redirect URL with your OAuth provider.')}</p>;
  return (
    <form className="space-y-3" onSubmit={register}>
      <p>{tUi('If the app requires a client ID, paste its exact HTTPS or local loopback redirect URL here.')}</p>
      <label className="block space-y-1">
        <span>{tUi('OAuth redirect URL')}</span>
        <Input
          type="url"
          required
          maxLength={2048}
          value={uri}
          disabled={busy}
          placeholder="https://example.com/oauth/callback"
          onChange={(event) => {
            setUri(event.target.value);
            setClientId('');
            setError(false);
          }}
        />
      </label>
      {clientId ? (
        <>
          <CopyField label={tUi('OAuth client ID')} value={clientId} />
          <p>{tUi('Leave the client secret field empty.')}</p>
          <p>{tUi('Complete the first sign-in within 24 hours.')}</p>
        </>
      ) : (
        <Button type="submit" disabled={busy || !uri.trim()}>
          {tUi('Create client ID')}
        </Button>
      )}
      {busy && <Skeleton className="h-16 w-full" aria-busy="true" />}
      {error && <p role="alert">{tUi('Could not register the client. Check the redirect URL and try again.')}</p>}
    </form>
  );
}

export function ConnectionHelp({ workspace }) {
  const tUi = useUiText(),
    [open, setOpen] = useState(false),
    [result, setResult] = useState(null),
    [attempt, retry] = useState(0);
  const current = result?.attempt === attempt && result.workspace === workspace ? result : null;
  const { data, error } = current || {};
  useEffect(() => {
    if (!open) return;
    const c = new AbortController();
    fetch('/api/admin/administration-chat?connection=1&workspace=' + workspace, { cache: 'no-store', signal: c.signal })
      .then(async (r) => {
        if (!r.ok) throw Error();
        return r.json();
      })
      .then((info) => {
        if (!c.signal.aborted) setResult({ workspace, attempt, data: info });
      })
      .catch(() => {
        if (!c.signal.aborted) setResult({ workspace, attempt, error: true });
      });
    return () => c.abort();
  }, [open, workspace, attempt]);
  return (
    <Sheet
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) retry((n) => n + 1);
      }}
    >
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
        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 pb-6 text-sm">
          {error ? (
            <div role="alert">
              {tUi('Could not load connection settings.')}{' '}
              <Button type="button" variant="link" onClick={() => retry((n) => n + 1)}>
                {tUi('Retry')}
              </Button>
            </div>
          ) : !data ? (
            <div className="space-y-3" aria-busy="true">
              <Skeleton className="h-4 w-32" />
              <Skeleton className="h-12 w-full" />
              <Skeleton className="h-20 w-full" />
              <Skeleton className="h-4 w-1/3" />
              <Skeleton className="h-4 w-2/3" />
              <Skeleton className="h-4 w-1/2" />
              <Skeleton className="h-12 w-full" />
            </div>
          ) : !data.enabled ? (
            <p role="status" className="rounded-md border p-3">
              {tUi('Check the public Contact Center URL and OAuth provider settings.')}
            </p>
          ) : (
            <>
              <CopyField label={tUi('MCP server URL')} value={data.resource} />
              <section className="space-y-2">
                <h3 className="flex items-center gap-2 font-medium">
                  <KeyRound className="size-4 text-muted-foreground" />
                  {tUi('Authentication')}
                  <span className="rounded bg-muted px-2 py-0.5 text-xs">OAuth 2.0</span>
                </h3>
                <p className="leading-relaxed text-muted-foreground">
                  {data.registrationEndpoint
                    ? tUi(
                        'Paste the server URL into your app and choose automatic registration. Sign in to Contact Center and choose which permissions to grant.',
                      )
                    : tUi(
                        'Paste the server URL into your app and follow the sign-in instructions from your OAuth provider.',
                      )}
                </p>
              </section>
              <section className="space-y-3">
                <h3 className="flex items-center gap-2 font-medium">
                  <ShieldCheck className="size-4 text-muted-foreground" />
                  {tUi('Available permissions')}
                </h3>
                <ul className="list-disc space-y-1.5 ps-5 marker:text-muted-foreground">
                  {data.scopes.map((scope) => (
                    <li key={scope}>{tUi(scopeLabels[scope] || scope)}</li>
                  ))}
                </ul>
                <p className="text-muted-foreground">
                  {tUi('Review or revoke connections in AI Copilot → MCP access.')}
                </p>
              </section>
              <details className="group border-y">
                <summary className="flex cursor-pointer list-none items-center justify-between gap-2 py-4 font-medium">
                  {tUi('Advanced settings')}
                  <ChevronDown className="size-4 text-muted-foreground group-open:rotate-180" />
                </summary>
                <div className="space-y-4 pb-4">
                  <ManualRegistration endpoint={data.registrationEndpoint} />
                  <div className="space-y-2 border-t pt-4">
                    <p className="font-medium">OAuth 2.0 · Authorization Code · PKCE (S256)</p>
                    <div className="text-xs text-muted-foreground">{tUi('OAuth issuer')}</div>
                    <code dir="ltr" className="block break-all">
                      {data.issuer}
                    </code>
                    <div className="text-xs text-muted-foreground">{tUi('Scopes for this workspace')}</div>
                    <code dir="ltr" className="block break-words text-xs">
                      {data.scopes.join(' ')}
                    </code>
                  </div>
                </div>
              </details>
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
