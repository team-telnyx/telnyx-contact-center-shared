"use client";

import { useEffect, useMemo, useState } from "react";
import {
  ArrowLeft,
  ChevronRight,
  Clock3,
  Mail,
  Phone,
  Activity,
  Layers,
  Maximize2,
  Minimize2,
  Search,
  UserRound,
  UsersRound,
} from "lucide-react";
import { useAuth } from "@/components/auth-provider";
import { useUiText } from "@/components/i18n/use-ui-text";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import ConversationMessagesSheet from "@/components/assistants/ConversationMessagesSheet";
import { fetchConversationByCallControlId } from "@/lib/ai/conversation-lookup.mjs";
import { channelDefinition } from "@/lib/acd/channel-registry.mjs";
import { eventTitle, EventHandler, JourneyChannels, groupJourneyDays } from "./JourneyEvent";
import { operationalStatusLabel } from "@/lib/i18n/interaction-labels.mjs";
import { InteractionChannel } from "./InteractionChannel";
import InteractionRecordPreview from "./InteractionRecordPreview";
import { ConversationReader } from "./ConversationPreview";
import JourneySummarySheet from "./JourneySummarySheet";
import JourneyFactTiles from "./JourneyFactTiles";
import { InteractionCostBreakdown, InteractionCostSkeleton } from "./AiConversationCostsTab";
import styles from "./CustomerJourney.module.css";

const endpoint = "/api/contact-center/customer-journey";

function useResource(url, attempt) {
  const [result, setResult] = useState(null);
  useEffect(() => {
    if (!url) return;
    const controller = new AbortController();
    async function read() {
      try {
        const response = await fetch(url, { signal: controller.signal, cache: "no-store" });
        if (!response.ok) throw Error();
        const data = await response.json();
        if (!controller.signal.aborted) setResult({ url, attempt, data });
      } catch {
        if (!controller.signal.aborted) setResult({ url, attempt, error: true });
      }
    }
    void read();
    return () => controller.abort();
  }, [url, attempt]);
  return url && result?.url === url && result?.attempt === attempt ? result : null;
}

function LoadingRows() {
  const tUi = useUiText();
  return (
    <div className="space-y-4 p-5" aria-busy="true" aria-label={tUi("Loading...")}>
      <Skeleton className="h-5 w-2/5" />
      <Skeleton className="h-16 w-full" />
      <Skeleton className="h-16 w-full" />
      <Skeleton className="h-16 w-4/5" />
    </div>
  );
}

function ContactAddresses({ contact }) {
  return (
    <span className={styles.addresses}>
      {contact.phones.map((phone) => (
        <span className={styles.phone} key={phone}>
          <Phone size={13} />
          <bdi>{phone}</bdi>
        </span>
      ))}
      {contact.emails.map((email) => (
        <span className={styles.email} key={email}>
          <Mail size={13} />
          <bdi>{email}</bdi>
        </span>
      ))}
    </span>
  );
}

function Directory({ value, onChange, page, onPage, type, onType, onSelect, period, attempt, refresh }) {
  const tUi = useUiText();
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), 240);
    return () => clearTimeout(timer);
  }, [value]);
  const ready = settled === value;
  const params = new URLSearchParams({ q: settled.trim(), page: String(page), type });
  const list = useResource(ready ? endpoint + "?directory=list&" + params + "&" + period : null, attempt);
  const stats = useResource(
    ready && list?.data?.contacts?.length ? endpoint + "?directory=stats&" + params + "&" + period : null,
    attempt,
  );
  const byId = new Map(stats?.data?.stats.map((row) => [row.id || row.address, row]) || []);
  return (
    <section className={styles.directory}>
      <header className={styles.directoryHead}>
        <h2>{tUi("Contacts")}</h2>
        <label className={styles.search}>
          <Search size={16} aria-hidden="true" />
          <input
            type="search"
            aria-label={tUi("Search by name, phone or email")}
            placeholder={tUi("Search by name, phone or email")}
            maxLength={254}
            value={value}
            onChange={(event) => onChange(event.target.value)}
          />
        </label>
      </header>
      <Tabs value={type} onValueChange={onType}>
        <TabsList aria-label={tUi("Contacts")} className="gap-4 px-5">
          {[
            ["all", tUi("All")],
            ["saved", tUi("Saved contacts")],
            ["unsaved", tUi("Unsaved contacts")],
          ].map(([key, label]) => (
            <TabsTrigger key={key} value={key}>
              {label}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
      <div className={styles.scroll}>
        {!ready || !list ? (
          <LoadingRows />
        ) : list.error ? (
          <p className={styles.empty} role="alert">
            {tUi("Search unavailable. Try again.")}{" "}
            <Button variant="outline" size="sm" onClick={refresh}>
              {tUi("Retry")}
            </Button>
          </p>
        ) : (
          <>
            {stats?.error && (
              <div role="alert" className={styles.warning}>
                {tUi("Interaction counts unavailable.")} <button onClick={refresh}>{tUi("Retry")}</button>
              </div>
            )}
            {(list.data.partial || stats?.data?.stats.some((row) => row.partial)) && (
              <div role="status" className={styles.warning}>
                {tUi("AI history is incomplete.")} <button onClick={refresh}>{tUi("Retry")}</button>
              </div>
            )}
            {list.data.contacts.length > 0 && (
              <table className={styles.directoryTable}>
                <thead>
                  <tr>
                    {["Contact", "Calls", "Interactions", "Channels"].map((key) => (
                      <th key={key} scope="col">
                        {tUi(key)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {list.data.contacts.map((contact) => {
                    const key = contact.id || contact.address;
                    const target = contact.id ? { contactId: contact.id } : { address: contact.address };
                    const row = byId.get(key);
                    const waiting = !stats && <Skeleton className="inline-block h-4 w-8" />;
                    const suffix = row?.partial ? "+" : "";
                    return (
                      <tr key={key} onClick={() => onSelect(target)}>
                        <th scope="row">
                          <button
                            type="button"
                            className={styles.contactLink}
                            onClick={(event) => {
                              event.stopPropagation();
                              onSelect(target);
                            }}
                          >
                            <span className={styles.directoryAvatar} aria-hidden="true">
                              {contact.id ? initialsFor(contact.name) : <UserRound size={16} />}
                            </span>
                            <span>
                              <strong>{contact.name}</strong>
                              {contact.id ? (
                                <ContactAddresses contact={contact} />
                              ) : (
                                <small className="block font-normal text-muted-foreground">
                                  {tUi("Unsaved contact")}
                                </small>
                              )}
                            </span>
                            <ChevronRight size={15} />
                          </button>
                        </th>
                        <td>{row ? row.calls + suffix : waiting || "—"}</td>
                        <td>{row ? row.interactions + suffix : waiting || "—"}</td>
                        <td>
                          <div className="flex items-center gap-1">
                            {row ? (
                              <>
                                <span>
                                  {row.channels.length}
                                  {suffix}
                                </span>
                                {row.channels.map((ch) => (
                                  <InteractionChannel key={ch} channel={ch} />
                                ))}
                              </>
                            ) : (
                              waiting || "—"
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
            {list.data.address && (
              <Button
                variant="outline"
                className="m-3"
                onClick={() => onSelect({ address: list.data.address })}
              >
                {tUi("View interactions for this address")} · {list.data.address}
              </Button>
            )}
            {!list.data.contacts.length && !list.data.address && (
              <p className={styles.empty}>{tUi("No matching contacts")}</p>
            )}
          </>
        )}
      </div>
      <footer className={styles.pager}>
        <Button size="sm" variant="outline" disabled={page === 1} onClick={() => onPage(page - 1)}>
          {tUi("Previous")}
        </Button>
        <span>
          {tUi("Page")} {page}
        </span>
        <Button
          size="sm"
          variant="outline"
          disabled={!ready || !list?.data?.hasNext}
          onClick={() => onPage(page + 1)}
        >
          {tUi("Next")}
        </Button>
      </footer>
    </section>
  );
}

function initialsFor(name) {
  return name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((word) => word[0])
    .join("")
    .toUpperCase();
}

function InteractionCosts({ item }) {
  const tUi = useUiText();
  const [attempt, setAttempt] = useState(0);
  const url = item.id
    ? "/api/contact-center/interactions/" + encodeURIComponent(item.id) + "/costs"
    : endpoint + "?" + new URLSearchParams({ costs: item.key });
  const result = useResource(url, attempt);
  if (!result) return <div className="p-4"><InteractionCostSkeleton /></div>;
  if (result.error)
    return (
      <p className={styles.empty} role="alert">
        {tUi("Billing service unavailable")}{" "}
        <Button variant="outline" size="sm" onClick={() => setAttempt((n) => n + 1)}>
          {tUi("Retry")}
        </Button>
      </p>
    );
  if (!result.data.charges.length) return <p className={styles.empty}>{tUi("Cost data not available")}</p>;
  const labels = {
    "call-session": "Voice",
    message: channelDefinition(item.channel).label,
    email: "Email",
    "room-session-event": "Video room",
    "room-session-participant-event": "Participant",
    "room-session-composition-event": "Composition",
    "room-session-recording-event": "Recording",
  };
  const groups = new Map();
  for (const charge of result.data.charges) {
    const group = groups.get(charge.currency) || { total: 0, events: [] };
    group.total += Number(charge.amount);
    if (charge.events.length) {
      group.events.push(...charge.events);
    } else {
      group.events.push({ product: tUi(labels[charge.type] || charge.type), cost: Number(charge.amount) });
    }
    groups.set(charge.currency, group);
  }
  const label = result.data.incomplete
    ? tUi("Reported charges")
    : item.channel === "voice"
      ? tUi("Total Call Cost")
      : tUi("Total Cost");
  return (
    <div className="space-y-4 p-4">
      {result.data.incomplete && (
        <p className="text-xs text-muted-foreground">{tUi("Some billing records are unavailable.")}</p>
      )}
      {[...groups].map(([currency, { total, events }]) => (
        <InteractionCostBreakdown key={currency} currency={currency} totalCost={total} events={events} label={label} />
      ))}
    </div>
  );
}

function AiHistory({ item }) {
  const tUi = useUiText();
  const [lookup, setLookup] = useState(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (item.ai_id || !item.ai_call) return;
    let active = true;
    async function resolve() {
      let result = await fetchConversationByCallControlId(item.ai_call);
      let demo = false;
      if (!result.ok && active) {
        result = await fetchConversationByCallControlId(item.ai_call, true);
        demo = result.ok;
      }
      if (active) setLookup({ conversation: result.conversation, demo, attempt });
    }
    void resolve();
    return () => {
      active = false;
    };
  }, [item.ai_call, item.ai_id, attempt]);
  const conversation = useMemo(
    () =>
      item.ai_id ? { id: item.ai_id, name: item.subject, created_at: item.created_at } : lookup?.conversation,
    [item.ai_id, item.subject, item.created_at, lookup],
  );
  if (item.ai_call && !item.ai_id && lookup?.attempt !== attempt) return <LoadingRows />;
  if (!conversation)
    return (
      <div role="status" className="p-5 text-sm">
        {tUi("AI conversation unavailable")}{" "}
        {item.ai_call && (
          <Button variant="outline" size="sm" onClick={() => setAttempt((n) => n + 1)}>
            {tUi("Retry")}
          </Button>
        )}
      </div>
    );
  return (
    <ConversationMessagesSheet
      embedded
      conversation={conversation}
      useDemoApiKey={Boolean(item.demo || lookup?.demo)}
    />
  );
}

function CampaignDetails({ item }) {
  const tUi = useUiText();
  return (
    <div className="space-y-5 overflow-auto p-5 text-sm">
      <JourneyFactTiles
        facts={[
          ["Campaign", item.campaign],
          ["Status", operationalStatusLabel(tUi, item.state)],
          ["From", item.cc_address],
          ["To", item.customer_address],
        ]}
      />
      {item.rendered_text && (
        <p dir="auto" className="whitespace-pre-wrap rounded-xl border p-4">
          {item.rendered_text}
        </p>
      )}
      {item.failure_reason && <p className="text-muted-foreground">{item.failure_reason}</p>}
    </div>
  );
}

function Details({ item, aiAllowed, contextUrl, onBack, expanded, onExpand }) {
  const tUi = useUiText();
  const { can, canScreen } = useAuth();
  const costsAllowed = !contextUrl || (can("interactions_history:read") && can("reports:read") &&
    (item.id || canScreen("supervisor.analytics.customer-journey")));
  const messaging = item.id && channelDefinition(item.channel).capabilities.conversation;
  const hasAi = aiAllowed && (item.ai_id || item.ai_call || item.ai_handled);
  const heading = !item.id && !item.attempt_id && hasAi ? tUi("AI conversation") : eventTitle(tUi, item);
  return (
    <section className={styles.detail} aria-label={tUi("Interaction details")}>
      <header className={styles.detailHead}>
        <Button
          className={styles.expand}
          type="button"
          variant="ghost"
          size="icon"
          aria-label={expanded ? tUi("Collapse") : tUi("Expand")}
          title={expanded ? tUi("Collapse") : tUi("Expand")}
          aria-expanded={expanded}
          onClick={() => onExpand(!expanded)}
        >
          {expanded ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
        </Button>
        <button type="button" className={styles.back} onClick={onBack}>
          <ArrowLeft size={16} />
          {tUi("Timeline")}
        </button>
        <div className={styles.kicker}>{tUi("Interaction details")}</div>
        <h2>{heading}</h2>
        <div className={styles.meta}>
          <Clock3 size={13} />
          {new Date(item.created_at).toLocaleString(tUi.locale, { dateStyle: "medium", timeStyle: "short" })}
          <EventHandler item={item} />
        </div>
      </header>
      {!item.id && !item.attempt_id && hasAi ? (
        <AiHistory item={item} />
      ) : (
        <Tabs defaultValue={messaging ? "conversation" : "record"} className="min-h-0 flex-1 gap-0">
          <TabsList className="flex-wrap gap-x-4 gap-y-0 px-4">
            {messaging && <TabsTrigger value="conversation">{tUi("Conversation")}</TabsTrigger>}
            <TabsTrigger value="record">{tUi("Overview")}</TabsTrigger>
            {costsAllowed && <TabsTrigger value="costs">{tUi("Costs")}</TabsTrigger>}
            {hasAi && <TabsTrigger value="ai">{tUi("AI conversation")}</TabsTrigger>}
          </TabsList>
          <TabsContent value="record" className="min-h-0 overflow-y-auto">
            {item.attempt_id ? (
              <CampaignDetails item={item} />
            ) : (
              <InteractionRecordPreview interaction={item} embedded recordUrl={contextUrl && contextUrl + "?record=" + encodeURIComponent(item.id)} />
            )}
          </TabsContent>
          {costsAllowed && <TabsContent value="costs" className="min-h-0 overflow-auto">
            <InteractionCosts item={item} />
          </TabsContent>}
          {messaging && (
            <TabsContent value="conversation" className="min-h-0">
              <ConversationReader compact workItemId={item.id} snapshotUrl={contextUrl && contextUrl + "?conversation=" + encodeURIComponent(item.id)} />
            </TabsContent>
          )}
          {hasAi && (
            <TabsContent value="ai" className="flex min-h-0 flex-col">
              <AiHistory item={item} />
            </TabsContent>
          )}
        </Tabs>
      )}
    </section>
  );
}

function History({ data, onRefresh, backButton, contextUrl, summaryUrl = contextUrl, initialSelection = null }) {
  const tUi = useUiText();
  const { can } = useAuth();
  const [selected, setSelected] = useState(initialSelection);
  const [channel, setChannel] = useState("all");
  const [mobileDetail, setMobileDetail] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [limit, setLimit] = useState(50);
  const contact = data.contact;
  const channels = [...new Set(data.items.map((item) => item.channel))];
  const items = data.items.filter((item) => channel === "all" || item.channel === channel);
  const current = items.find((item) => item.key === selected) || items[0];
  const groups = groupJourneyDays(items, limit, tUi.locale);
  return (
    <>
      <section className={styles.contact}>
        <div className={styles.avatar}>{contact.id ? initialsFor(contact.name) : <UserRound />}</div>
        <div className={styles.identity}>
          <div className="flex flex-wrap items-center gap-x-2">
            {backButton}
            {!contact.id && <span className={styles.kicker}>{tUi("Unsaved contact")}</span>}
          </div>
          <h2>{contact.name || tUi("Website visitor")}</h2>
          <ContactAddresses contact={contact} />
        </div>
        <div className={styles.contactActions}>
          <JourneySummarySheet key={channel} url={summaryUrl} contactName={contact.name || tUi("Website visitor")}
            items={items} channel={channel} aiPartial={data.aiPartial} onRefresh={onRefresh}
            mayChooseModel={!contextUrl && can("system_settings:update") && can("ai_models:read")}
            onSelect={key => {
              const index = items.findIndex(item => item.key === key);
              if (index < 0) return;
              setLimit(n => Math.max(n, index + 1));
              setSelected(key);
              setMobileDetail(true);
              requestAnimationFrame(() => {
                const row = document.querySelector('[data-journey-key="' + CSS.escape(key) + '"]');
                if (row?.getClientRects().length) {
                  row.focus({ preventScroll: true });
                  row.scrollIntoView({ block: "nearest" });
                }
              });
            }} />
          <div className={styles.contactMetrics}>
            <div className={styles.metric}>
              <Activity className={styles.metricActivity} size={19} />
              <strong>
                {data.items.length}
                {data.aiPartial && "+"}
              </strong>
              <small>{tUi("Interactions")}</small>
            </div>
            <div className={styles.metric}>
              <Layers className={styles.metricChannels} size={19} />
              <strong>
                {channels.length}
                {data.aiPartial && "+"}
              </strong>
              <small>{tUi("Channels")}</small>
            </div>
          </div>
        </div>
      </section>
      {data.shared && (
        <p role="status" className={styles.warning}>
          {tUi("Shared contact addresses are matched only when the interaction identifies this contact.")}
        </p>
      )}
      {data.aiPartial && (
        <div role="alert" className={styles.warning}>
          {tUi("AI history is incomplete.")}{" "}
          <button type="button" onClick={onRefresh}>
            {tUi("Retry")}
          </button>
        </div>
      )}
      <div
        className={styles.columns}
        data-details={mobileDetail && Boolean(current)}
        data-expanded={expanded && Boolean(current)}
        onKeyDown={(event) => {
          if (event.key === "Escape") setExpanded(false);
        }}
      >
        <section className={styles.timeline} aria-label={tUi("Interaction timeline")}>
          <header className={styles.listHead}>
            <div>
              <div className={styles.kicker}>{tUi("Customer history")}</div>
              <h2>{tUi("Interaction timeline")}</h2>
            </div>
          </header>
          <JourneyChannels channels={channels} channel={channel} setChannel={setChannel} setLimit={setLimit} />
          <div className={styles.scroll}>
            {[...groups].map(([day, rows]) => (
              <section key={day} className={styles.group}>
                <h3>{day}</h3>
                <ol>
                  {rows.map((item) => (
                    <li key={item.key}>
                      <button
                        type="button"
                        className={styles.event}
                        data-journey-key={item.key}
                        aria-pressed={current?.key === item.key}
                        onClick={() => {
                          setSelected(item.key);
                          setMobileDetail(true);
                        }}
                      >
                        <time dateTime={item.created_at}>
                          {new Date(item.created_at).toLocaleTimeString(tUi.locale, {
                            hour: "2-digit",
                            minute: "2-digit",
                          })}
                        </time>
                        <span className={styles.node}>
                          <InteractionChannel channel={item.channel} />
                        </span>
                        <span className={styles.eventBody}>
                          <strong>
                            {eventTitle(tUi, item)} <ChevronRight size={14} />
                          </strong>
                          <small>
                            {[
                              item.subject,
                              item.queue,
                              item.channel !== "voice" && operationalStatusLabel(tUi, item.direction),
                            ]
                              .filter(Boolean)
                              .join(" · ") || item.customer_address}
                          </small>
                        </span>
                        <EventHandler item={item} />
                      </button>
                    </li>
                  ))}
                </ol>
              </section>
            ))}
            {!items.length && (
              <p className={styles.empty}>
                {data.aiPartial
                  ? tUi("No interactions from the available sources")
                  : tUi("No interactions found")}
              </p>
            )}
            {items.length > limit && (
              <Button className="m-3" variant="outline" onClick={() => setLimit((n) => n + 50)}>
                {tUi("Load more")}
              </Button>
            )}
          </div>
        </section>
        {current ? (
          <Details
            key={current.key}
            item={current}
            aiAllowed={data.aiAllowed}
            contextUrl={contextUrl}
            expanded={expanded}
            onExpand={setExpanded}
            onBack={() => {
              setMobileDetail(false);
              setExpanded(false);
            }}
          />
        ) : (
          <div className={styles.detail}>
            <p className={styles.empty}>{tUi("Select an interaction to view details")}</p>
          </div>
        )}
      </div>
    </>
  );
}

export function AgentCustomerJourney({ url, workItemId, onBack, loading }) {
  const tUi = useUiText();
  const [attempt, setAttempt] = useState(0);
  const backButton = onBack && (
    <Button type="button" size="sm" variant="ghost" className="-ms-1.5 h-6 px-1.5 text-xs" onClick={onBack}>
      <ArrowLeft aria-hidden="true" />{tUi("Contacts")}
    </Button>
  );
  const result = useResource(url, attempt);
  const refresh = () => setAttempt(n => n + 1);
  return (
    <div className={styles.workspace}>
      {loading || (url && !result) ? (
        <div className={styles.startLoading}>
          {backButton}<Skeleton className="mb-3 h-20" />
          <div className={styles.columns}><LoadingRows /><LoadingRows /></div>
        </div>
      ) : !url ? (
        <div className={styles.start}><UsersRound aria-hidden="true" /><p>{tUi("Select an interaction to view details")}</p></div>
      ) : result.error ? (
        <div className={styles.start} role="alert">
          {backButton}<h2>{tUi("Customer journey unavailable")}</h2>
          <Button variant="outline" size="sm" onClick={refresh}>{tUi("Retry")}</Button>
        </div>
      ) : (
        <History key={url} data={result.data} onRefresh={refresh} contextUrl={url} backButton={backButton} initialSelection={workItemId ? "work-" + workItemId : null} />
      )}
    </div>
  );
}

export default function CustomerJourney({ filters, from, to, queue, refreshNonce }) {
  const tUi = useUiText();
  const [target, setTarget] = useState(null);
  const [value, setValue] = useState("");
  const [page, setPage] = useState(1);
  const [type, setType] = useState("all");
  const [retry, setRetry] = useState(0);
  const attempt = refreshNonce + ":" + retry;
  const valid = from && to && Date.parse(from) < Date.parse(to);
  const period = new URLSearchParams(valid ? { from, to } : {});
  if (retry || refreshNonce) period.set("revision", attempt);
  if (queue && queue !== "all") period.set("queue", queue);
  const url = valid && target ? endpoint + "?" + new URLSearchParams(target) + "&" + period : null;
  const result = useResource(url, attempt);
  const refresh = () => setRetry((n) => n + 1);
  const backButton = (
    <Button type="button" variant="ghost" size="sm" className="-ms-1.5 h-6 gap-1 px-1.5 text-xs text-muted-foreground" onClick={() => setTarget(null)}>
      <ArrowLeft aria-hidden="true" />
      {tUi("Contacts")}
    </Button>
  );
  return (
    <div className={styles.workspace}>
      {filters}
      {!valid ? (
        <p role="alert" className={styles.warning}>
          {target && backButton}
          {tUi("Select a valid date range.")}
        </p>
      ) : !target ? (
        <Directory
          value={value}
          onChange={(text) => {
            setValue(text);
            setPage(1);
          }}
          page={page}
          onPage={setPage}
          type={type}
          onType={(value) => {
            setType(value);
            setPage(1);
          }}
          onSelect={setTarget}
          period={period}
          attempt={attempt}
          refresh={refresh}
        />
      ) : !result ? (
        <div className={styles.startLoading}>
          <div className="mb-3 flex items-center gap-3">
            {backButton}
            <Skeleton className="h-20 flex-1" />
          </div>
          <div className={styles.columns}>
            <LoadingRows />
            <LoadingRows />
          </div>
        </div>
      ) : result.error ? (
        <div role="alert" className={styles.start}>
          <UsersRound size={26} />
          <h2>{tUi("Customer journey unavailable")}</h2>
          <div className="flex items-center gap-3">
            {backButton}
            <Button variant="outline" onClick={refresh}>
              {tUi("Retry")}
            </Button>
          </div>
        </div>
      ) : (
        <History key={url} data={result.data} onRefresh={refresh} backButton={backButton} summaryUrl={url} />
      )}
    </div>
  );
}
