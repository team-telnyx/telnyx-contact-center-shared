const tools = new Set([
  'trace_latest_email',
  'trace_latest_voice_call',
  'trace_interaction',
  'trace_provider_message',
  'search_email_inbox_evidence',
  'search_interaction_evidence',
  'analyze_ai_handoffs',
  'analyze_call_failures',
  'analyze_routing_delays',
  'analyze_delivery_discrepancies',
  'analyze_change_impact',
]);
export const isDiagnosticTool = (name) => tools.has(name);
const nameOf = (part) => (part.type === 'dynamic-tool' ? part.toolName : part.type.slice(5));
const isCall = (part) => part.type.startsWith('tool-') || part.type === 'dynamic-tool';
const pl = (prompt) =>
  /[ąćęłńóśźż]|\b(ostatni|sesji|numeru|poka[zż]|znajd[zź]|sprawd[zź]|polaczenie|raport|ile|dzisiaj|kolejki|przesledz)\b/i.test(
    prompt,
  );
const fmt = (value) =>
  String(value ?? '—')
    .replace(/[\r\n\t]/g, ' ')
    .slice(0, 200)
    .replace(/[\\`*_<>|\[\]~]/g, '\\$&');
const uniq = (a) => [...new Set(a.filter((v) => v != null && v !== ''))];
const textPart = (text) => ({ type: 'text', text });

// Textual tool instructions are unexecuted model output. Preserve documented examples inside Markdown code.
export function cleanModelText(text) {
  const segments = String(text || '').split(/(`{3,}[^]*?(?:`{3,}|$)|~{3,}[^]*?(?:~{3,}|$)|`[^`\n]*`)/g);
  let malformed = false,
    skip = false;
  const cleaned = segments
    .map((s, i) => {
      if (i % 2) return skip ? '' : s;
      return s
        .split(/(<\/?(?:tool_call|arg_key|arg_value)\b[^>]*(?:>|$))/gi)
        .map((token) => {
          if (/^<\/?(?:tool_call|arg_key|arg_value)\b/i.test(token)) {
            malformed = true;
            skip = !/^<\/tool_call\s*>$/i.test(token);
            return '';
          }
          return skip ? '' : token;
        })
        .join('');
    })
    .join('');
  return { text: cleaned, malformed };
}
// Compare call lifecycle observations only. Processing a webhook or starting an ACD saga can happen after hangup.
function lastCallStage(groups, say) {
  let last;
  function observe(at, label, source) {
    const t = new Date(at).getTime();
    if (at && Number.isFinite(t) && (!last || t > last.time)) last = { at, label, source, time: t };
  }
  for (const s of groups)
    for (const r of s.items || []) {
      const event = r.event_type || r.name;
      if (
        /^call\.(initiated|ringing|answered|enqueued|dequeued|bridged|transferred|hangup|ended)$/.test(event)
      )
        observe(r.occurred_at, event, s.source);
      if (s.source.endsWith(' CDR')) {
        observe(r.started_at, say('call started', 'rozpoczęcie połączenia'), s.source);
        observe(r.answered_at, say('call answered', 'odebranie połączenia'), s.source);
        observe(r.finished_at || r.ended_at, say('call ended', 'zakończenie połączenia'), s.source);
      }
      if (s.source === 'Routing segments' || s.source === 'Voice legs') {
        const label = r.kind || r.role;
        observe(r.started_at || r.created_at, label + ' · ' + say('started', 'rozpoczęcie'), s.source);
        observe(r.answered_at, label + ' · ' + say('answered', 'odebranie'), s.source);
        observe(r.ended_at, label + ' · ' + say('ended', 'zakończenie'), s.source);
      }
      if (
        s.source === 'ACD events' &&
        /^work_item_(created|queued|offered|answered|ended|completed|abandoned)$/.test(r.type)
      )
        observe(r.occurred_at, r.type, s.source);
    }
  return last;
}
export function diagnosticSummary(parts, prompt = '') {
  const calls = parts.filter((p) => isCall(p) && isDiagnosticTool(nameOf(p)));
  if (!calls.length) return '';
  const say = (en, polish) => (pl(prompt) ? polish : en);
  const lines = [],
    field = (label, value) => lines.push('- ' + label + ': ' + value);
  const none = say('no matching records', 'brak pasujących rekordów');
  const absent = say('not recorded', 'brak zapisu');
  const unavailable = say('unavailable', 'niedostępne');
  const date = (v) => (v && Number.isFinite(new Date(v).getTime()) ? fmt(new Date(v).toISOString()) : absent);
  const status = (s) =>
    s.status === 'no_matching_records'
      ? none
      : s.status === 'observed'
        ? String(s.items?.length ?? 0)
        : fmt(s.status) + (s.httpStatus ? ' (HTTP ' + fmt(s.httpStatus) + ')' : '');
  function coverage(sources) {
    for (const s of sources || [])
      if (!['no_matching_records', 'observed', 'searched'].includes(s.status))
        field(fmt(s.source || s.mailbox), status(s));
  }
  function trace(out) {
    const groups = [
      ...(out.sources || []),
      ...(out.linkedWork?.details || []).flatMap((d) => d.sources || []),
    ];
    field(
      say('Trace', 'Ślad'),
      fmt(
        out.sessionId ||
          out.work?.provider_session_id ||
          out.work?.work_item_id ||
          out.callControlId ||
          out.conversation?.id,
      ),
    );
    const segments = groups.filter((s) => s.source === 'Routing segments').flatMap((s) => s.items || []);
    for (const s of segments.filter((s) => s.kind === 'queue_wait')) {
      const wait = s.ended_at && s.started_at ? Date.parse(s.ended_at) - Date.parse(s.started_at) : null;
      field(
        say('Queue', 'Kolejka'),
        [
          fmt(s.queue || s.queue_id),
          Number.isFinite(wait) && wait >= 0 ? wait / 1000 + ' s' : null,
          fmt(s.outcome),
        ]
          .filter(Boolean)
          .join(' · '),
      );
    }
    const agents = uniq(
      segments.filter((s) => s.kind === 'agent' && s.answered_at).map((s) => s.agent || s.agent_id),
    );
    field(
      say('Confirmed answering agent', 'Potwierdzony odbiór przez agenta'),
      agents.length ? agents.map(fmt).join(', ') : absent,
    );
    for (const s of groups.filter((s) => s.source.endsWith(' CDR'))) {
      const causes = uniq(
        s.items.flatMap((r) => [r.hangup_cause, r.sip_invite_failure_status, r.hangup_code]),
      ).map(fmt);
      field(fmt(s.source), [status(s), ...causes].join(' · '));
    }
    const ending = lastCallStage(groups, say);
    field(
      say('Last observed stage', 'Ostatni zarejestrowany etap'),
      ending ? [date(ending.at), fmt(ending.label), fmt(ending.source)].join(' · ') : absent,
    );
    if (groups.some((s) => s.nextPage) || out.timeline?.omittedOnThisPage)
      lines.push(
        say('Additional evidence is paginated.', 'Dalsze rekordy są dostępne na kolejnych stronach.'),
      );
    coverage(groups);
  }
  const done = calls.filter((p) => p.state === 'output-available' && p.output);
  const part = done.at(-1),
    o = part?.output;
  if (part)
    switch (nameOf(part)) {
      case 'trace_latest_email': {
        lines.push(
          o.latest
            ? say('**Latest observed incoming email**', '**Ostatnia zarejestrowana wiadomość przychodząca**')
            : say(
                'No matching email was found in the records checked.',
                'W sprawdzonych rekordach nie znaleziono wiadomości.',
              ),
        );
        const m = o.latest;
        if (m) {
          field(say('Sender', 'Nadawca'), fmt(o.source));
          field(say('Inbox', 'Skrzynka'), fmt(m.mailbox));
          field(say('Received', 'Otrzymano'), date(m.at));
          field(
            say('Contact Center admission', 'Przyjęcie przez Contact Center'),
            m.workItemId && !m.admittedAt
              ? say('confirmed, timestamp unavailable', 'potwierdzone, brak czasu przyjęcia')
              : date(m.admittedAt),
          );
          field(
            say('Queue', 'Kolejka'),
            uniq(m.queuePath.map((x) => x.queue))
              .map(fmt)
              .join(' → ') || absent,
          );
          field(
            say('Delivery receipts', 'Potwierdzenia dostarczenia'),
            m.receipts.length
              ? m.receipts.map((r) => fmt(r.status) + ' · ' + date(r.occurred_at)).join(', ')
              : absent,
          );
        }
        field(
          say('Inboxes checked', 'Przeszukane skrzynki'),
          o.sources.filter((s) => s.status === 'searched').length + '/' + o.sources.length,
        );
        coverage(o.sources);
        break;
      }
      case 'trace_latest_voice_call':
        if (o.trace) trace(o.trace);
        else
          lines.push(
            say(
              'No matching call was found in the records checked.',
              'W sprawdzonych rekordach nie znaleziono połączenia.',
            ),
          );
        field(say('Search interval (UTC)', 'Zakres wyszukiwania (UTC)'), date(o.from) + ' – ' + date(o.to));
        coverage(o.sources);
        break;
      case 'trace_interaction':
        trace(o);
        break;
      case 'search_email_inbox_evidence':
        field(
          say('Matching email records on this page', 'Pasujące wiadomości na tej stronie'),
          String(o.items.length),
        );
        for (const row of o.items.slice(0, 5)) field(date(row.received_at || row.created_at), fmt(row.id));
        if (o.nextCursor)
          lines.push(say('More inbox records are available.', 'Dostępne są kolejne rekordy skrzynki.'));
        break;
      case 'search_interaction_evidence':
        for (const s of o.sources || []) field(fmt(s.source), status(s));
        break;
      case 'trace_provider_message':
        field(say('Message', 'Wiadomość'), fmt(o.message?.id || part.input?.messageId));
        field(
          say('Status', 'Status'),
          fmt(
            o.message?.status ||
              o.delivery
                ?.map((d) => d.status)
                .filter(Boolean)
                .join(', ') ||
              absent,
          ),
        );
        break;
      case 'analyze_ai_handoffs':
        field(
          say(
            'Conversations / transfer attempts / queue entries / answered',
            'Rozmowy / przekazania / wejścia do kolejki / odebrane',
          ),
          [o.counts.eligible, o.counts.transferAttempted, o.counts.enteredQueue, o.counts.answered].join(
            ' / ',
          ),
        );
        for (const h of o.handoffs.slice(0, 10))
          for (const v of h.visits)
            field(
              fmt(v.queue),
              [
                v.waitMs == null ? absent : v.waitMs / 1000 + ' s',
                fmt(v.outcome),
                fmt(v.agent || absent),
              ].join(' · '),
            );
        break;
      case 'analyze_call_failures':
        field(
          say('Observed sessions and unlinked work', 'Zaobserwowane sesje i niepowiązane interakcje'),
          o.observed,
        );
        field(say('Sessions with an incident', 'Sesje z incydentem'), o.incidentSessions);
        for (const r of o.incidents.slice(0, 5))
          field(
            fmt(r.sessionOrWorkId),
            [r.lastStage, r.sipStatus, r.hangupCause].filter(Boolean).map(fmt).join(' · '),
          );
        break;
      case 'analyze_routing_delays':
        for (const [stage, v] of Object.entries(o.stages))
          field(fmt(stage), `n=${v.samples} · p50 ${v.p50Ms ?? '—'} ms · p95 ${v.p95Ms ?? '—'} ms`);
        break;
      case 'analyze_delivery_discrepancies':
        field(
          say('Outbound messages / receipts compared', 'Wiadomości wychodzące / sprawdzone potwierdzenia'),
          o.localOutboundMessages + ' / ' + o.providerReceiptsCompared,
        );
        for (const [kind, count] of Object.entries(o.counts)) field(fmt(kind), count);
        field(say('Outstanding callbacks', 'Oczekujące callbacki'), o.webhookIngress.outstandingNow);
        break;
      case 'analyze_change_impact':
        field(say('Change time', 'Czas zmiany'), date(o.change.at));
        field(
          say('Volume before / after', 'Wolumen przed zmianą / po zmianie'),
          o.before.volume + ' / ' + o.after.volume,
        );
        field(
          say('Change in p95', 'Zmiana p95'),
          o.p95DifferenceMs == null ? absent : o.p95DifferenceMs + ' ms',
        );
        break;
    }
  const errors = calls.filter((p) => p.state === 'output-error' || p.state === 'output-denied');
  for (const name of uniq(errors.map(nameOf))) {
    const items = errors.filter((p) => nameOf(p) === name);
    field(
      fmt(name),
      say('failed attempts', 'nieudane próby') +
        ' · ' +
        items.length +
        ' · ' +
        (items.at(-1).errorText && items.at(-1).errorText !== 'The AI request failed. Please try again.'
          ? fmt(items.at(-1).errorText)
          : unavailable),
    );
  }
  if (errors.length && nameOf(errors.at(-1)) === 'search_email_inbox_evidence')
    lines.push(
      say(
        'The failed inbox lookups leave provider delivery unverified.',
        'Nieudane odczyty skrzynek pozostawiają dostarczenie po stronie operatora bez potwierdzenia.',
      ),
    );
  return (
    lines.join('\n') ||
    say(
      'The diagnostic request ended before a result was received.',
      'Zapytanie diagnostyczne zakończyło się przed otrzymaniem wyniku.',
    )
  );
}

export function repairDiagnosticMessage(message, prompt = '') {
  if (message.role !== 'assistant') return message;
  const last = message.parts.findLastIndex(isCall);
  let malformed = false;
  const parts = message.parts.map((p, i) => {
    if (p.type !== 'text') return p;
    const clean = cleanModelText(p.text);
    if (clean.malformed && i > last) malformed = true;
    return clean.malformed ? { ...p, text: clean.text } : p;
  });
  const answer = parts.slice(last + 1).some((p) => p.type === 'text' && p.text.trim());
  if (!answer || malformed) {
    const summary = diagnosticSummary(parts, prompt);
    if (summary)
      return {
        ...message,
        parts: [...parts.filter((p, i) => i <= last || p.type !== 'text'), textPart(summary)],
      };
  }
  return { ...message, parts };
}
export function repairDiagnosticHistory(messages) {
  let prompt = '';
  return messages.map((m) => {
    if (m.role === 'user')
      prompt = m.parts
        .filter((p) => p.type === 'text')
        .map((p) => p.text)
        .join(' ');
    return repairDiagnosticMessage(m, prompt);
  });
}
