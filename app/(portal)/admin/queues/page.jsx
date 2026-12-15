"use client";
import { scheduleLoad } from "../../../../lib/schedule-load.mjs";
import { operationalStatusLabel } from "@/lib/i18n/interaction-labels.mjs";
import { useUiText } from "@/components/i18n/use-ui-text";


import { AdminPageHeader, AdminPageShell } from "@/components/contact-center/WorkspacePageLayout";
import { ConfigurationSectionPage } from "@/components/admin/ConfigurationSectionNav";
import { Fragment, useEffect, useEffectEvent, useMemo, useState } from "react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  IconChevronLeft,
  IconChevronRight,
  IconChevronsLeft,
  IconChevronsRight,
  IconEdit,
  IconTrash,
  IconStar,
  IconStarFilled,
} from "@tabler/icons-react";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { notify } from "@/components/ToastNotify";
import { Skeleton } from "@/components/ui/skeleton";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  DialogClose,
} from "@/components/ui/dialog";
import EditSheet from "@/components/queues/EditSheet";
import { Can } from "@/components/auth-provider";

export default function AdminQueuesPage() {
  const tUi = useUiText();
  const [items, setItems] = useState([]);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [total, setTotal] = useState(0);
  const [filters, setFilters] = useState({
    routingStrategy: "all",
    q: "",
  });
  const [loading, setLoading] = useState(false);
  const [editQueueId, setEditQueueId] = useState(null);
  const [showEditSheet, setShowEditSheet] = useState(false);

  function handleNewQueue() {
    setEditQueueId(null);
    setShowEditSheet(true);
  }

  const query = useMemo(() => {
    const sp = new URLSearchParams();
    sp.set("page", String(page));
    sp.set("pageSize", String(pageSize));
    if (filters.routingStrategy && filters.routingStrategy !== "all")
      sp.set("routingStrategy", filters.routingStrategy);
    if (filters.q) sp.set("q", filters.q);
    return sp.toString();
  }, [page, pageSize, filters]);

  async function load() {
    setLoading(true);
    try {
      const res = await fetch(`/api/admin/queues?${query}`, {
        cache: "no-store",
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "Failed to fetch queues");
      setItems(data.rows || []);
      setTotal(Number(data.count || 0));
    } catch (err) {
      notify({
        title: "Load failed",
        description: String(err.message || err),
        variant: "error",
      });
    } finally {
      setLoading(false);
    }
  }

  const onLoadRequest = useEffectEvent(load);
  useEffect(() => scheduleLoad(() => {
    onLoadRequest();
  }), [query]);

  async function onUpdatePriority(queueId, newPriority) {
    if (!queueId || newPriority < 1 || newPriority > 5) return;
    
    // Optimistically update UI immediately
    setItems((prevItems) =>
      prevItems.map((q) =>
        q.id === queueId ? { ...q, priority: newPriority } : q
      )
    );
    
    try {
      const res = await fetch(`/api/admin/queues/${encodeURIComponent(queueId)}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ priority: newPriority }),
      });
      
      if (!res.ok) {
        // Revert on error
        const data = await res.json();
        // Reload to get correct state
        load();
        notify({
          title: "Failed to update priority",
          description: data?.error || "Unknown error",
          variant: "error",
        });
      }
    } catch (err) {
      // Revert on error
      load();
      notify({
        title: "Failed to update priority",
        description: String(err.message || err),
        variant: "error",
      });
    }
  }

  async function onDelete(id) {
    if (!id) return;
    const r = await fetch(`/api/admin/queues/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
    if (r.ok) load();
    else {
      const d = await r.json().catch(() => ({}));
      notify({
        title: "Delete failed",
        description: d?.error || "",
        variant: "error",
      });
    }
  }

  function routingStrategyBadgeColor(strategy) {
    switch (String(strategy || "FIFO")) {
      case "FIFO":
        return "bg-blue-100 text-blue-700 dark:bg-blue-900/40 dark:text-blue-300";
      case "Skill-based":
        return "bg-green-100 text-green-700 dark:bg-green-900/40 dark:text-green-300";
      case "Priority-based":
        return "bg-purple-100 text-purple-700 dark:bg-purple-900/40 dark:text-purple-300";
      default:
        return "bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-200";
    }
  }

  const pageCount = Math.max(1, Math.ceil(total / pageSize));

  const headerActions = <>
    <Button
      variant="secondary"
      onClick={() => setFilters({ routingStrategy: "all", q: "" })}
    >{tUi("Clear")}</Button>
    <Button onClick={() => load()} disabled={loading}>
      {loading ? tUi("Loading…") : tUi("Refresh")}
    </Button>
    <Can permission="queues:create"><Button onClick={handleNewQueue} variant="default">{tUi("New Queue")}</Button></Can>
  </>;

  return (
    <AdminPageShell>
      <AdminPageHeader title={tUi("Queues")} badges={<Badge variant="secondary">{total}{tUi(" queues")}</Badge>} actions={headerActions} />
      <ConfigurationSectionPage activeId="queues">
        <div className="space-y-4">
      <Card className="w-full">
        <CardContent className="space-y-4 pt-6">
          <div className="grid grid-cols-7 gap-2 items-end">
            <div>
              <label className="text-xs">{tUi("Name")}</label>
              <Input
                value={filters.q}
                onChange={(e) =>
                  setFilters((f) => ({ ...f, q: e.target.value }))
                }
                placeholder={tUi("name, description…")}
              />
            </div>
            <div>
              <label className="text-xs">{tUi("Routing")}</label>
              <Select
                value={filters.routingStrategy || "all"}
                onValueChange={(value) =>
                  setFilters((f) => ({ ...f, routingStrategy: value }))
                }
              >
                <SelectTrigger className="w-full">
                  <SelectValue placeholder={tUi("All")} />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">{tUi("All")}</SelectItem>
                  <SelectItem value="FIFO">{tUi("FIFO")}</SelectItem>
                  <SelectItem value="Skill-based">{tUi("Skill-based")}</SelectItem>
                  <SelectItem value="Priority-based">{tUi("Priority-based")}</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div></div>
            <div></div>
            <div></div>
            <div></div>
            <div></div>
          </div>

          {loading ? (
            <div className="border rounded-md overflow-hidden p-4 space-y-2">
              <Skeleton className="h-6 w-40" />
              {[...Array(8)].map((_, i) => (
                <Skeleton key={i} className="h-10 w-full" />
              ))}
            </div>
          ) : (
            <div className="border rounded-md overflow-hidden">
              <Table className="min-w-[1000px]">
                <TableHeader>
                  <TableRow>
                    <TableHead className="px-[10px]">{tUi("Name")}</TableHead>
                    <TableHead className="px-[10px]">{tUi("Routing")}</TableHead>
                    <TableHead className="px-[10px]">{tUi("Caller ID")}</TableHead>
                    <TableHead className="px-[10px]">{tUi("Extension")}</TableHead>
                    <TableHead className="px-[10px]">{tUi("Max Wait")}</TableHead>
                    <TableHead className="px-[10px]">{tUi("Max Size")}</TableHead>
                    <TableHead className="px-[10px]">{tUi("Priority")}</TableHead>
                    <TableHead className="px-[10px]">{tUi("Enabled")}</TableHead>
                    <TableHead className="px-[10px] text-right">{tUi("Actions")}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {items.map((q) => {
                    const rowId = q.id;
                    return (
                      <Fragment key={rowId}>
                        <TableRow>
                          <TableCell className="px-[10px] text-xs whitespace-nowrap">
                            {q.name}
                          </TableCell>
                          <TableCell className="px-[10px] text-xs">
                            <Badge
                              className={
                                routingStrategyBadgeColor(q.routing_strategy) +
                                " justify-center"
                              }
                              style={{ width: "120px" }}
                              variant="outline"
                            >
                              {operationalStatusLabel(tUi, String(q.routing_strategy || "fifo").toLowerCase().replaceAll("-", "_"))}
                            </Badge>
                          </TableCell>
                          <TableCell className="px-[10px] text-xs whitespace-nowrap">
                            {q.outbound_number ? <Badge variant="outline" className="font-mono text-emerald-700 border-emerald-500/30 dark:text-emerald-300">{q.outbound_number}</Badge> : null}
                          </TableCell>
                          <TableCell className="px-[10px] text-xs whitespace-nowrap">
                            {q.extension ? <Badge variant="outline" className="font-mono text-sky-700 border-sky-500/30 dark:text-sky-300">{q.extension}</Badge> : null}
                          </TableCell>
                          <TableCell className="px-[10px] text-xs whitespace-nowrap">
                            {q.max_wait_time_secs || 0}{tUi("s")}</TableCell>
                          <TableCell className="px-[10px] text-xs whitespace-nowrap">
                            {q.max_size || 0}
                          </TableCell>
                          <TableCell className="px-[10px] text-xs whitespace-nowrap">
                            <div className="flex items-center gap-1">
                              {[1, 2, 3, 4, 5].map((level) => {
                                const currentPriority = q.priority && q.priority >= 1 && q.priority <= 5 ? q.priority : 1;
                                const filled = level <= currentPriority;
                                return (
                                  <button
                                    key={level}
                                    type="button"
                                    onClick={() => onUpdatePriority(q.id, level)}
                                    className="focus:outline-none hover:opacity-80 transition-opacity"
                                    title={tUi("Set priority level: {value0}", { value0: level })}
                                  >
                                    {filled ? (
                                      <IconStarFilled className="w-4 h-4 text-yellow-400" />
                                    ) : (
                                      <IconStar className="w-4 h-4 text-gray-300" />
                                    )}
                                  </button>
                                );
                              })}
                            </div>
                          </TableCell>
                          <TableCell className="px-[10px] text-xs">
                            {q.enabled ? tUi("YES") : tUi("NO")}
                          </TableCell>
                          <TableCell className="px-[10px] text-xs whitespace-nowrap text-right">
                            <div className="inline-flex items-center gap-2 justify-end">
                              <button
                                type="button"
                                onClick={() => {
                                  setEditQueueId(q.id);
                                  setShowEditSheet(true);
                                }}
                                className="inline-flex items-center text-telnyx-green"
                                title={tUi("Edit queue")}
                              >
                                <IconEdit className="size-4" />
                              </button>
                              <Dialog>
                                <DialogTrigger asChild>
                                  <Can permission="queues:delete"><button
                                    type="button"
                                    className="inline-flex items-center text-red-500"
                                    title={tUi("Delete queue")}
                                  >
                                    <IconTrash className="size-4" />
                                  </button></Can>
                                </DialogTrigger>
                                <DialogContent>
                                  <DialogHeader>
                                    <DialogTitle>{tUi("Delete queue?")}</DialogTitle>
                                    <DialogDescription>{tUi("This action cannot be undone. This will permanently delete the queue \"")}{q.name}&quot;.
                                    </DialogDescription>
                                  </DialogHeader>
                                  <div className="flex justify-end gap-2 pt-2">
                                    <DialogClose asChild>
                                      <Button variant="outline">{tUi("Cancel")}</Button>
                                    </DialogClose>
                                    <DialogClose asChild>
                                      <Button
                                        variant="destructive"
                                        onClick={() => onDelete(q.id)}
                                      >{tUi("Delete")}</Button>
                                    </DialogClose>
                                  </div>
                                </DialogContent>
                              </Dialog>
                            </div>
                          </TableCell>
                        </TableRow>
                      </Fragment>
                    );
                  })}
                  {items.length === 0 && (
                    <TableRow>
                      <TableCell
                        colSpan={9}
                        className="text-center py-8 text-sm text-muted-foreground"
                      >{tUi("No queues")}</TableCell>
                    </TableRow>
                  )}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
        <div className="px-6 pb-6">
          <div className="flex items-center justify-between">
            <div className="text-xs text-muted-foreground">{tUi("Total: ")}{total}</div>
            <div className="flex w-full items-center gap-8 lg:w-fit">
              <div className="hidden items-center gap-2 lg:flex">
                <Label htmlFor="rows-per-page" className="text-sm font-medium">{tUi("Rows per page")}</Label>
                <Select
                  value={`${pageSize}`}
                  onValueChange={(value) => {
                    setPageSize(Number(value));
                    setPage(1);
                  }}
                >
                  <SelectTrigger size="sm" className="w-20" id="rows-per-page">
                    <SelectValue placeholder={pageSize} />
                  </SelectTrigger>
                  <SelectContent side="top">
                    {[10, 20, 30, 40, 50].map((size) => (
                      <SelectItem key={size} value={`${size}`}>
                        {size}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="flex w-fit items-center justify-center text-sm font-medium">{tUi("Page ")}{page}{tUi(" of ")}{pageCount}
              </div>
              <div className="ml-auto flex items-center gap-2 lg:ml-0">
                <Button
                  variant="outline"
                  className="hidden h-8 w-8 p-0 lg:flex"
                  onClick={() => setPage(1)}
                  disabled={page <= 1}
                >
                  <span className="sr-only">{tUi("Go to first page")}</span>
                  <IconChevronsLeft />
                </Button>
                <Button
                  variant="outline"
                  className="size-8"
                  size="icon"
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  disabled={page <= 1}
                >
                  <span className="sr-only">{tUi("Go to previous page")}</span>
                  <IconChevronLeft />
                </Button>
                <Button
                  variant="outline"
                  className="size-8"
                  size="icon"
                  onClick={() => setPage((p) => Math.min(pageCount, p + 1))}
                  disabled={page >= pageCount}
                >
                  <span className="sr-only">{tUi("Go to next page")}</span>
                  <IconChevronRight />
                </Button>
                <Button
                  variant="outline"
                  className="hidden size-8 lg:flex"
                  size="icon"
                  onClick={() => setPage(pageCount)}
                  disabled={page >= pageCount}
                >
                  <span className="sr-only">{tUi("Go to last page")}</span>
                  <IconChevronsRight />
                </Button>
              </div>
            </div>
          </div>
        </div>
      </Card>

      {/* Edit Sheet */}
      <EditSheet
        open={showEditSheet}
        onOpenChange={setShowEditSheet}
        queueId={editQueueId}
        onSaveComplete={load}
      />
        </div>
      </ConfigurationSectionPage>
    </AdminPageShell>
  );
}
