"use client";
import { useUiText } from "@/components/i18n/use-ui-text";


import { useState, useEffect } from "react";
import { Card, CardContent } from "@/components/ui/card";
import { IconWorld, IconRefresh } from "@tabler/icons-react";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { notify } from "@/components/ToastNotify";
import { cn } from "@/lib/utils";
import { SecureIframe } from "./SecureIframe";

export function AgentWebPagesView({ selectedInteraction, onBackToInteraction, webPageIds = [] }) {
  const tUi = useUiText();
  const [webPages, setWebPages] = useState([]);
  const [selectedPage, setSelectedPage] = useState(null);
  const [loading, setLoading] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);

  const pageIdsKey = JSON.stringify(Array.isArray(webPageIds) ? webPageIds.filter(Boolean) : []);
  useEffect(() => {
    if (!selectedPage?.id) return;
    try { localStorage.setItem("agent-desktop.web-pages.selectedPageId", selectedPage.id); } catch {}
  }, [selectedPage]);

  useEffect(() => {
    const selectedWebPageIds = JSON.parse(pageIdsKey);
    let selectedPageId;
    try { selectedPageId = localStorage.getItem("agent-desktop.web-pages.selectedPageId"); } catch {}
    const controller = new AbortController();
    async function load() {
      setLoading(true);
      try {
        const res = await fetch("/api/admin/web-pages?activeOnly=true", {
          cache: "no-store",
          signal: controller.signal,
        });
        const data = await res.json();
        if (controller.signal.aborted) return;
        if (res.ok) {
          const pages = data.pages || [];
          const visiblePages = selectedWebPageIds.length > 0
            ? pages.filter((page) => selectedWebPageIds.includes(page.id))
            : pages;
          setWebPages(visiblePages);
          setSelectedPage(current => {
            const id = selectedWebPageIds.length ? current?.id : selectedPageId;
            return visiblePages.find(page => page.id === id) || visiblePages[0] || null;
          });
        } else {
          notify({
            title: "Load failed",
            description: data?.error || "Failed to fetch web pages",
            variant: "error",
          });
        }
      } catch (err) {
        if (controller.signal.aborted) return;
        notify({
          title: "Load failed",
          description: String(err.message || err),
          variant: "error",
        });
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }

    load();
    return () => controller.abort();
  }, [pageIdsKey]);

  return (
    <div className="flex flex-col h-full min-h-0 overflow-hidden">
      {/* Tabs Row */}
      <div className="shrink-0 border-b bg-muted/30">
        <div className="flex items-end overflow-x-auto">
          {selectedPage && (
            <Button
              variant="ghost"
              size="sm"
              className="h-9 shrink-0 px-3 border-r border-border/50 rounded-none hover:bg-muted/50"
              onClick={() => setRefreshKey((prev) => prev + 1)}
              title={tUi("Refresh page")}
            >
              <IconRefresh className="h-4 w-4" />
            </Button>
          )}
          {loading ? (
            <div className="flex">
              {[...Array(3)].map((_, i) => (
                <Skeleton key={i} className="h-9 w-24 mx-0.5" />
              ))}
            </div>
          ) : webPages.length === 0 ? (
            <div className="px-4 py-2 text-xs text-muted-foreground">{tUi("No web pages configured for this interaction")}</div>
          ) : (
            webPages.map((page, index) => (
              <div
                key={page.id}
                className={cn(
                  "relative cursor-pointer transition-all shrink-0 px-4 py-2 border-r border-border/50 border-b border-border",
                  "hover:bg-muted/50",
                )}
                onClick={() => setSelectedPage(page)}
              >
                <div className="flex items-center gap-2 min-w-0">
                  <div className="p-0.5 rounded shrink-0 bg-muted text-muted-foreground">
                    <IconWorld className="h-3 w-3" />
                  </div>
                  <div className="font-medium text-xs whitespace-nowrap text-foreground">
                    {page.name}
                  </div>
                </div>
                {selectedPage?.id === page.id && (
                  <div className="absolute bottom-0 left-0 right-0 h-0.5 bg-green-500" />
                )}
              </div>
            ))
          )}
        </div>
      </div>

      {/* Iframe Panel */}
      <div className="flex-1 flex flex-col overflow-hidden min-h-0">
        {selectedPage ? (
          <SecureIframe
            url={selectedPage.url}
            title={selectedPage.name}
            refreshKey={refreshKey}
          />
        ) : (
          <div className="flex items-center justify-center flex-1 text-muted-foreground text-sm">{tUi("Select a web page to view")}</div>
        )}
      </div>
    </div>
  );
}
