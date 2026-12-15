"use client";
import { scheduleLoad } from "../../lib/schedule-load.mjs";
import { useCallback, useEffect, useEffectEvent, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { FormRenderer } from "@/components/forms/FormRenderer";
import { useUiText } from "@/components/i18n/use-ui-text";
export async function processFetch(url, body, headers = {}, signal) {
  const r = await fetch(url, {
    cache: "no-store",
    method: body ? "POST" : "GET",
    signal,
    headers: { "Content-Type": "application/json", ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  const b = await r.json();
  if (!r.ok) throw Error(b.error || "Request failed");
  return b;
}
export function ProcessForm({ id, onDone }) {
  const [view, setView] = useState(null),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    command = useRef(null);
  useEffect(() => {
    const ac = new AbortController();
    processFetch("/api/process-work/" + id, null, {}, ac.signal)
      .then(setView)
      .catch((e) => {
        if (!ac.signal.aborted) setError(e.message);
      });
    return () => ac.abort();
  }, [id]);
  async function save(values, complete) {
    if (busy) return;
    setBusy(true);
    setError("");
    const fields = Object.fromEntries(
      view.editable
        .filter((k) => Object.hasOwn(values, k))
        .map((k) => [k, values[k]]),
    );
    const fingerprint = JSON.stringify([view.revision, fields]);
    if (command.current?.fingerprint !== fingerprint)
      command.current = { fingerprint, id: crypto.randomUUID() };
    try {
      const r = await processFetch("/api/process-work/" + id, {
        values: fields,
        complete,
        revision: view.revision,
        commandId: command.current.id,
      });
      if (complete) onDone?.();
      else setView({ ...view, revision: r.revision, initialValues: values });
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="space-y-3">
      {error && <p role="alert">{error}</p>}
      {view ? (
        <FormRenderer
          form={view.form}
          initialValues={view.initialValues}
          editableFields={view.editable}
          submitting={busy}
          onDraft={(v) => save(v, false)}
          onSubmit={(v) => save(v, true)}
        />
      ) : (
        !error && <Skeleton className="h-28" />
      )}
    </div>
  );
}
export function AgentProcessLauncher({
  interaction,
  preferredFlow,
  autoStart = false,
}) {
  const tUi = useUiText(),
    [catalog, setCatalog] = useState(null),
    [work, setWork] = useState(null),
    [error, setError] = useState(""),
    [flow, setFlow] = useState(preferredFlow || ""),
    [input, setInput] = useState("{}"),
    [step, setStep] = useState(""),
    [busy, setBusy] = useState(false),
    [receipt, setReceipt] = useState("");
  const intent = useRef(null);
  const refresh = useCallback(async (signal) => {
    const result = await processFetch("/api/process-work", null, {}, signal);
    setWork(result);
  }, []);
  useEffect(() => {
    const ac = new AbortController();
    function failed(e) {
      if (!ac.signal.aborted) setError(e.message);
    }
    processFetch(
      "/api/processes/definitions" + (preferredFlow ? "?source=assist" : ""),
      null,
      {},
      ac.signal,
    )
      .then(setCatalog)
      .catch(failed);
    const tick = () => refresh(ac.signal).catch(failed);
    tick();
    const timer = setInterval(tick, 5000);
    return () => {
      ac.abort();
      clearInterval(timer);
    };
  }, [refresh, preferredFlow]);
  async function start() {
    setBusy(true);
    setError("");
    try {
      const args = {
          source: preferredFlow ? "assist" : "forms",
          originId:
            interaction &&
            (preferredFlow ||
              ["voice", "call"].includes(
                interaction.channel || interaction.interaction_type,
              ))
              ? interaction.id
              : null,
          data: JSON.parse(input),
        },
        fingerprint = JSON.stringify([flow, args]);
      if (intent.current?.fingerprint !== fingerprint)
        intent.current = { fingerprint, key: crypto.randomUUID() };
      const r = await processFetch(
        "/api/processes/" + encodeURIComponent(flow) + "/instances",
        args,
        { "Idempotency-Key": intent.current.key },
      );
      intent.current = null;
      setReceipt(r.id);
      await refresh();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  const autoIntent = useRef(null);
  const onStartRequest = useEffectEvent(start);
  useEffect(() => scheduleLoad(() => {
    if (
      !autoStart ||
      !preferredFlow ||
      !interaction?.id ||
      !catalog ||
      autoIntent.current === interaction.id
    )
      return;
    autoIntent.current = interaction.id;
    if (catalog.definitions.some((f) => f.flow_id === preferredFlow)) onStartRequest();
  }), [autoStart, preferredFlow, interaction?.id, catalog]);
  const active =
    step ||
    work?.work?.find((w) => w.origin_id && w.origin_id === interaction?.id)?.id;
  return (
    <section className="space-y-3 rounded-md border bg-card p-3">
      <h3 className="font-medium">{tUi("Processes")}</h3>
      {error && <p role="alert">{error}</p>}
      {(!catalog || !work) && !error && <Skeleton className="h-12" />}
      {catalog && (
        <div className="flex gap-2">
          <select
            aria-label={tUi("Process")}
            className="min-w-0 flex-1 rounded border bg-background"
            value={flow}
            onChange={(e) => setFlow(e.target.value)}
          >
            <option value="">{tUi("Select a process")}</option>
            {catalog.definitions
              .filter((f) => !preferredFlow || f.flow_id === preferredFlow)
              .map((f) => (
                <option value={f.flow_id} key={f.flow_id}>
                  {f.name}
                </option>
              ))}
          </select>
          <Button disabled={!flow || busy} onClick={start}>
            {tUi("Start process")}
          </Button>
        </div>
      )}
      {flow && (
        <details>
          <summary>{tUi("Initial data")}</summary>
          <Textarea value={input} onChange={(e) => setInput(e.target.value)} />
        </details>
      )}
      {receipt && (
        <p role="status">
          {tUi("Process started")} · {receipt}
        </p>
      )}
      {work?.work?.map((w) => (
        <Button key={w.id} variant="outline" onClick={() => setStep(w.id)}>
          {w.name}
        </Button>
      ))}
      {active && (
        <ProcessForm
          key={active}
          id={active}
          onDone={() => {
            setStep("");
            refresh().catch((e) => setError(e.message));
          }}
        />
      )}
      {work?.notices?.map((n) => (
        <p key={n.id} role="status">
          {n.message} · {n.instance_id}
        </p>
      ))}
      {work?.alerts?.map((a) => (
        <p key={a.id}>
          {tUi(a.kind === "warning" ? "SLA at risk" : "SLA breached")} ·{" "}
          {a.instance_id}
        </p>
      ))}
    </section>
  );
}
export function TaskDetail({ interaction, onChanged }) {
  const tUi = useUiText(),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  async function action(action) {
    setBusy(true);
    try {
      await processFetch(
        "/api/contact-center/task/" + interaction.id + "/actions",
        {
          action,
          offerId: interaction.offer_id,
          expectedVersion: interaction.version,
          commandId: crypto.randomUUID(),
        },
      );
      await onChanged();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="space-y-3 overflow-auto p-4">
      <h3>{interaction.from_name || tUi("Task")}</h3>
      {error && <p role="alert">{error}</p>}
      {interaction.offer_id ? (
        <div className="flex gap-2">
          <Button disabled={busy} onClick={() => action("accept")}>
            {tUi("Accept")}
          </Button>
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => action("reject")}
          >
            {tUi("Decline")}
          </Button>
        </div>
      ) : interaction.assignment_state === "wrapup" ? (
        <span>{tUi("Wrap-up")}</span>
      ) : (
        <ProcessForm
          key={interaction.id}
          id={interaction.attributes?.process_step_id}
          onDone={onChanged}
        />
      )}
    </section>
  );
}
