'use client';
import { useEffect, useState } from 'react';
import { useAuth } from '@/components/auth-provider';

export function usePromptGroups(workspace, audience, view, locale) {
  const url =
    '/api/admin/administration-chat/prompt-groups?' +
    new URLSearchParams({ workspace, audience, view, locale });
  const { user, permissions, screens } = useAuth();
  const identity = JSON.stringify([user?.id, permissions, screens]);
  const [revision, setRevision] = useState(0);
  const [state, setState] = useState({});
  useEffect(() => {
    const controller = new AbortController();
    fetch(url, { cache: 'no-store', signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw Error();
        const { groups } = await response.json();
        if (!controller.signal.aborted) setState({ url, revision, identity, groups });
      })
      .catch(() => {
        if (!controller.signal.aborted) setState({ url, revision, identity, error: true });
      });
    return () => controller.abort();
  }, [url, revision, identity]);
  const current =
    state.url === url && state.revision === revision && state.identity === identity ? state : {};
  return { ...current, url, reload: () => setRevision((n) => n + 1) };
}
