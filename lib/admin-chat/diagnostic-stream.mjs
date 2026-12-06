import { cleanModelText, diagnosticSummary, isDiagnosticTool } from './diagnostic-replies.mjs';

// A provider may stop at a tool result or write another call as prose. Complete the same
// message on the wire so that history, narration and the transcript all receive the answer.
export function diagnosticStream(prompt, requestSignal) {
  const calls = new Map(),
    pending = new Map();
  let diagnostics = false,
    hasAnswer = false,
    malformed = false,
    finished = false,
    aborted = false;
  function finalize(out) {
    if (finished || aborted) return;
    finished = true;
    if (!diagnostics || (hasAnswer && !malformed)) return;
    const text = diagnosticSummary([...calls.values()], prompt),
      id = crypto.randomUUID();
    out.enqueue({ type: 'text-start', id });
    out.enqueue({ type: 'text-delta', id, delta: text });
    out.enqueue({ type: 'text-end', id });
  }
  return new TransformStream({
    transform(chunk, out) {
      if (finished) return;
      switch (chunk.type) {
        case 'tool-input-start':
        case 'tool-input-available':
        case 'tool-input-error':
          diagnostics ||= isDiagnosticTool(chunk.toolName);
          calls.set(chunk.toolCallId, {
            type: 'tool-' + chunk.toolName,
            input: chunk.input,
            state: chunk.type === 'tool-input-error' ? 'output-error' : 'input-available',
            errorText: chunk.errorText,
          });
          hasAnswer = false;
          malformed = false;
          break;
        case 'tool-output-available':
        case 'tool-output-error':
        case 'tool-output-denied': {
          const call = calls.get(chunk.toolCallId);
          if (call)
            Object.assign(call, {
              state: chunk.type.slice(5),
              output: chunk.output,
              errorText: chunk.errorText,
            });
          hasAnswer = false;
          malformed = false;
          break;
        }
        case 'text-start':
          if (diagnostics) {
            pending.set(chunk.id, '');
            return;
          }
          break;
        case 'text-delta':
          if (pending.has(chunk.id)) {
            pending.set(chunk.id, pending.get(chunk.id) + chunk.delta);
            return;
          }
          break;
        case 'text-end':
          if (pending.has(chunk.id)) {
            const clean = cleanModelText(pending.get(chunk.id));
            pending.delete(chunk.id);
            malformed ||= clean.malformed;
            if (!clean.malformed && clean.text.trim()) {
              hasAnswer = true;
              out.enqueue({ type: 'text-start', id: chunk.id });
              out.enqueue({ type: 'text-delta', id: chunk.id, delta: clean.text });
              out.enqueue(chunk);
            }
            return;
          }
          break;
        case 'error':
          if (diagnostics && [...calls.values()].some((p) => p.state.startsWith('output-'))) {
            hasAnswer = false;
            return;
          }
          break;
        case 'abort':
          if (
            !requestSignal?.aborted &&
            diagnostics &&
            [...calls.values()].some((p) => p.state.startsWith('output-'))
          ) {
            finalize(out);
            out.enqueue({ type: 'finish' });
            return;
          }
          aborted = true;
          break;
        case 'finish':
          finalize(out);
          break;
      }
      out.enqueue(chunk);
    },
    flush(out) {
      finalize(out);
    },
  });
}

export function knownDiagnostic(prompt) {
  const text = prompt.trim();
  const email =
    /^(?:find (?:the )?(?:last|latest) (?:incoming )?e-?mail from|(?:znajdź|pokaż) ostatni(?:ą wiadomość| e-?mail)(?: e-?mail)? od)\s+([^\s@<>]+@[^\s@<>]+?)[.!?]?(?:\s+(?:Show ingress, queue assignment and delivery receipts|Pokaż przyjęcie, kolejkę i potwierdzenia dostarczenia)[.!?]?)?$/iu.exec(
      text,
    );
  if (email && /^[^\s@]+@[\w.-]+\.[a-z]{2,}$/i.test(email[1]))
    return { name: 'trace_latest_email', input: { source: email[1] } };
  const voice =
    /^(?:trace (?:the )?(?:last|latest) (?:voice )?call from\s+(\+?\d{7,15})\s+(?:from )?today|(?:prześledź|pokaż) ostatnie (?:dzisiejsze )?połączenie z (?:numeru )?(\+?\d{7,15}) (?:z dzisiaj|z dziś|dzisiaj|dziś))[.!?]?$/iu.exec(
      text,
    );
  if (voice)
    return { name: 'trace_latest_voice_call', input: { source: voice[1] || voice[2] }, period: 'today' };
  const session =
    /^for ([a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12})(?: session id)?, compare sip and call control records(?:\. show the hangup cause and the last confirmed call stage)?[.!?]?$/i.exec(
      text,
    ) ||
    /^dla sesji ([a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}) porównaj rekordy SIP i Call Control\. Pokaż przyczynę rozłączenia i ostatni potwierdzony etap połączenia\.$/iu.exec(text);
  if (session) return { name: 'trace_interaction', input: { sessionId: session[1] } };
  return null;
}
