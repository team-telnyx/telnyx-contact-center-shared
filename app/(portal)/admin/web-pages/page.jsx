"use client";
import { scheduleLoad } from "../../../../lib/schedule-load.mjs";
import { useUiText } from "@/components/i18n/use-ui-text";


import { AdminPageHeader, AdminPageShell } from "@/components/contact-center/WorkspacePageLayout";
import { ConfigurationSectionPage } from "@/components/admin/ConfigurationSectionNav";
import { Fragment, useEffect, useState } from "react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { IconEdit, IconTrash, IconPlus } from "@tabler/icons-react";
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
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  DialogClose,
} from "@/components/ui/dialog";
import WebPageEditSheet from "@/components/web-pages/EditSheet";
import { Can } from "@/components/auth-provider";

export default function AdminWebPagesPage() {
  const tUi = useUiText();
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(false);
  const [editPageId, setEditPageId] = useState(null);
  const [showEditSheet, setShowEditSheet] = useState(false);

  function handleNewPage() {
    setEditPageId(null);
    setShowEditSheet(true);
  }

  async function load() {
    setLoading(true);
    try {
      const res = await fetch("/api/admin/web-pages", {
        cache: "no-store",
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "Failed to fetch web pages");
      setItems(data.pages || []);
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

  useEffect(() => scheduleLoad(() => {
    load();
  }), []);

  async function onDelete(id) {
    if (!id) return;
    const r = await fetch(`/api/admin/web-pages/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
    if (r.ok) {
      notify({ title: "Web page deleted", variant: "success" });
      load();
    } else {
      const d = await r.json().catch(() => ({}));
      notify({
        title: "Delete failed",
        description: d?.error || "",
        variant: "error",
      });
    }
  }

  const headerActions = <>
    <Button
      variant="secondary"
      onClick={() => load()}
      disabled={loading}
    >
      {loading ? tUi("Loading…") : tUi("Refresh")}
    </Button>
    <Can permission="web_pages:create"><Button onClick={handleNewPage}>
      <IconPlus className="size-4 mr-2" />{tUi("New Web Page")}</Button></Can>
  </>;

  return (
    <AdminPageShell>
      <AdminPageHeader title={tUi("Web Pages")} badges={<Badge variant="secondary">{items.length}{tUi(" pages")}</Badge>} actions={headerActions} />
      <ConfigurationSectionPage activeId="web-pages">
        <div className="space-y-4">
      <Card className="w-full">
        <CardContent className="space-y-4 pt-6">

          {loading ? (
            <div className="border rounded-md overflow-hidden p-4 space-y-2">
              <Skeleton className="h-6 w-40" />
              {[...Array(5)].map((_, i) => (
                <Skeleton key={i} className="h-10 w-full" />
              ))}
            </div>
          ) : (
            <div className="border rounded-md overflow-hidden">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="px-[10px]">{tUi("Name")}</TableHead>
                    <TableHead className="px-[10px]">{tUi("URL")}</TableHead>
                    <TableHead className="px-[10px]">{tUi("Description")}</TableHead>
                    <TableHead className="px-[10px]">{tUi("Status")}</TableHead>
                    <TableHead className="px-[10px]">{tUi("Order")}</TableHead>
                    <TableHead className="px-[10px] text-right">{tUi("Actions")}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {items.map((page) => {
                    return (
                      <Fragment key={page.id}>
                        <TableRow>
                          <TableCell className="px-[10px] text-xs">
                            <div className="font-medium">{page.name}</div>
                          </TableCell>
                          <TableCell className="px-[10px] text-xs">
                            <a
                              href={page.url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="text-primary hover:underline truncate block max-w-xs"
                            >
                              {page.url}
                            </a>
                          </TableCell>
                          <TableCell className="px-[10px] text-xs">
                            {page.description || "—"}
                          </TableCell>
                          <TableCell className="px-[10px] text-xs">
                            <Badge
                              variant={page.is_active ? "default" : "secondary"}
                            >
                              {page.is_active ? tUi("Active") : tUi("Inactive")}
                            </Badge>
                          </TableCell>
                          <TableCell className="px-[10px] text-xs">
                            {page.order_index || 0}
                          </TableCell>
                          <TableCell className="px-[10px] text-xs text-right">
                            <div className="inline-flex items-center gap-2 justify-end">
                              <button
                                type="button"
                                onClick={() => {
                                  setEditPageId(page.id);
                                  setShowEditSheet(true);
                                }}
                                className="inline-flex items-center text-telnyx-green"
                                title={tUi("Edit web page")}
                              >
                                <IconEdit className="size-4" />
                              </button>
                              <Dialog>
                                <DialogTrigger asChild>
                                  <Can permission="web_pages:delete"><button
                                    type="button"
                                    className="inline-flex items-center text-red-500"
                                    title={tUi("Delete web page")}
                                  >
                                    <IconTrash className="size-4" />
                                  </button></Can>
                                </DialogTrigger>
                                <DialogContent>
                                  <DialogHeader>
                                    <DialogTitle>{tUi("Delete web page?")}</DialogTitle>
                                    <DialogDescription>{tUi("This action cannot be undone. This will permanently delete the web page \"")}{page.name}&quot;.
                                    </DialogDescription>
                                  </DialogHeader>
                                  <div className="flex justify-end gap-2 pt-2">
                                    <DialogClose asChild>
                                      <Button variant="outline">{tUi("Cancel")}</Button>
                                    </DialogClose>
                                    <DialogClose asChild>
                                      <Button
                                        variant="destructive"
                                        onClick={() => onDelete(page.id)}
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
                        colSpan={6}
                        className="text-center py-8 text-sm text-muted-foreground"
                      >{tUi("No web pages configured")}</TableCell>
                    </TableRow>
                  )}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Edit Sheet */}
      <WebPageEditSheet
        open={showEditSheet}
        onOpenChange={setShowEditSheet}
        pageId={editPageId}
        onSaveComplete={load}
      />
        </div>
      </ConfigurationSectionPage>
    </AdminPageShell>
  );
}
