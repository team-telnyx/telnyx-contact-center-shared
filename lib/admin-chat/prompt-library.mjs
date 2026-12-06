import { supervisorGroups } from './supervisor-templates.mjs';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { MAX_SHARED_PROMPTS, auditPrompts, promptGroups } from './catalog.mjs';
import { adherencePrompt, reportExportPrompts, assistantAnalyticsPrompts, agentGroups, helpPrompts, monitoringPrompts, personalPrompts } from './workspace-prompts.mjs';
import { canOpenCopilot, workspaces } from './workspaces.mjs';
import { isUiLocale } from '../i18n/locales.mjs';

const reject = (status, message) => {
  throw Object.assign(new Error(message), { status });
};
const identity = { id: z.uuid().optional(), version: z.int().nonnegative() };
export const groupSchema = z.strictObject({
  ...identity,
  sourceKey: z.string().max(80).nullable().optional(),
  label: z.string().trim().min(1).max(100),
  topic: z.string().trim().max(250),
  position: z.int().min(0).max(1000),
  published: z.boolean(),
  prompts: z
    .array(z.string().trim().min(1).max(2000))
    .max(50)
    .refine((items) => new Set(items).size === items.length),
});
export const deleteGroupSchema = z.strictObject({ id: z.uuid(), version: z.int().positive() });

export function libraryAccess(authz, params, writing = false) {
  const workspace = params.get('workspace') || 'admin';
  const target = params.get('audience') || workspace;
  const locale = params.get('locale') || 'en-US';
  const view = params.get('view') || 'chat';
  if (!Object.hasOwn(workspaces, target) || !isUiLocale(locale) || !['chat', 'shared', 'mine'].includes(view))
    reject(400, 'Invalid library');
  if (!authz.user?.id || !canOpenCopilot(authz.can, workspace)) reject(403, 'Access denied');
  const manager = workspace === 'admin' && authz.can('administration_chat:prompts.manage');
  if (target !== workspace && !(manager && view === 'shared')) reject(403, 'Access denied');
  if (writing && !(view === 'mine' || (view === 'shared' && manager))) reject(403, 'Access denied');
  return { target, locale, view, manager, actor: String(authz.user.id), can: authz.can };
}

function defaultsFor({ target, view, manager, can }) {
  const fullLibrary = view === 'shared' && manager;
  const catalogue =
    target === 'admin'
      ? [...promptGroups.map(g=>g.id === 'system-audit' && !fullLibrary
          ? {...g,prompts:auditPrompts.filter(p=>p.permissions.every(can)).map(p=>p.text)} : g).filter(g=>g.prompts.length),helpPrompts]
      : target === 'supervisor'
        ? [monitoringPrompts, ...promptGroups.filter(g => g.id === 'reporting'), ...supervisorGroups, (manager || can('interactions_history:read')) ? assistantAnalyticsPrompts : {...assistantAnalyticsPrompts,prompts:assistantAnalyticsPrompts.prompts.slice(0,1)}, personalPrompts, helpPrompts]
        : [...agentGroups.map(g => g.id === 'my-wfm' && (manager || can('agent:self')) ? {...g,prompts:[...g.prompts,adherencePrompt]} : g), helpPrompts];
  if (target !== 'agent' && (fullLibrary || ['reports:export','reports:ai','reports:read','screen:supervisor.ai-reporting'].every(can))) {
    catalogue.push(reportExportPrompts);
  }
  if (view === 'shared' && manager) return catalogue;
  return catalogue.filter(({ id, permission }) => {
    if (id === 'assistant-analytics') return ['ai_assistants:read','ai_insights:read','reports:read','reports:ai','screen:supervisor.ai-reporting'].every(can);
    if (target === 'agent') return !permission || can(permission);
    if (id === 'flow-inspection') return can('call_flows:read');
    if (id === 'workflow-inspection') return can('workflows:read');
    if (id === 'presence-statuses') return can('statuses:read');
    if (id === 'monitoring') return can('monitor:read');
    if (id === 'incident-review' && !can('monitor:read')) return false;
    if (id === 'telnyx-conversations') return can('ai_assistants:read') && can('ai_insights:read');
    if (id === 'users') return can('users:read');
    if (id === 'personal') return can('agent:self') || can('workforce:self');
    if (id === 'reporting' || supervisorGroups.some(group => group.id === id))
      return (!permission || can(permission)) && ['reports:read', 'reports:ai', 'screen:supervisor.ai-reporting'].every(can);
    return true;
  });
}

export async function listPromptGroups(db, access, translate = (text) => text) {
  const { target, locale, actor, view, manager } = access;
  const { rows } = await db.query(
    `SELECT id,source_key AS "sourceKey",owner_id IS NOT NULL AS private,version,label,topic,position,prompts,published
     FROM cc_chat_prompt_groups WHERE workspace=$1 AND locale=$2 AND
     (($4 <> 'mine' AND owner_id IS NULL) OR ($4 <> 'shared' AND owner_id=$3))`,
    [target, locale, actor, view],
  );
  const overrides = new Map(rows.filter((r) => r.sourceKey).map((r) => [r.sourceKey, r]));
  const builtins =
    view === 'mine'
      ? []
      : defaultsFor(access).map(
          (g, index) =>
            overrides.get(g.id) || {
              id: g.id,
              sourceKey: g.id,
              private: false,
              version: 0,
              label: translate(g.label),
              topic: translate(g.topic),
              position: (index + 1) * 10,
              prompts: g.prompts.map(translate),
              published: true,
            },
        );
  return [...builtins, ...rows.filter((r) => !r.sourceKey)]
    .filter((g) => (view === 'shared' && manager) || view === 'mine' || (g.published && g.prompts.length))
    // Keep an older shared override intact in the editor, including requests beyond the published limit.
    .map((g) =>
      !g.private && !(view === 'shared' && manager) && g.prompts.length > MAX_SHARED_PROMPTS
        ? { ...g, prompts: g.prompts.slice(0, MAX_SHARED_PROMPTS) }
        : g,
    )
    .sort(
      (a, b) => a.position - b.position || a.label.localeCompare(b.label, locale) || a.id.localeCompare(b.id),
    );
}

export async function savePromptGroup(db, access, group) {
  const { view, target, locale, actor } = access;
  const { id, version, sourceKey = null, label, topic, position, published, prompts } = group;
  const owner = view === 'mine' ? actor : null;
  if (sourceKey && (owner || !defaultsFor(access).some((g) => g.id === sourceKey)))
    reject(400, 'Unknown shared group');
  const updating = version > 0;
  if (published && !owner && (prompts.length === 0 || prompts.length > MAX_SHARED_PROMPTS))
    reject(400, 'Published shared groups must contain between 1 and 10 templates.');
  if (Boolean(id) !== updating) reject(400, 'Invalid group');
  const args = [
    id || randomUUID(),
    target,
    locale,
    owner,
    sourceKey,
    label,
    topic,
    position,
    published,
    JSON.stringify(prompts),
  ];
  const result = id
    ? await db.query(
        `UPDATE cc_chat_prompt_groups SET label=$6,topic=$7,position=$8,published=$9,prompts=$10,version=version+1
     WHERE id=$1 AND workspace=$2 AND locale=$3 AND owner_id IS NOT DISTINCT FROM $4
     AND source_key IS NOT DISTINCT FROM $5 AND version=$11 RETURNING id,version`,
        [...args, version],
      )
    : await db.query(
        `INSERT INTO cc_chat_prompt_groups(id,workspace,locale,owner_id,source_key,label,topic,position,published,prompts)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT DO NOTHING RETURNING id,version`,
        args,
      );
  if (!result.rowCount) reject(409, 'Group changed. Reload the library.');
  return result.rows[0];
}

export async function deletePromptGroup(db, { target, locale, view, actor }, { id, version }) {
  const result = await db.query(
    `DELETE FROM cc_chat_prompt_groups WHERE id=$1 AND workspace=$2 AND locale=$3
    AND owner_id IS NOT DISTINCT FROM $4 AND version=$5 RETURNING id`,
    [id, target, locale, view === 'mine' ? actor : null, version],
  );
  if (!result.rowCount) reject(409, 'Group changed. Reload the library.');
}
