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
  IconX,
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
import {AccountStatus} from "@/components/users/AccountControls";
import {useMfa} from "@/components/auth/MfaChallenge";
import {useSearchParams} from "next/navigation";
import { Can,useAuth } from "@/components/auth-provider";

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
  const params=useSearchParams(),{can}=useAuth(),mfa=useMfa();
  const [registration, review] = useState(null);
  const allowReview = can("users:registration.review");
  const target = params.get("request"), account = params.get("account");
  const [editUserId, setEditUserId] = useState(null);
  const [showEditSheet, setShowEditSheet] = useState(false);
  const [addUserOpen, setAddUserOpen] = useState(false);

  function openUser(id) {
    setEditUserId(id);
    setShowEditSheet(true);
  }

  function openRegistration(request) {
    review(request);
    setAddUserOpen(true);
  }

  useEffect(() => {
    if (account) {
      const frame = requestAnimationFrame(() => openUser(account));
      return () => cancelAnimationFrame(frame);
    }
    if (!allowReview || !target) return;
    // A notification can point to a request outside the current page or filters.
    const controller = new AbortController();
    fetch("/api/admin/accounts", { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw Error();
        const match = (await response.json()).items.find((r) => r.id === target);
        if (controller.signal.aborted) return;
        if (match) openRegistration(match);
        else notify({ title: "This request was already reviewed or has expired." });
      })
      .catch(() => {
        if (!controller.signal.aborted) notify({ title: "Could not load requests", variant: "error" });
      });
    return () => controller.abort();
  }, [account, target, allowReview]);

  const [items, setItems] = useState([]);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [total, setTotal] = useState(0);
  const [requestCount, setRequestCount] = useState(0);
  const [listError,setListError]=useState(false);
  const [filters, setFilters] = useState({ role: "all", q: "", accountFilter: "all" });
  function updateFilters(patch) {
    setPage(1);
    setFilters((current) => ({ ...current, ...patch }));
  }
  const [loading, setLoading] = useState(true);
  const query = useMemo(() => {
    const sp = new URLSearchParams();
    if (allowReview) sp.set("includeRegistrations", "1");
    if (filters.accountFilter !== "all") sp.set("accountFilter", filters.accountFilter);
    sp.set("page", String(page));
    sp.set("pageSize", String(pageSize));
    if (filters.role && filters.role !== "all") sp.set("role", filters.role);
    if (filters.q) sp.set("q", filters.q);
    return sp.toString();
  }, [page, pageSize, filters, allowReview]);

  const activeLoad = React.useRef(null);
  const load = React.useCallback(async (background = false) => {
    if (background && (document.hidden || activeLoad.current)) return;
    activeLoad.current?.abort();
    const controller = new AbortController();
    activeLoad.current = controller;
    if (!background) setLoading(true);
    try {
      const response = await fetch(`/api/admin/users?${query}`, { cache: "no-store", signal: controller.signal });
      const data = await response.json();
      if (!response.ok) throw new Error(data?.error || "Failed to fetch users");
      if (controller.signal.aborted) return;
      const count = Number(data.count || 0);
      const lastPage = Math.max(1, Math.ceil(count / pageSize));
      if (page > lastPage) {
        setPage(lastPage);
        return;
      }
      setListError(false);
      setItems(data.rows || []);
      setTotal(count);
      setRequestCount(Number(data.requestCount || 0));
    } catch (err) {
      if (controller.signal.aborted) return;
      setListError(true);
      if (!background) notify({ title: "Load failed", description: err.message, variant: "error" });
    } finally {
      if (!controller.signal.aborted) {
        activeLoad.current = null;
        setLoading(false);
      }
    }
  }, [query, page, pageSize]);

  useEffect(() => {
    const start = setTimeout(load, 0);
    const timer = allowReview ? setInterval(() => load(true), 15000) : null;
    return () => {
      clearTimeout(start);
      clearInterval(timer);
      activeLoad.current?.abort();
    };
  }, [load, allowReview]);

  async function reject(id){
   if(!confirm(tUi("Reject this registration?")))return;
   try{const res=await mfa.request("/api/admin/accounts",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({id,action:"reject"})});
   if(!res.ok)throw Error((await res.json()).error);load();window.dispatchEvent(new Event("cc-inbox"))
   }catch(e){notify({title:e.message,variant:"error"})}
  }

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
      if (u.registration) return;
      const userRoles =
        u.roles && Array.isArray(u.roles) && u.roles.length > 0
          ? u.roles
          : ["user"];
      userRoles.forEach((r) => roleSet.add(String(r).toLowerCase()));
    });
    return sortUserRoles(Array.from(roleSet));
  }, [items, roleCatalog]);

  const headerActions = <>
    <Can permission="users:create"><Button size="sm" className="gap-2" onClick={() => {review(null);setAddUserOpen(true)}}>
      <IconUserPlus className="size-4" />{tUi("Add User")}</Button></Can>
    <Button
      variant="secondary"
      onClick={() => updateFilters({ role: "all", q: "", accountFilter: "all" })}
    >{tUi("Clear")}</Button>
    <Button onClick={() => load()} disabled={loading}>
      {loading ? tUi("Loading…") : tUi("Refresh")}
    </Button>
  </>;

  return (
    <AdminPageShell>
      <AdminPageHeader
        title={tUi("Users")}
        badges={!loading && !listError && <>
          <Badge variant="secondary">{total - requestCount}{tUi(" users")}</Badge>
          {requestCount > 0 && <Badge variant="outline" className="text-red-600 dark:text-red-400">
            {tUi("Approval required")} · {requestCount}
          </Badge>}
        </>}
        actions={headerActions}
      />
      <ConfigurationSectionPage activeId="users">
        <div className="h-full min-h-0">
      <Card className="flex h-full w-full flex-col overflow-hidden">
        <CardContent className="flex min-h-0 flex-1 flex-col gap-4 pt-6">
          <div className="grid shrink-0 grid-cols-1 items-end gap-3 md:grid-cols-3">
            <div className="grid min-w-0 gap-1">
              <label htmlFor="users-name" className="text-xs">{tUi("Name")}</label>
              <Input
                id="users-name"
                value={filters.q}
                onChange={(e) => updateFilters({ q: e.target.value })}
                placeholder={tUi("name, username, mobile…")}
                className="h-9"
              />
            </div>
            <div className="grid min-w-0 gap-1">
              <label htmlFor="users-role" className="text-xs">{tUi("Role")}</label>
              <Select value={filters.role} onValueChange={(role) => updateFilters({ role })}>
                <SelectTrigger id="users-role" className="w-full"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">{tUi("All")}</SelectItem>
                  {availableRoles.map((role) => (
                    <SelectItem key={role} value={role}>{roleLabel(role)}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="grid min-w-0 gap-1">
              <label htmlFor="users-account" className="text-xs">{tUi("Account status")}</label>
              <Select value={filters.accountFilter} onValueChange={(accountFilter) => updateFilters({ accountFilter })}>
                <SelectTrigger id="users-account" className="w-full"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {Object.entries({
                    all: "All account states",
                    ...(allowReview && { approval: "Approval required" }),
                    pending: "Pending activation",
                    expired: "Activation expired",
                    action: "Action required",
                    active: "Active",
                    disabled: "Disabled",
                    locked: "Locked",
                    suspended: "Suspended",
                    email: "Verified email",
                    mobile: "Verified phone",
                    mfa: "MFA enrolled",
                    temporary: "Temporary password",
                    invitation: "Invitation sent",
                  }).map(([value, label]) => (
                    <SelectItem key={value} value={value}>{tUi(label)}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          {loading ? (
            <div className="border rounded-md overflow-hidden p-4 space-y-2">
              <Skeleton className="h-6 w-40" />
              {[...Array(8)].map((_, i) => (
                <Skeleton key={i} className="h-10 w-full" />
              ))}
            </div>
          ) : (
            listError?<div role="alert" className="p-5 text-destructive">{tUi("Load failed")}</div>:<div className="min-h-0 flex-1 overflow-hidden rounded-md border [&>[data-slot=table-container]]:h-full [&>[data-slot=table-container]]:overflow-auto">
              <Table className="min-w-[760px] table-fixed">
                <colgroup>
                  <col style={{ width: "20%" }} />
                  <col style={{ width: "20%" }} />
                  <col style={{width:"20%"}}/><col style={{width:"10%"}}/><col style={{width:"20%"}}/>
                  <col style={{ width: "10%" }} />
                </colgroup>
                <TableHeader className="sticky top-0 z-10 bg-card">
                  <TableRow>
                    <TableHead className="px-[10px]">{tUi("Name")}</TableHead>
                    <TableHead className="px-[10px]">{tUi("Username")}</TableHead>
                    <TableHead className="px-[10px]">{tUi("Roles")}</TableHead>
                    <TableHead className="px-[10px]">{tUi("Skills")}</TableHead>
                    <TableHead className="px-[10px]">{tUi("Account status")}</TableHead>
                    <TableHead className="px-[10px] text-right">{tUi("Actions")}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {items.map((u) => {
                    const rowId = u.id;
                    const fullName = [u.first_name, u.last_name]
                      .filter(Boolean)
                      .join(" ");
                    if (u.registration) {
                      return (
                        <TableRow key={"registration-" + rowId}>
                          <TableCell className="truncate px-[10px] text-xs">
                            {can("users:registration.approve") ? (
                              <button type="button" className="block max-w-full truncate text-left hover:underline"
                                onClick={() => openRegistration(u)} title={fullName || u.username}>
                                {fullName || u.username}
                              </button>
                            ) : (fullName || "—")}
                          </TableCell>
                          <TableCell className="truncate px-[10px] text-xs" title={u.username}>{u.username}</TableCell>
                          <TableCell className="px-[10px] text-xs text-muted-foreground">—</TableCell>
                          <TableCell className="px-[10px] text-xs text-muted-foreground">—</TableCell>
                          <TableCell className="px-[10px] text-xs">
                            <Badge variant="outline" className="whitespace-normal text-red-600 dark:text-red-400">
                              {tUi("Approval required")}
                            </Badge>
                          </TableCell>
                          <TableCell className="px-[10px] text-right">
                            <div className="inline-flex items-center gap-2">
                              <Can permission="users:registration.approve">
                                <button type="button" className="text-telnyx-green" title={tUi("Review request")}
                                  aria-label={tUi("Review request")} onClick={() => openRegistration(u)}>
                                  <IconEdit className="size-4" />
                                </button>
                              </Can>
                              <Can permission="users:registration.reject">
                                <button type="button" className="text-red-500" title={tUi("Reject")}
                                  aria-label={tUi("Reject")} onClick={() => reject(u.id)}>
                                  <IconX className="size-4" />
                                </button>
                              </Can>
                            </div>
                          </TableCell>
                        </TableRow>
                      );
                    }
                    return (
                      <Fragment key={rowId}>
                        <TableRow>
                          <TableCell className="px-[10px] text-xs">
                            <button type="button" className="block max-w-full truncate text-left hover:underline"
                              onClick={() => openUser(u.id)} title={fullName || u.nick || u.username}>
                              {fullName || u.nick || "—"}
                            </button>
                          </TableCell>
                          <TableCell className="px-[10px] text-xs truncate" title={u.username}>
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
                           <AccountStatus user={u}/>
                          </TableCell>
                          <TableCell className="px-[10px] text-xs whitespace-nowrap text-right">
                            <div className="inline-flex items-center gap-2 justify-end">
                              <button
                                type="button"
                                onClick={() => openUser(u.id)}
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
          {mfa.dialog}
        </CardContent>
        {!loading && !listError && <div className="px-6 pb-6">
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
        </div>}
      </Card>

      {/* Add User Sheet (create mode) */}
      <EditSheet
        userId={null}
        createMode={true} registration={registration}
        open={addUserOpen}
        onOpenChange={v=>{setAddUserOpen(v);if(!v)review(null)}}
        onSaved={() => {setAddUserOpen(false);review(null);load();window.dispatchEvent(new Event("cc-inbox"))}}
      />

      {/* Edit Sheet */}
      <EditSheet
        open={showEditSheet}
        onOpenChange={setShowEditSheet}
        userId={editUserId}
        onSaveComplete={() => load()}
      />
        </div>
      </ConfigurationSectionPage>
    </AdminPageShell>
  );
}
