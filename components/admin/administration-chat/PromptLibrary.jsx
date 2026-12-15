'use client';
import { SupervisorRefresh } from '@/components/contact-center/SupervisorPageLayout';
import { useState } from 'react';
import {
  BookOpen,
  Copy,
  FileText,
  Folder,
  FolderOpen,
  Globe2,
  Layers,
  LockKeyhole,
  Pencil,
  Plus,
  Search,
  Settings2,
  Trash2,
} from 'lucide-react';
import { useAuth } from '@/components/auth-provider';
import { useUiText } from '@/components/i18n/use-ui-text';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { MAX_SHARED_PROMPTS } from '@/lib/admin-chat/catalog.mjs';
import { UI_LOCALES } from '@/lib/i18n/locales.mjs';
import { toast } from '@/lib/toast';
import { TemplateText } from './TemplateText';
import { usePromptGroups } from './usePromptGroups';

const selectStyle = 'h-9 max-w-full rounded-md border bg-background px-2 text-sm';
const badgeStyle =
  'inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-xs text-muted-foreground';
function IconButton({ icon: Icon, label, ...props }) {
  return (
    <Button
      type="button"
      size="icon"
      variant="ghost"
      className="size-8 shrink-0"
      aria-label={label}
      title={label}
      {...props}
    >
      <Icon className="size-4" />
    </Button>
  );
}
function RequestPreview({ text }) {
  return (
    <span className="whitespace-pre-wrap break-words leading-6">
      {text.split(/(<[a-z][a-z0-9_]{0,60}>)/gi).map((part, i) =>
        part.startsWith('<') && part.endsWith('>') ? (
          <code
            key={i}
            className="rounded border border-emerald-500/25 bg-emerald-500/5 px-1 py-0.5 text-xs text-emerald-700 dark:text-emerald-400"
          >
            {part}
          </code>
        ) : (
          part
        ),
      )}
    </span>
  );
}

export function PromptLibrary({ workspace }) {
  const tUi = useUiText();
  const { can } = useAuth();
  const SectionTitle = workspace === 'supervisor' ? 'h2' : 'h1';
  const manager = workspace === 'admin' && can('administration_chat:prompts.manage');
  const [view, setView] = useState('shared');
  const [audience, setAudience] = useState(workspace);
  const [locale, setLocale] = useState(tUi.locale);
  const [query, search] = useState('');
  const [selected, select] = useState(null);
  const [dialog, open] = useState(null);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState('');
  const target = view === 'mine' ? workspace : audience;
  const { groups, error, reload, url } = usePromptGroups(workspace, target, view, locale);
  const writable = manager || view === 'mine';
  const needle = query.trim().toLocaleLowerCase();
  const visible = groups?.filter(
    (g) => !needle || [g.label, g.topic, ...g.prompts].some((s) => s.toLocaleLowerCase().includes(needle)),
  );
  const group = visible?.find((g) => g.id === selected) || visible?.[0];
  const roleNames = { admin: tUi('Administrator'), supervisor: tUi('Supervisor'), agent: tUi('Agent') };
  function show(next) {
    setFeedback('');
    open(next);
  }
  function switchView(fn, value) {
    fn(value);
    select(null);
    search('');
    show(null);
  }
  function groupForm(current) {
    show({
      kind: 'group',
      group: current || {
        label: '',
        topic: '',
        position: Math.min(1000, (groups?.at(-1)?.position || 0) + 10),
        published: view === 'mine',
        prompts: [],
        version: 0,
      },
    });
  }
  async function commit() {
    const { kind, group: original, index } = dialog;
    const deleting = kind === 'deleteGroup';
    const copying = kind === 'copyGroup';
    const destination = copying
      ? '/api/admin/administration-chat/prompt-groups?' +
        new URLSearchParams({ workspace, audience: workspace, view: 'mine', locale })
      : url;
    let { id, version, sourceKey, label, topic, position, prompts, published } = original;
    if (kind === 'template') {
      prompts = [...prompts];
      if (index == null) prompts.push(dialog.text.trim());
      else prompts[index] = dialog.text.trim();
    }
    if (kind === 'deleteTemplate') prompts = prompts.filter((_, i) => i !== index);
    if (copying) {
      id = null;
      version = 0;
      sourceKey = null;
      published = true;
    }
    if (
      !deleting &&
      (!label.trim() ||
        prompts.some((p) => !p.trim()) ||
        prompts.length > 50 ||
        new Set(prompts).size !== prompts.length)
    ) {
      setFeedback(tUi('Enter a group name and up to 50 distinct, nonempty templates.'));
      return;
    }
    if (!deleting && !copying && view === 'shared' && published && (prompts.length === 0 || prompts.length > MAX_SHARED_PROMPTS)) {
      setFeedback(
        tUi('Publish between 1 and 10 templates. Save larger groups as drafts.'),
      );
      return;
    }
    setBusy(true);
    setFeedback('');
    try {
      const payload = deleting
        ? { id, version }
        : { id: version ? id : undefined, version, sourceKey, label, topic, position, published, prompts };
      const response = await fetch(destination, {
        method: deleting ? 'DELETE' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (!response.ok) {
        setFeedback(
          response.status === 409
            ? tUi('This group changed. Close the editor and reload the library.')
            : response.status === 403
              ? tUi('Access denied')
              : tUi('Could not save this prompt group. Refresh and retry.'),
        );
        return;
      }
      const result = await response.json();
      if (copying) {
        setView('mine');
        setAudience(workspace);
      }
      search('');
      select(result.id || original.sourceKey || null);
      show(null);
      reload();
      toast.success(deleting ? tUi('Group removed') : tUi('Prompt group saved'));
    } catch {
      setFeedback(tUi('Could not save this prompt group. Refresh and retry.'));
    } finally {
      setBusy(false);
    }
  }
  const editingGroup = dialog?.kind === 'group';
  const editingText = dialog?.kind === 'template';
  const change = (key, value) => open({ ...dialog, group: { ...dialog.group, [key]: value } });
  const title =
    dialog?.kind === 'group'
      ? dialog.group.id
        ? tUi('Group settings')
        : tUi('New prompt group')
      : editingText
        ? dialog.index == null
          ? tUi('New template')
          : tUi('Edit template')
        : dialog?.kind === 'copyGroup'
          ? tUi('Copy to my library')
          : dialog?.kind === 'deleteGroup' && dialog.group.sourceKey
            ? tUi('Restore default group')
            : dialog?.kind === 'deleteTemplate'
              ? tUi('Delete template')
              : tUi('Delete group');
  return (
    <section className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-2xl border bg-card">
      {workspace === 'supervisor' && (
        <SupervisorRefresh loading={!groups && !error} disabled={busy} onClick={reload} />
      )}
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 px-4 pt-4 sm:px-6">
        <SectionTitle className="flex items-center gap-2 text-lg font-semibold">
          <BookOpen className="size-5 text-emerald-600 dark:text-telnyx-green" />
          {tUi('Prompt library')}
        </SectionTitle>
        <div className="flex flex-wrap gap-2">
          {manager && view === 'shared' && (
            <label className="flex items-center gap-2 text-xs text-muted-foreground">
              {tUi('Workspace')}
              <select
                className={selectStyle}
                value={audience}
                onChange={(e) => switchView(setAudience, e.target.value)}
              >
                {Object.entries(roleNames).map(([v, name]) => (
                  <option key={v} value={v}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <select
            className={selectStyle}
            aria-label={tUi('Language')}
            value={locale}
            onChange={(e) => switchView(setLocale, e.target.value)}
          >
            {UI_LOCALES.map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}
              </option>
            ))}
          </select>
        </div>
      </header>
      <Tabs value={view} onValueChange={(v) => switchView(setView, v)} className="mx-4 mt-4 shrink-0 sm:mx-6">
        <TabsList aria-label={tUi('Prompt library')}>
          <TabsTrigger value="shared">
            <Globe2 />
            {tUi('Shared templates')}
          </TabsTrigger>
          <TabsTrigger value="mine">
            <LockKeyhole />
            {tUi('My templates')}
          </TabsTrigger>
        </TabsList>
      </Tabs>
      {error ? (
        <div role="alert" className="m-5 flex items-center gap-4 text-sm">
          {tUi('Could not load prompt groups.')}
          <Button variant="outline" onClick={reload}>
            {tUi('Retry')}
          </Button>
        </div>
      ) : !groups ? (
        <div aria-busy="true" className="grid gap-5 p-5 md:grid-cols-[17rem_1fr]">
          <Skeleton className="h-52" />
          <div className="space-y-4">
            <Skeleton className="h-16" />
            <Skeleton className="h-40" />
          </div>
        </div>
      ) : (
        <div className="grid min-h-0 flex-1 grid-rows-[minmax(8rem,32%)_1fr] md:grid-cols-[minmax(14rem,18rem)_1fr] md:grid-rows-1">
          <aside className="flex min-h-0 flex-col border-b p-3 md:border-e md:border-b-0 md:p-4">
            <div className="flex items-center gap-1">
              <div className="relative min-w-0 flex-1">
                <Search className="absolute start-2.5 top-2.5 size-4 text-muted-foreground" />
                <Input
                  className="ps-8"
                  aria-label={tUi('Search templates')}
                  placeholder={tUi('Search templates')}
                  value={query}
                  onChange={(e) => search(e.target.value)}
                />
              </div>
              {writable && (
                <IconButton icon={Plus} label={tUi('New prompt group')} onClick={() => groupForm(null)} />
              )}
            </div>
            <nav aria-label={tUi('Prompt groups')} className="mt-3 min-h-0 space-y-1 overflow-y-auto">
              {visible.map((g) => (
                <button
                  type="button"
                  key={g.id}
                  aria-current={group?.id === g.id ? 'true' : undefined}
                  onClick={() => select(g.id)}
                  className="group flex w-full items-center gap-2 rounded-lg border border-transparent px-2.5 py-2.5 text-start text-sm hover:bg-muted aria-current:border-border aria-current:bg-muted"
                >
                  <Folder className="size-4 shrink-0 text-muted-foreground group-aria-current:text-emerald-600" />
                  <span className="min-w-0 flex-1 break-words">{g.label}</span>
                  <span className="text-xs tabular-nums text-muted-foreground">{g.prompts.length}</span>
                </button>
              ))}
            </nav>
          </aside>
          <div className="min-h-0 min-w-0 overflow-y-auto p-4 sm:p-6">
            {!group ? (
              <div className="grid min-h-40 place-content-center justify-items-center gap-3 text-center">
                <FolderOpen className="size-8 text-muted-foreground" />
                <p className="text-sm">{query ? tUi('No matching groups') : tUi('No prompt groups yet')}</p>
                {!query && writable && (
                  <Button variant="outline" onClick={() => groupForm(null)}>
                    <Plus />
                    {tUi('New prompt group')}
                  </Button>
                )}
              </div>
            ) : (
              <>
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="mb-2 flex flex-wrap gap-2">
                      <span className={badgeStyle}>
                        {view === 'mine' ? <LockKeyhole size={12} /> : <Globe2 size={12} />}
                        {view === 'mine' ? tUi('Private') : roleNames[target]}
                      </span>
                      {!group.published && <span className={badgeStyle}>{tUi('Draft')}</span>}
                      {!writable && <span className={badgeStyle}>{tUi('Read only')}</span>}
                    </div>
                    <h2 className="break-words text-xl font-semibold">{group.label}</h2>
                    <p className="mt-1 break-words text-sm text-muted-foreground">{group.topic}</p>
                  </div>
                  <div className="flex gap-1">
                    {view === 'shared' && target === workspace && (
                      <IconButton
                        icon={Copy}
                        label={tUi('Copy to my library')}
                        onClick={() => show({ kind: 'copyGroup', group })}
                      />
                    )}
                    {writable && (
                      <IconButton
                        icon={Settings2}
                        label={tUi('Group settings')}
                        onClick={() => groupForm(group)}
                      />
                    )}
                    {writable && group.version > 0 && (
                      <IconButton
                        icon={Trash2}
                        label={group.sourceKey ? tUi('Restore default group') : tUi('Delete group')}
                        onClick={() => show({ kind: 'deleteGroup', group })}
                      />
                    )}
                  </div>
                </div>
                <div className="my-4 flex flex-wrap items-center justify-between gap-2 border-t pt-4">
                  <h3 className="flex items-center gap-2 text-sm font-medium">
                    <Layers className="size-4" />
                    {tUi('Templates')} <span className={badgeStyle}>{group.prompts.length}</span>
                  </h3>
                  {writable && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={group.prompts.length >= (view === 'shared' && group.published ? MAX_SHARED_PROMPTS : 50)}
                      onClick={() => show({ kind: 'template', group, text: '' })}
                    >
                      <Plus />
                      {tUi('New template')}
                    </Button>
                  )}
                </div>
                <ul className="space-y-2">
                  {group.prompts.map((prompt, i) => (
                    <li key={prompt} className="flex items-start gap-3 rounded-xl border bg-card p-3 text-sm">
                      <FileText className="mt-1 size-4 shrink-0 text-muted-foreground" />
                      <div className="min-w-0 flex-1">
                        <RequestPreview text={prompt} />
                      </div>
                      {writable && (
                        <div className="flex shrink-0">
                          <IconButton
                            icon={Pencil}
                            label={tUi('Edit template')}
                            onClick={() => show({ kind: 'template', group, index: i, text: prompt })}
                          />
                          <IconButton
                            icon={Trash2}
                            label={tUi('Delete template')}
                            onClick={() => show({ kind: 'deleteTemplate', group, index: i })}
                          />
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
                {!group.prompts.length && (
                  <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
                    {tUi('No templates in this group yet.')}
                  </p>
                )}
              </>
            )}
          </div>
        </div>
      )}
      {dialog && (
        <Dialog
          open
          onOpenChange={(v) => {
            if (!v && !busy) show(null);
          }}
        >
          <DialogContent className="max-h-[90dvh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle>{title}</DialogTitle>
              <DialogDescription>
                {editingGroup
                  ? view === 'mine'
                    ? tUi('Only you can see this group in this workspace.')
                    : tUi('Published groups appear in the selected workspace.')
                  : dialog.kind === 'deleteGroup' && dialog.group.sourceKey
                    ? tUi('This restores the original templates for this workspace and language.')
                    : dialog.kind === 'copyGroup'
                      ? tUi('Create a private copy you can edit.')
                      : dialog.group.label}
              </DialogDescription>
            </DialogHeader>
            <form
              className="space-y-4"
              onSubmit={(e) => {
                e.preventDefault();
                if (!busy) commit();
              }}
            >
              {editingGroup && (
                <>
                  <label className="grid gap-1 text-sm">
                    {tUi('Group name')}
                    <Input
                      required
                      maxLength={100}
                      value={dialog.group.label}
                      onChange={(e) => change('label', e.target.value)}
                    />
                  </label>
                  <label className="grid gap-1 text-sm">
                    {tUi('Description')}
                    <Input
                      maxLength={250}
                      value={dialog.group.topic}
                      onChange={(e) => change('topic', e.target.value)}
                    />
                  </label>
                  <label className="grid gap-1 text-sm">
                    {tUi('Display order')}
                    <Input
                      required
                      type="number"
                      min={0}
                      max={1000}
                      value={dialog.group.position}
                      onChange={(e) => change('position', Number(e.target.value))}
                    />
                  </label>
                  {view === 'shared' && (
                    <label className="flex items-center gap-2 text-sm">
                      <input
                        type="checkbox"
                        checked={dialog.group.published}
                        onChange={(e) => change('published', e.target.checked)}
                      />
                      {tUi('Publish to workspace')}
                    </label>
                  )}
                </>
              )}
              {editingText && (
                <TemplateText
                  audience={target}
                  value={dialog.text}
                  onChange={(text) => open({ ...dialog, text })}
                />
              )}
              {dialog.kind === 'deleteTemplate' && (
                <blockquote className="rounded-lg border bg-muted/40 p-3 text-sm">
                  <RequestPreview text={dialog.group.prompts[dialog.index]} />
                </blockquote>
              )}
              {feedback && (
                <div role="alert" className="space-y-1 text-sm text-destructive">
                  {feedback}
                  <button
                    type="button"
                    className="block underline"
                    onClick={() => {
                      show(null);
                      reload();
                    }}
                  >
                    {tUi('Reload library')}
                  </button>
                </div>
              )}
              <DialogFooter>
                <Button type="button" variant="outline" disabled={busy} onClick={() => show(null)}>
                  {tUi('Cancel')}
                </Button>
                <Button
                  type="submit"
                  variant={dialog.kind.startsWith('delete') ? 'destructive' : 'default'}
                  disabled={busy || (editingText && !dialog.text.trim())}
                >
                  {editingGroup ? tUi('Save group') : editingText ? tUi('Save template') : title}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      )}
    </section>
  );
}
