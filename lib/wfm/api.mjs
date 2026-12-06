import { createOperations } from './operations.mjs';
import { createAnalytics, calendarExport, csvExport } from './analytics.mjs';
import { wfmStore, datasetFacts, readResource } from './store.mjs';
import { fail, paging, pagination } from './domain.mjs';
import { HISTORY_COLUMNS, GENESYS_MAPPING } from './history.mjs';
import { wfmBody, wfmResponse } from './http.mjs';
import { createIntegrations } from './integrations.mjs';
import { jobPermission } from './authorization.mjs';
import { requestPublishesSchedule } from './request-permissions.mjs';
const routes = [];
const add = (method, path, permission, run, status = 200) => routes.push({
  method,
  path,
  permission,
  status,
  run,
  pattern: new RegExp('^' + path.replace(/:([a-zA-Z]+)/g, '(?<$1>[^/]+)') + '$')
});
const paged = (items, q) => {
  const {
    page,
    pageSize
  } = paging(q);
  return {
    items: items.slice((page - 1) * pageSize, page * pageSize),
    pagination: pagination(page, pageSize, items.length)
  };
};
const download = (body, format, name) => new Response(body, {
  headers: {
    'Content-Type': format,
    'Content-Disposition': `attachment; filename="${name}"`,
    'Cache-Control': 'no-store'
  }
});
const job = kind => async c => ({
  job: await c.store.enqueue(c.p.unit, {
    ...c.body,
    jobKind: kind
  }, c.actor, c.scope)
});
add('GET', 'capabilities', ['workforce:read', 'workforce:self'], async () => ({
  intervalSeconds: 900,
  channels: ['voice', 'video', 'chat', 'email', 'sms', 'whatsapp'],
  historyColumns: HISTORY_COLUMNS,
  importPresets: {
    genesys: GENESYS_MAPPING
  },
  limits: {
    importBytes: 8 * 1024 * 1024,
    importRows: 100000,
    forecastDays: 42,
    pageSize: 100
  },
  authentication: 'Shared browser session or Authorization: Bearer access token',
  concurrency: 'Version fields and commandId idempotency',
  notifications: 'Authenticated cursor polling; acknowledgement is per user'
}));
add('GET', 'catalog', 'workforce:configure', async c => await c.store.catalog(c.scope));
add('GET', 'units', 'workforce:read', async c => paged(await c.store.units(c.scope), c.q));
add('GET', 'units/:unit/directory', 'workforce:read', async c => await c.store.directory(c.p.unit, c.scope));
add('GET', 'dashboard', 'workforce:read', async c => {
  const units = await c.store.units(c.scope);
  const items = await Promise.all(units.map(async unit => ({ id: unit.id, name: unit.name, timezone: unit.timezone, config: { sandbox: unit.config.sandbox }, ...await c.analytics.overview(unit.id, c.scope) })));
  return { items, totals: { units: items.length, agents: items.reduce((n, u) => n + u.agents, 0), groups: items.reduce((n, u) => n + u.groups, 0), published: items.reduce((n, u) => n + u.published, 0), pendingRequests: items.reduce((n, u) => n + u.pending_requests, 0), pendingJobs: items.reduce((n, u) => n + u.pending_jobs, 0) } };
});
add('POST', 'units', 'workforce:configure', async c => ({
  item: await c.store.saveUnit(c.body, c.actor, c.scope)
}), 201);
add('GET', 'units/:unit', 'workforce:read', async c => ({
  item: await c.store.unit(c.p.unit, c.scope)
}));
add('PUT', 'units/:unit', 'workforce:configure', async c => ({
  item: await c.store.saveUnit(c.body, c.actor, c.scope, c.p.unit)
}));
add('GET', 'units/:unit/overview', 'workforce:read', async c => ({
  overview: await c.analytics.overview(c.p.unit, c.scope)
}));
add('POST', 'units/:unit/retention', 'workforce:configure', async c => await c.operations.retention(c.p.unit, c.body, c.actor, c.scope));
for (const resource of ['datasets', 'forecasts', 'schedules', 'jobs', 'requests', 'rounds', 'audit']) add('GET', `units/:unit/${resource}`, 'workforce:read', async c => await c.store.list(c.p.unit, c.scope, resource, paging(c.q)));
add('POST', 'units/:unit/imports', 'workforce:import', job('import'), 202);
add('POST', 'units/:unit/imports/native', 'workforce:import', job('native_history'), 202);
add('POST', 'units/:unit/imports/sample', 'workforce:import', job('sample'), 202);
add('GET', 'units/:unit/datasets/:id', 'workforce:read', async c => {
  await c.store.unit(c.p.unit, c.scope);
  return {
    item: await readResource(c.store.pool, 'wfm_datasets', c.p.id, c.p.unit),
    ...paged(await datasetFacts(c.store.pool, c.p.id), c.q)
  };
});
add('POST', 'units/:unit/datasets/:id/commit', 'workforce:import', async c => ({
  item: await c.store.commitDataset(c.p.unit, c.p.id, c.body, c.actor, c.scope)
}));
add('GET', 'units/:unit/jobs/:id', 'workforce:read', async c => {
  await c.store.unit(c.p.unit, c.scope);
  const {
    input,
    request_hash,
    request_key,
    lease_token,
    ...item
  } = await readResource(c.store.pool, 'wfm_jobs', c.p.id, c.p.unit);
  return {
    item
  };
});
add('POST', 'units/:unit/jobs/:id/cancel', ['workforce:import', 'workforce:forecast', 'workforce:schedule'], async c => {
  await c.store.unit(c.p.unit, c.scope);
  const item = await readResource(c.store.pool, 'wfm_jobs', c.p.id, c.p.unit);
  const permission = jobPermission(item.kind);
  if (!c.auth.can(permission) || item.created_by !== c.actor) fail('Only the submitting user can cancel this job.', 'forbidden', 403);
  // Re-resolve scope for this job's operation; another grant must not widen it.
  return c.authorize(permission, async auth => ({
    item: await c.store.cancelJob(c.p.unit, c.p.id, c.actor, auth.scope)
  }));
});
add('POST', 'units/:unit/forecasts', 'workforce:forecast', job('forecast'), 202);
add('GET', 'units/:unit/forecasts/:id', 'workforce:read', async c => {
  const {
    intervals,
    ...item
  } = await c.store.forecast(c.p.unit, c.p.id, c.scope);
  const rows = intervals.filter(r => (!c.q.get('groupId') || r.groupId === c.q.get('groupId')) && (!c.q.get('from') || r.at >= c.q.get('from')) && (!c.q.get('to') || r.at < c.q.get('to')));
  return {
    item,
    ...paged(rows, c.q)
  };
});
add('POST', 'units/:unit/forecasts/:id/approve', 'workforce:forecast', async c => ({
  item: await c.store.approveForecast(c.p.unit, c.p.id, c.body, c.actor, c.scope)
}));
add('POST', 'units/:unit/schedules/generate', 'workforce:schedule', job('schedule'), 202);
add('POST', 'units/:unit/schedules', 'workforce:schedule', async c => ({
  item: await c.operations.saveSchedule(c.p.unit, null, c.body, c.actor, c.scope)
}), 201);
add('GET', 'units/:unit/schedules/:id', 'workforce:read', async c => ({
  item: await c.operations.schedule(c.p.unit, c.p.id, c.scope)
}));
add('PUT', 'units/:unit/schedules/:id', 'workforce:schedule', async c => ({
  item: await c.operations.saveSchedule(c.p.unit, c.p.id, c.body, c.actor, c.scope)
}));
add('POST', 'units/:unit/schedules/:id/publish', 'workforce:publish', async c => ({
  item: await c.operations.publishSchedule(c.p.unit, c.p.id, c.body, c.actor, c.scope)
}));
add('POST', 'units/:unit/schedules/:id/activities/propose', 'workforce:schedule', async c => await c.operations.activity(c.p.unit, c.p.id, c.body, c.actor, c.scope, true));
add('POST', 'units/:unit/schedules/:id/activities', 'workforce:schedule', async c => ({
  item: await c.operations.activity(c.p.unit, c.p.id, c.body, c.actor, c.scope)
}));
add('GET', 'units/:unit/schedules/:id/revisions/:revision', 'workforce:read', async c => ({
  item: await c.operations.revision(c.p.unit, c.p.id, c.p.revision, c.scope)
}));
add('POST', 'units/:unit/requests/:id/decision', 'workforce:requests', async c => {
  await c.store.unit(c.p.unit, c.scope);
  const request = await readResource(c.store.pool, 'wfm_requests', c.p.id, c.p.unit);
  const decide = async () => ({ item: await c.operations.decideRequest(c.p.unit, c.p.id, c.body, c.actor, c.scope) });
  if (!requestPublishesSchedule(request, c.body.status)) return decide();
  return c.authorize('workforce:publish', async auth => {
    await c.store.unit(c.p.unit, auth.scope);
    return decide();
  });
});
add('POST', 'units/:unit/rounds', 'workforce:bidding', async c => ({
  item: await c.operations.saveRound(c.p.unit, null, c.body, c.actor, c.scope)
}), 201);
add('PUT', 'units/:unit/rounds/:id', 'workforce:bidding', async c => ({
  item: await c.operations.saveRound(c.p.unit, c.p.id, c.body, c.actor, c.scope)
}));
add('POST', 'units/:unit/rounds/:id/action', 'workforce:bidding', async c => ({
  item: await c.operations.roundAction(c.p.unit, c.p.id, c.body, c.actor, c.scope)
}));
add('GET', 'units/:unit/scorecards', 'workforce:read', async c => paged(await c.operations.scorecards(c.p.unit, Object.fromEntries(c.q), c.scope), c.q));
add('POST', 'units/:unit/metrics', 'workforce:engagement', async c => await c.operations.recordMetrics(c.p.unit, c.body, c.actor, c.scope), 201);
add('GET', 'units/:unit/sources', 'workforce:read', async c => paged(await c.integrations.sources(c.p.unit, c.scope), c.q));
add('POST', 'units/:unit/sources', 'workforce:import', async c => ({
  item: await c.integrations.saveSource(c.p.unit, null, c.body, c.actor, c.scope)
}), 201);
add('PUT', 'units/:unit/sources/:id', 'workforce:import', async c => ({
  item: await c.integrations.saveSource(c.p.unit, c.p.id, c.body, c.actor, c.scope)
}));
add('GET', 'units/:unit/balances', 'workforce:requests', async c => paged(await c.integrations.balances(c.p.unit, c.scope), c.q));
add('POST', 'units/:unit/integrations/hr/balances', 'workforce:requests', async c => await c.integrations.importBalances(c.p.unit, c.body, c.actor, c.scope), 201);
add('POST', 'units/:unit/integrations/hr/absences', 'workforce:requests', async c => await c.integrations.importAbsences(c.p.unit, c.body, c.actor, c.scope));
add('GET', 'units/:unit/intraday', 'workforce:read', async c => {
  const {
    intervals,
    ...report
  } = await c.analytics.intraday(c.p.unit, Object.fromEntries(c.q), c.scope);
  return {
    report,
    ...paged(intervals, c.q)
  };
});
add('GET', 'units/:unit/reports', 'workforce:read', async c => {
  const report = await c.analytics.report(c.p.unit, Object.fromEntries(c.q), c.scope);
  const {
    rows,
    ...summary
  } = report.adherence;
  return {
    report: {
      ...report,
      adherence: summary
    },
    ...paged(rows, c.q)
  };
});
add('POST', 'units/:unit/capacity', 'workforce:read', async c => await c.analytics.capacity(c.p.unit, c.body, c.scope));
add('GET', 'units/:unit/export', 'workforce:export', async c => {
  let rows;
  const kind = c.q.get('kind');
  if (kind === 'forecast') rows = (await c.store.forecast(c.p.unit, c.q.get('id'), c.scope)).intervals;else if (kind === 'schedule') {
    const s = await c.operations.schedule(c.p.unit, c.q.get('id'), c.scope);
    if (!s.published_revision) fail('Publish a schedule before exporting it.');
    const r = await c.operations.revision(c.p.unit, s.id, s.published_revision, c.scope);
    rows = r.document.shifts.flatMap(s => s.activities.map(a => ({
      agentId: s.agentId,
      shiftId: s.id,
      ...a,
      revision: r.revision
    })));
  } else if (kind === 'adherence') rows = (await c.analytics.report(c.p.unit, Object.fromEntries(c.q), c.scope)).adherence.rows;else fail('Choose forecast, schedule or adherence export.');
  return download(csvExport(rows), 'text/csv; charset=utf-8', `workforce-${kind}.csv`);
});
add('GET', 'me/units', 'workforce:self', async c => paged(await c.operations.selfUnits(c.actor), c.q));
add('GET', 'me/schedule', 'workforce:self', async c => paged(await c.operations.selfSchedule(c.actor, Object.fromEntries(c.q)), c.q));
add('GET', 'me/trade-candidates', 'workforce:self', async c => paged(await c.operations.tradeCandidates(c.actor, Object.fromEntries(c.q)), c.q));
add('GET', 'me/calendar', 'workforce:self', async c => download(calendarExport(await c.operations.selfSchedule(c.actor, Object.fromEntries(c.q))), 'text/calendar; charset=utf-8', 'workforce.ics'));
add('GET', 'me/notifications', 'workforce:self', async c => await c.operations.selfNotifications(c.actor, c.q.get('after') || 0));
add('POST', 'me/notifications/:id/acknowledge', 'workforce:self', async c => ({
  item: await c.operations.acknowledge(c.actor, c.p.id)
}));
add('GET', 'me/requests', 'workforce:self', async c => await c.operations.selfRequests(c.actor, paging(c.q)));
add('POST', 'me/requests', 'workforce:self', async c => ({
  item: await c.operations.createRequest(c.body.unitId, c.body, c.actor)
}), 201);
add('POST', 'me/requests/:id/action', 'workforce:self', async c => ({
  item: await c.operations.selfRequestAction(c.p.id, c.body, c.actor)
}));
add('GET', 'me/rounds', 'workforce:self', async c => paged(await c.operations.selfRounds(c.actor), c.q));
add('POST', 'me/rounds/:id/bid', 'workforce:self', async c => ({
  item: await c.operations.bid(c.body.unitId, c.p.id, c.body, c.actor)
}));
add('GET', 'me/scorecards', 'workforce:self', async c => paged(await c.operations.scorecards(c.q.get('unitId'), Object.fromEntries(c.q), null, c.actor), c.q));
add('GET', 'me/balances', 'workforce:self', async c => paged(await c.integrations.balances(c.q.get('unitId'), null, c.actor), c.q));
add('GET', 'me/engagement/preferences', 'workforce:self', async c => ({
  item: await c.operations.engagementPreferences(c.q.get('unitId'), c.actor)
}));
add('POST', 'me/engagement/preferences', 'workforce:self', async c => ({
  item: await c.operations.engagementPreferences(c.body.unitId, c.actor, c.body)
}));
add('GET', 'me/leaderboard', 'workforce:self', async c => paged(await c.operations.leaderboard(c.q.get('unitId'), c.actor), c.q));
export const WFM_API_ROUTES = routes.map(({
  method,
  path,
  permission,
  status
}) => ({
  method,
  path,
  permission,
  status
}));
export async function dispatchWfm(request, context, withPermission, storeFactory = wfmStore) {
  const params = await context.params,
    pathname = (params.path || []).join('/') || 'capabilities';
  const route = routes.find(r => r.method === request.method && r.pattern.test(pathname));
  if (!route) return Response.json({
    apiVersion: 1,
    error: 'Workforce endpoint not found.',
    code: 'not_found'
  }, {
    status: 404,
    headers: {
      'Cache-Control': 'no-store'
    }
  });
  return withPermission(route.permission, (req, ctx, auth) => wfmResponse(async () => {
    const store = storeFactory(),
      body = ['POST', 'PUT'].includes(req.method) ? await wfmBody(req) : {};
    const operations = createOperations(store);
    return route.run({
      store,
      operations,
      integrations: createIntegrations(store, operations),
      analytics: createAnalytics(store),
      body,
      p: pathname.match(route.pattern).groups || {},
      q: new URL(req.url).searchParams,
      actor: String(auth.user.id),
      authorize: (permission, run) => withPermission(permission, (_request, _context, authorized) => wfmResponse(() => run(authorized), route.status))(req, ctx),
      scope: auth.scope,
      auth
    });
  }, route.status), {
    route: `wfm:${route.method}:${route.path}`
  })(request, context);
}
