"use client";
import { useUiText } from "@/components/i18n/use-ui-text";


import { AdminPageHeader, AdminPageShell } from "@/components/contact-center/WorkspacePageLayout";
import { AutomationsSectionPage } from "@/components/admin/AutomationsSectionNav";
import { Fragment, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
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
  IconCopy,
  IconDownload,
  IconPlus,
  IconUpload,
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
import { Can } from "@/components/auth-provider";

export default function AdminWorkflowsPage() {
  const tUi = useUiText();
  const router = useRouter();
  const [result, setResult] = useState(null);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [refresh, setRefresh] = useState(0);
  const [filters, updateFilters] = useState({
    active: "all",
    category: "all",
    q: "",
  });
  function setFilters(next) {
    setPage(1);
    updateFilters(next);
  }

  const query = useMemo(() => {
    const sp = new URLSearchParams();
    sp.set("page", String(page));
    sp.set("pageSize", String(pageSize));
    if (filters.active && filters.active !== "all")
      sp.set("isActive", filters.active);
    if (filters.category && filters.category !== "all")
      sp.set("category", filters.category);
    if (filters.q) sp.set("q", filters.q);
    return sp.toString();
  }, [page, pageSize, filters]);

  const load = () => setRefresh((value) => value + 1);
  const loading = result?.query !== query || result?.refresh !== refresh;
  const { workflows: items = [], total, categories: availableCategories = [] } = result || {};

  useEffect(() => {
    const controller = new AbortController();
    async function fetchPage() {
      try {
        const res = await fetch(`/api/admin/workflows?${query}`, {
          cache: "no-store",
          signal: controller.signal,
        });
        const data = await res.json();
        if (!res.ok || !data.ok) throw new Error("Load failed");
        if (controller.signal.aborted) return;
        // The last row may have been deleted while viewing the last page.
        if (data.page !== page) {
          setPage(data.page);
          return;
        }
        setResult({ query, refresh, workflows: data.workflows, total: data.total, categories: data.categories });
      } catch {
        if (!controller.signal.aborted) setResult({ query, refresh, failed: true });
      }
    }
    fetchPage();
    return () => controller.abort();
  }, [query, refresh, page]);

  async function onDelete(id) {
    if (!id) return;
    const r = await fetch(`/api/admin/workflows/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
    if (r.ok) {
      notify({
        title: "Workflow deleted",
        description: "The workflow has been deleted successfully.",
        variant: "success",
      });
      load();
    } else {
      const d = await r.json().catch(() => ({}));
      notify({
        title: "Delete failed",
        description: d?.error || "Failed to delete workflow",
        variant: "error",
      });
    }
  }

  async function onDuplicate(workflow) {
    try {
      const res = await fetch("/api/admin/workflows", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: `${workflow.name} (Copy)`,
          description: workflow.description,
          category: workflow.category,
          is_active: false,
          duplicate_from: workflow.id,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "Failed to duplicate workflow");
      notify({
        title: "Workflow duplicated",
        description: "The workflow has been duplicated successfully.",
        variant: "success",
      });
      load();
    } catch (err) {
      notify({
        title: "Duplicate failed",
        description: String(err.message || err),
        variant: "error",
      });
    }
  }

  async function handleExport(workflow) {
    try {
      const res = await fetch(`/api/admin/workflows/${encodeURIComponent(workflow.id)}/export`, {
        cache: "no-store",
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data?.error || "Failed to export workflow");
      }

      const blob = await res.blob();
      const url = window.URL.createObjectURL(blob);
      const link = document.createElement("a");
      const safeName = String(workflow.name || "agent_assist")
        .replace(/[^a-z0-9]/gi, "_")
        .replace(/_+/g, "_")
        .replace(/^_|_$/g, "")
        .toLowerCase();
      link.href = url;
      link.download = `${safeName || "agent_assist"}_workflow.json`;
      document.body.appendChild(link);
      link.click();
      window.URL.revokeObjectURL(url);
      document.body.removeChild(link);

      notify({
        title: "Workflow exported",
        description: "The workflow JSON bundle was downloaded without assistant settings.",
        variant: "success",
      });
    } catch (err) {
      notify({
        title: "Export failed",
        description: String(err.message || err),
        variant: "error",
      });
    }
  }

  async function handleImport() {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "application/json,.json";

    input.onchange = async (event) => {
      const file = event.target.files?.[0];
      if (!file) return;

      try {
        const bundle = JSON.parse(await file.text());
        const res = await fetch("/api/admin/workflows/import", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(bundle),
        });
        const data = await res.json();
        if (!res.ok || !data.ok) throw new Error(data?.error || "Failed to import workflow");

        notify({
          title: "Workflow imported",
          description: "Imported workflow is inactive until you review and enable it.",
          variant: "success",
        });
        load();
      } catch (err) {
        notify({
          title: "Import failed",
          description: String(err.message || err),
          variant: "error",
        });
      }
    };

    input.click();
  }

  const pageCount = Math.max(1, Math.ceil((total ?? 0) / pageSize));

  // Format date for display
  function formatDate(dateStr) {
    if (!dateStr) return "—";
    const d = new Date(dateStr);
    return d.toLocaleDateString(tUi.locale, {
      year: "numeric",
      month: "short",
      day: "numeric",
    });
  }

  const headerActions = <>
    <Can permission="workflows:import"><Button variant="outline" onClick={handleImport}>
      <IconUpload className="size-4 mr-1" />{tUi("Import")}</Button></Can>
    <Button
      variant="secondary"
      onClick={() =>
        setFilters({
          active: "all",
          category: "all",
          q: "",
        })
      }
    >{tUi("Clear")}</Button>
    <Button onClick={() => load()} disabled={loading}>
      {loading ? tUi("Loading…") : tUi("Refresh")}
    </Button>
    <Can permission="workflows:create"><Button
      onClick={() => router.push("/admin/workflows/new")}
      variant="default"
    >
      <IconPlus className="size-4 mr-1" />{tUi("New Workflow")}</Button></Can>
  </>;

  return (
    <AdminPageShell>
      <AdminPageHeader title={tUi("Workflows")} badges={loading ? <Skeleton className="h-5 w-24" /> : !result?.failed && <Badge variant="secondary">{total}{tUi(" workflows")}</Badge>} actions={headerActions} />
      <AutomationsSectionPage activeId="workflows">
      <Card className="flex h-full min-h-0 w-full flex-col overflow-hidden">
        <CardContent className="flex min-h-0 flex-1 flex-col gap-4 pt-6">
          <div className="grid shrink-0 grid-cols-3 gap-2 items-end xl:grid-cols-6">
            <div>
              <label htmlFor="workflow-search" className="text-xs">{tUi("Name")}</label>
              <Input
                id="workflow-search"
                value={filters.q}
                onChange={(e) =>
                  setFilters((f) => ({ ...f, q: e.target.value }))
                }
                placeholder={tUi("name, description…")}
              />
            </div>
            <div>
              <label htmlFor="workflow-category" className="text-xs">{tUi("Category")}</label>
              <Select
                value={filters.category || "all"}
                onValueChange={(value) =>
                  setFilters((f) => ({ ...f, category: value }))
                }
              >
                <SelectTrigger id="workflow-category" className="w-full">
                  <SelectValue placeholder={tUi("All")} />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">{tUi("All")}</SelectItem>
                  {availableCategories.map((cat) => (
                    <SelectItem key={cat} value={cat}>
                      {cat}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <label htmlFor="workflow-status" className="text-xs">{tUi("Status")}</label>
              <Select
                value={filters.active || "all"}
                onValueChange={(value) =>
                  setFilters((f) => ({ ...f, active: value }))
                }
              >
                <SelectTrigger id="workflow-status" className="w-full">
                  <SelectValue placeholder={tUi("All")} />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">{tUi("All")}</SelectItem>
                  <SelectItem value="true">{tUi("Active")}</SelectItem>
                  <SelectItem value="false">{tUi("Inactive")}</SelectItem>
                </SelectContent>
              </Select>
            </div>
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
          ) : result?.failed ? (
            <div className="flex flex-1 items-center justify-center gap-3" role="alert">
              {tUi("Load failed")}
              <Button variant="outline" size="sm" onClick={load}>{tUi("Try again")}</Button>
            </div>
          ) : (
            <div className="min-h-0 overflow-hidden rounded-md border [&>div]:max-h-full [&>div]:overflow-auto">
              <Table className="min-w-[760px] table-fixed">
                <TableHeader className="sticky top-0 z-10 bg-card">
                  <TableRow>
                    <TableHead className="px-[10px] w-[200px]">{tUi("Name")}</TableHead>
                    <TableHead className="px-[10px] w-[120px]">{tUi("Category")}</TableHead>
                    <TableHead className="px-[10px] w-[80px] text-center">{tUi("Stages")}</TableHead>
                    <TableHead className="px-[10px] w-[80px] text-center">{tUi("Items")}</TableHead>
                    <TableHead className="px-[10px] w-[80px] text-center">{tUi("Status")}</TableHead>
                    <TableHead className="px-[10px] w-[120px]">{tUi("Created")}</TableHead>
                    <TableHead className="px-[10px] w-[120px] text-right">{tUi("Actions")}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {items.map((workflow) => {
                    const rowId = workflow.id;
                    return (
                      <Fragment key={rowId}>
                        <TableRow data-workflow-id={workflow.id}>
                          <TableCell className="px-[10px] text-xs font-medium">
                            {workflow.name}
                          </TableCell>
                          <TableCell className="px-[10px] text-xs">
                            {workflow.category || "—"}
                          </TableCell>
                          <TableCell className="px-[10px] text-xs text-center">
                            <Badge variant="secondary">
                              {workflow.stages_count || 0}
                            </Badge>
                          </TableCell>
                          <TableCell className="px-[10px] text-xs text-center">
                            <Badge variant="secondary">
                              {workflow.items_count || 0}
                            </Badge>
                          </TableCell>
                          <TableCell className="px-[10px] text-xs text-center">
                            <Badge
                              variant="outline"
                              className={
                                workflow.is_active
                                  ? "border-green-500 text-green-600"
                                  : "border-gray-400 text-gray-500"
                              }
                            >
                              {workflow.is_active ? tUi("Active") : tUi("Inactive")}
                            </Badge>
                          </TableCell>
                          <TableCell className="px-[10px] text-xs text-muted-foreground">
                            {formatDate(workflow.created_at)}
                          </TableCell>
                          <TableCell className="px-[10px] text-xs whitespace-nowrap text-right">
                            <div className="inline-flex items-center gap-2 justify-end">
                              <button
                                type="button"
                                onClick={() =>
                                  router.push(`/admin/workflows/${workflow.id}`)
                                }
                                className="inline-flex items-center text-telnyx-green"
                                title={tUi("Edit workflow")}
                              >
                                <IconEdit className="size-4" />
                              </button>
                              <button
                                type="button"
                                onClick={() => onDuplicate(workflow)}
                                className="inline-flex items-center text-blue-500"
                                title={tUi("Duplicate workflow")}
                              >
                                <IconCopy className="size-4" />
                              </button>
                              <button
                                type="button"
                                onClick={() => handleExport(workflow)}
                                className="inline-flex items-center text-violet-500"
                                title={tUi("Export workflow")}
                              >
                                <IconDownload className="size-4" />
                              </button>
                              <Dialog>
                                <DialogTrigger asChild>
                                  <Can permission="workflows:delete"><button
                                    type="button"
                                    className="inline-flex items-center text-red-500"
                                    title={tUi("Delete workflow")}
                                  >
                                    <IconTrash className="size-4" />
                                  </button></Can>
                                </DialogTrigger>
                                <DialogContent>
                                  <DialogHeader>
                                    <DialogTitle>{tUi("Delete workflow?")}</DialogTitle>
                                    <DialogDescription>{tUi("This action cannot be undone. This will permanently delete the workflow \"")}{workflow.name}{tUi("\" and all its stages and items.")}</DialogDescription>
                                  </DialogHeader>
                                  <div className="flex justify-end gap-2 pt-2">
                                    <DialogClose asChild>
                                      <Button variant="outline">{tUi("Cancel")}</Button>
                                    </DialogClose>
                                    <DialogClose asChild>
                                      <Button
                                        variant="destructive"
                                        onClick={() => onDelete(workflow.id)}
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
                        colSpan={7}
                        className="text-center py-8 text-sm text-muted-foreground"
                      >{tUi("No workflows found")}</TableCell>
                    </TableRow>
                  )}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
        {loading ? <Skeleton className="mx-6 mb-6 h-8 shrink-0" /> : !result?.failed && (
        <div className="shrink-0 px-6 pb-6">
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
                  <SelectTrigger id="rows-per-page" className="w-[70px]">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="10">10</SelectItem>
                    <SelectItem value="25">25</SelectItem>
                    <SelectItem value="50">50</SelectItem>
                    <SelectItem value="100">100</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="flex items-center gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  aria-label={tUi("Go to first page")}
                  onClick={() => setPage(1)}
                  disabled={page === 1}
                >
                  <IconChevronsLeft className="h-4 w-4" />
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  aria-label={tUi("Go to previous page")}
                  onClick={() => setPage(page - 1)}
                  disabled={page === 1}
                >
                  <IconChevronLeft className="h-4 w-4" />
                </Button>
                <span className="text-sm">{tUi("Page ")}{page}{tUi(" of ")}{pageCount}
                </span>
                <Button
                  variant="outline"
                  size="sm"
                  aria-label={tUi("Go to next page")}
                  onClick={() => setPage(page + 1)}
                  disabled={page >= pageCount}
                >
                  <IconChevronRight className="h-4 w-4" />
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  aria-label={tUi("Go to last page")}
                  onClick={() => setPage(pageCount)}
                  disabled={page >= pageCount}
                >
                  <IconChevronsRight className="h-4 w-4" />
                </Button>
              </div>
            </div>
          </div>
        </div>
        )}
      </Card>
      </AutomationsSectionPage>
    </AdminPageShell>
  );
}
