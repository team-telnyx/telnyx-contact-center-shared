"use client";
import { roleDisplayText } from "@/lib/i18n/role-labels.mjs";
import { useUiText } from "@/components/i18n/use-ui-text";


import { AdminPageHeader, AdminPageShell } from "@/components/contact-center/WorkspacePageLayout";
import { ConfigurationSectionPage } from "@/components/admin/ConfigurationSectionNav";
import React, { Fragment, useEffect, useMemo, useState } from "react";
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
  IconInfoCircle,
  IconStar,
  IconStarFilled,
  IconUserPlus,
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
import EditSheet from "@/components/users/EditSheet";
import { sortUserRoles } from "@/config/user";
import { roleBadgeClass } from "@/components/permissions/role-badges";
import { Can } from "@/components/auth-provider";

function SkillsInfoCell({ user }) {
  const tUi = useUiText();
  const skills = user.skills || {};
  let skillsObj = {};
  try {
    if (typeof skills === 'string') {
      skillsObj = skills ? JSON.parse(skills) : {};
    } else if (skills && typeof skills === 'object') {
      skillsObj = skills;
    }
  } catch (e) {
    console.error("Failed to parse skills:", e);
    skillsObj = {};
  }
  const skillCount = Object.keys(skillsObj).length;
  const [allSkills, setAllSkills] = React.useState([]);
  const [loading, setLoading] = React.useState(false);

  React.useEffect(() => {
    async function loadSkills() {
      setLoading(true);
      try {
        const res = await fetch("/api/admin/skills?active=true&pageSize=1000", {
          cache: "no-store",
        });
        if (res.ok) {
          const data = await res.json();
          setAllSkills(data.items || []);
        }
      } catch (err) {
        console.error("Failed to load skills:", err);
      } finally {
        setLoading(false);
      }
    }
    loadSkills();
  }, []);

  const skillEntries = Object.entries(skillsObj).map(([skillId, proficiency]) => {
    const skill = allSkills.find(s => s.id === skillId);
    return { skill, proficiency };
  }).filter(entry => entry.skill);

  return (
    <div className="flex items-center gap-1">
      <span className="text-xs">{skillCount}</span>
      {skillCount > 0 && (
        <Dialog>
          <DialogTrigger asChild>
            <button
              type="button"
              className="inline-flex items-center text-muted-foreground hover:text-foreground"
              title={tUi("View skills")}
            >
              <IconInfoCircle className="size-3" />
            </button>
          </DialogTrigger>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{tUi("User Skills")}</DialogTitle>
              <DialogDescription>{tUi("Skills assigned to ")}{user.first_name} {user.last_name || user.username}
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-2 mt-4">
              {loading ? (
                <p className="text-sm text-muted-foreground">{tUi("Loading...")}</p>
              ) : skillEntries.length === 0 ? (
                <p className="text-sm text-muted-foreground">{tUi("No skills assigned")}</p>
              ) : (
                skillEntries.map(({ skill, proficiency }) => (
                  <div
                    key={skill.id}
                    className="flex items-center justify-between p-2 border rounded"
                  >
                    <div>
                      <div className="text-sm font-medium">{skill.name}</div>
                      {skill.description && (
                        <div className="text-xs text-muted-foreground">
                          {skill.description}
                        </div>
                      )}
                    </div>
                    <div className="flex items-center gap-1 ml-4">
                      {[1, 2, 3, 4, 5].map((level) => (
                        proficiency >= level ? (
                          <IconStarFilled
                            key={level}
                            className="size-4 text-yellow-500"
                          />
                        ) : (
                          <IconStar
                            key={level}
                            className="size-4 text-gray-300"
                          />
                        )
                      ))}
                    </div>
                  </div>
                ))
              )}
            </div>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}


export default function AdminUsersPage() {
  const tUi = useUiText();
  const [items, setItems] = useState([]);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [total, setTotal] = useState(0);
  const [filters, setFilters] = useState({
    role: "all",
    q: "",
  });
  const [loading, setLoading] = useState(false);
  const [editUserId, setEditUserId] = useState(null);
  const [showEditSheet, setShowEditSheet] = useState(false);
  const [addUserOpen, setAddUserOpen] = useState(false);

  const query = useMemo(() => {
    const sp = new URLSearchParams();
    sp.set("page", String(page));
    sp.set("pageSize", String(pageSize));
    if (filters.role && filters.role !== "all") sp.set("role", filters.role);
    if (filters.q) sp.set("q", filters.q);
    return sp.toString();
  }, [page, pageSize, filters]);

  async function load() {
    setLoading(true);
    try {
      const res = await fetch(`/api/admin/users?${query}`, {
        cache: "no-store",
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "Failed to fetch users");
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

  useEffect(() => {
    load();
  }, [query]);

  async function onDelete(id, roles) {
    if (!id) return;
    // Check if user has owner role (support both roles array and legacy role field)
    const userRoles = Array.isArray(roles) ? roles : roles ? [roles] : [];
    const hasOwnerRole = userRoles
      .map((r) => String(r).toLowerCase())
      .includes("owner");
    if (hasOwnerRole) {
      notify({
        title: "Not allowed",
        description: "Owner accounts cannot be deleted.",
        variant: "warning",
      });
      return;
    }
    try {
      const response = await fetch(`/api/admin/users/${encodeURIComponent(id)}`, { method: "DELETE" });
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new Error(body.error || `HTTP ${response.status}`);
      }
      if (items.length === 1 && page > 1) setPage(page - 1);
      else await load();
    } catch (error) {
      notify({ title: "Delete failed", description: error.message, variant: "error" });
    }
  }

  // Role names and types come from the roles table so shipped and custom roles
  // render with their display names; unknown keys fall back to the key itself.
  const [roleCatalog, setRoleCatalog] = useState({});
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/admin/roles", { cache: "no-store" });
        const data = await res.json();
        if (!res.ok || cancelled) return;
        const next = {};
        for (const role of data.roles || []) next[role.key] = { name: role.name, origin: role.origin };
        setRoleCatalog(next);
      } catch (_) {
        // the list still works with raw role keys
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  function roleBadgeColor(role) {
    const key = String(role || "user").toLowerCase();
    return roleBadgeClass({ key, origin: roleCatalog[key]?.origin });
  }

  function roleLabel(role) {
    const key = String(role || "user").toLowerCase();
    const definition = roleCatalog[key];
    return definition ? roleDisplayText(tUi, {...definition, key}) : ({agent: tUi("Agent"), supervisor: tUi("Supervisor"), admin: tUi("Admin"), owner: tUi("Owner")}[key] || key.toUpperCase());
  }

  const pageCount = Math.max(1, Math.ceil(total / pageSize));

  // Roles known to the roles table plus any key present on the current page
  const availableRoles = useMemo(() => {
    const roleSet = new Set(Object.keys(roleCatalog));
    items.forEach((u) => {
      const userRoles =
        u.roles && Array.isArray(u.roles) && u.roles.length > 0
          ? u.roles
          : ["user"];
      userRoles.forEach((r) => roleSet.add(String(r).toLowerCase()));
    });
    return sortUserRoles(Array.from(roleSet));
  }, [items, roleCatalog]);

  const headerActions = <>
    <Can permission="users:create"><Button size="sm" className="gap-2" onClick={() => setAddUserOpen(true)}>
      <IconUserPlus className="size-4" />{tUi("Add User")}</Button></Can>
    <Button
      variant="secondary"
      onClick={() => setFilters({ role: "all", q: "" })}
    >{tUi("Clear")}</Button>
    <Button onClick={() => load()} disabled={loading}>
      {loading ? tUi("Loading…") : tUi("Refresh")}
    </Button>
  </>;

  return (
    <AdminPageShell>
      <AdminPageHeader title={tUi("Users")} badges={<Badge variant="secondary">{total}{tUi(" users")}</Badge>} actions={headerActions} />
      <ConfigurationSectionPage activeId="users">
        <div className="space-y-4">
      <Card className="w-full">
        <CardContent className="space-y-4 pt-6">
          <div className="flex gap-2 items-end">
            <div style={{ width: "20%", minWidth: 0 }}>
              <label className="text-xs">{tUi("Name")}</label>
              <Input
                value={filters.q}
                onChange={(e) =>
                  setFilters((f) => ({ ...f, q: e.target.value }))
                }
                placeholder={tUi("name, username, mobile…")}
                className="w-full"
              />
            </div>
            <div style={{ width: "30%", minWidth: 0 }}>
              <label className="text-xs">{tUi("Role")}</label>
              <Select
                value={filters.role || "all"}
                onValueChange={(value) =>
                  setFilters((f) => ({ ...f, role: value }))
                }
              >
                <SelectTrigger className="w-full">
                  <SelectValue placeholder={tUi("All")} />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">{tUi("All")}</SelectItem>
                  {availableRoles.map((role) => (
                    <SelectItem key={role} value={role}>
                      {roleLabel(role)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div style={{ width: "15%" }}></div>
            <div style={{ width: "10%" }}></div>
            <div style={{ width: "10%" }}></div>
            <div style={{ width: "15%" }}></div>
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
              <Table className="table-fixed">
                <colgroup>
                  <col style={{ width: "20%" }} />
                  <col style={{ width: "20%" }} />
                  <col style={{ width: "30%" }} />
                  <col style={{ width: "10%" }} />
                  <col style={{ width: "10%" }} />
                  <col style={{ width: "10%" }} />
                </colgroup>
                <TableHeader>
                  <TableRow>
                    <TableHead className="px-[10px]">{tUi("Name")}</TableHead>
                    <TableHead className="px-[10px]">{tUi("Username")}</TableHead>
                    <TableHead className="px-[10px]">{tUi("Roles")}</TableHead>
                    <TableHead className="px-[10px]">{tUi("Skills")}</TableHead>
                    <TableHead className="px-[10px]">{tUi("Verified")}</TableHead>
                    <TableHead className="px-[10px] text-right">{tUi("Actions")}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {items.map((u) => {
                    const rowId = u.id;
                    const fullName = [u.first_name, u.last_name]
                      .filter(Boolean)
                      .join(" ");
                    return (
                      <Fragment key={rowId}>
                        <TableRow>
                          <TableCell className="px-[10px] text-xs whitespace-nowrap">
                            {fullName || u.nick || "—"}
                          </TableCell>
                          <TableCell className="px-[10px] text-xs whitespace-nowrap">
                            {u.username}
                          </TableCell>
                          <TableCell className="px-[10px] text-xs">
                            <div className="flex flex-wrap gap-1">
                              {sortUserRoles(
                                u.roles &&
                                  Array.isArray(u.roles) &&
                                  u.roles.length > 0
                                  ? u.roles
                                  : u.role
                                    ? [u.role]
                                    : ["user"],
                              ).map((r) => (
                                <Badge
                                  key={r}
                                  className={
                                    roleBadgeColor(r) + " justify-center"
                                  }
                                  variant="outline"
                                >
                                  {roleLabel(r)}
                                </Badge>
                              ))}
                            </div>
                          </TableCell>
                          <TableCell className="px-[10px] text-xs">
                            <SkillsInfoCell user={u} />
                          </TableCell>
                          <TableCell className="px-[10px] text-xs">
                            <Badge
                              variant="outline"
                              className={
                                u.verified
                                  ? "border-green-500 text-green-600 bg-green-50 dark:bg-green-900/20 dark:text-green-400 min-w-[56px] justify-center"
                                  : "border-red-500 text-red-600 bg-red-50 dark:bg-red-900/20 dark:text-red-400 min-w-[56px] justify-center"
                              }
                            >
                              {u.verified ? tUi("YES") : tUi("NO")}
                            </Badge>
                          </TableCell>
                          <TableCell className="px-[10px] text-xs whitespace-nowrap text-right">
                            <div className="inline-flex items-center gap-2 justify-end">
                              <button
                                type="button"
                                onClick={() => {
                                  setEditUserId(u.id);
                                  setShowEditSheet(true);
                                }}
                                className="inline-flex items-center text-telnyx-green"
                                title={tUi("Edit user")}
                              >
                                <IconEdit className="size-4" />
                              </button>
                              {!(
                                (u.roles &&
                                  Array.isArray(u.roles) &&
                                  u.roles
                                    .map((r) => String(r).toLowerCase())
                                    .includes("owner")) ||
                                String(u.role || "").toLowerCase() === "owner"
                              ) ? (
                                <Can permission="users:delete">
                                  <Dialog>
                                    <DialogTrigger asChild>
                                      <button
                                        type="button"
                                        className="inline-flex items-center text-red-500"
                                        title={tUi("Delete user")}
                                      >
                                        <IconTrash className="size-4" />
                                      </button>
                                    </DialogTrigger>
                                    <DialogContent>
                                      <DialogHeader>
                                        <DialogTitle>{tUi("Delete user?")}</DialogTitle>
                                        <DialogDescription>{tUi("This action cannot be undone. This will permanently delete the user \"")}{u.username}&quot;.
                                        </DialogDescription>
                                      </DialogHeader>
                                      <div className="flex justify-end gap-2 pt-2">
                                        <DialogClose asChild>
                                          <Button variant="outline">{tUi("Cancel")}</Button>
                                        </DialogClose>
                                        <DialogClose asChild>
                                          <Button
                                            variant="destructive"
                                            onClick={() =>
                                              onDelete(u.id, u.roles || u.role)
                                            }
                                          >{tUi("Delete")}</Button>
                                        </DialogClose>
                                      </div>
                                    </DialogContent>
                                  </Dialog>
                                </Can>
                              ) : (
                                <button
                                  type="button"
                                  disabled
                                  className="inline-flex items-center text-gray-400 opacity-50 cursor-not-allowed"
                                  title={tUi("Owner cannot be deleted")}
                                >
                                  <IconTrash className="size-4" />
                                </button>
                              )}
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
                      >{tUi("No users")}</TableCell>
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

      {/* Add User Sheet (create mode) */}
      <EditSheet
        userId={null}
        createMode={true}
        open={addUserOpen}
        onOpenChange={setAddUserOpen}
        onSaved={() => { setAddUserOpen(false); load(); }}
      />

      {/* Edit Sheet */}
      <EditSheet
        open={showEditSheet}
        onOpenChange={setShowEditSheet}
        userId={editUserId}
        onSaveComplete={load}
      />
        </div>
      </ConfigurationSectionPage>
    </AdminPageShell>
  );
}
