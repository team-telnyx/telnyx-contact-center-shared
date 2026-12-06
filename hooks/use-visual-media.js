"use client";
import { useEffect, useState } from 'react';

export function useVisualMedia(callControlId, enabled = true) {
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState({ key: null, loading: true, data: null, error: false });
  const key = `${callControlId}:${attempt}`;
  useEffect(() => {
    if (!callControlId || !enabled) return;
    const abort = new AbortController();
    (async () => {
      try {
        const response = await fetch('/api/contact-center/visual-media?' + new URLSearchParams({ callControlId }), { signal: abort.signal, cache: 'no-store' });
        // A non-Visual call has no archive, which is different from a failed request.
        if (response.status === 404) { if (!abort.signal.aborted) setState({ key, loading: false, data: null, error: false }); return; }
        if (!response.ok) throw Error('Unavailable');
        const data = await response.json();
        if (!data.ok || !Array.isArray(data.images)) throw Error('Invalid response');
        if (!abort.signal.aborted) setState({ key, loading: false, data, error: false });
      } catch { if (!abort.signal.aborted) setState({ key, loading: false, data: null, error: true }); }
    })();
    return () => abort.abort();
  }, [callControlId, enabled, key]);
  if (!callControlId || !enabled) return { loading: false, data: null, error: false, retry: () => {} };
  const current = state.key === key ? state : { loading: Boolean(callControlId && enabled), data: null, error: false };
  return { ...current, retry: () => setAttempt(a => a + 1) };
}
