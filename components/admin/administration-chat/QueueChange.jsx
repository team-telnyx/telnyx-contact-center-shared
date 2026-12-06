'use client';
import { useState } from 'react';
import { CheckCircle2, CircleSlash, ShieldCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Item, ItemActions, ItemContent, ItemMedia, ItemTitle } from '@/components/ui/item';
import { useUiText } from '@/components/i18n/use-ui-text';

export function QueueChange({ proposal, disabled = false }) {
  const tUi = useUiText();
  const [state, setState] = useState(
    proposal.applied ? 'applied' : proposal.declined ? 'declined' : proposal.expired ? 'stale' : 'ready',
  );
  async function decide(approve) {
    setState('saving');
    try {
      const r = await fetch('/api/admin/administration-chat/proposals/' + encodeURIComponent(proposal.id), {
        method: approve ? 'POST' : 'DELETE',
      });
      if (!r.ok) {
        setState(r.status === 409 ? 'stale' : 'failed');
        return;
      }
      setState(approve ? 'applied' : 'declined');
    } catch {
      setState('failed');
    }
  }
  const resolved = state === 'applied' || state === 'declined';
  const Icon = resolved ? (state === 'applied' ? CheckCircle2 : CircleSlash) : ShieldCheck;
  return (
    <Item variant="outline" size="sm" className="max-w-3xl bg-card" data-decision={state}>
      <ItemMedia variant="icon">
        <Icon />
      </ItemMedia>
      <ItemContent>
        <ItemTitle>{tUi('Review queue description')}</ItemTitle>
        <p className="break-all text-sm text-muted-foreground">
          {tUi('Queue')} · {proposal.queue_id}
        </p>
        <dl className="grid gap-x-3 gap-y-1 text-sm sm:grid-cols-[auto_1fr]">
          <dt className="text-muted-foreground">{tUi('Before')}</dt>
          <dd className="whitespace-pre-wrap">{proposal.old_description || '—'}</dd>
          <dt className="text-muted-foreground">{tUi('After')}</dt>
          <dd className="whitespace-pre-wrap">{proposal.description}</dd>
        </dl>
        {state === 'stale' && (
          <p role="status">{tUi('The proposal expired or the queue changed. Request a new proposal.')}</p>
        )}
        {state === 'failed' && <p role="alert">{tUi('Could not apply the change.')}</p>}
      </ItemContent>
      <ItemActions>
        {resolved ? (
          <span role="status" className="text-sm font-medium">
            {state === 'applied' ? tUi('Applied') : tUi('Declined')}
          </span>
        ) : (
          <>
            <Button
              size="sm"
              type="button"
              variant="outline"
              disabled={disabled || state === 'stale' || state === 'saving'}
              onClick={() => decide(false)}
            >
              {tUi('Decline')}
            </Button>
            <Button
              size="sm"
              type="button"
              disabled={disabled || state === 'stale' || state === 'saving'}
              onClick={() => decide(true)}
            >
              {tUi('Apply change')}
            </Button>
          </>
        )}
      </ItemActions>
    </Item>
  );
}
