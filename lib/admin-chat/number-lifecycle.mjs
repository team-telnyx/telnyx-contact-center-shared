import { z } from 'zod';
import { digest } from '../ai-reporting/hash.mjs';
import { accessible, visibleIds } from './tool-scope.mjs';
import { voiceRequest } from './voice-changes.mjs';
import { configurationView } from './configuration-reads.mjs';

const id = z.string().regex(/^[A-Za-z0-9_-]{1,160}$/);
const e164 = z.string().regex(/^\+[1-9]\d{6,14}$/);
const country = z.string().regex(/^[A-Z]{2}$/);
const numberType = z.enum(['local', 'toll_free', 'mobile', 'national', 'shared_cost']);
const base = z.strictObject({ numberId: id });
const unavailable = () =>
  Object.assign(Error('Number or requested configuration unavailable'), { status: 404 });
const conflict = () => Object.assign(Error('Number configuration changed or is protected'), { status: 409 });
const path = (a) => '/phone_numbers/' + a.numberId;
const managed = {
  family: 'voice',
  provider: true,
  usesRawScope: true,
  target: (a) => 'phone-number/' + a.numberId,
  authorize(db, a, scopes, { keys, preview }) {
    keys.forEach((key, i) => {
      if (key.startsWith('numbers:')) accessible(scopes[i], a.numberId);
      else if (key === 'messaging_admin:read') {
        for (const profile of [a.profileId, preview?.before?.profileId].filter(Boolean))
          accessible(scopes[i], profile);
      }
    });
  },
};
function inventory(scope) {
  if (visibleIds(scope) !== null)
    throw Object.assign(Error('Account inventory permission required'), { status: 403 });
}
function availableView(n) {
  return {
    number: n.phone_number,
    type: n.phone_number_type,
    price: n.cost_information ?? null,
    features: n.features ?? [],
    region: n.region_information ?? [],
  };
}
const searchSchema = z.strictObject({
  country,
  numberType: numberType.optional(),
  contains: z
    .string()
    .regex(/^[0-9]{1,15}$/)
    .optional(),
  areaCode: z
    .string()
    .regex(/^[0-9]{1,8}$/)
    .optional(),
  state: z.string().max(100).optional(),
  rateCenter: z.string().max(100).optional(),
  startsWith: z
    .string()
    .regex(/^[0-9]{1,15}$/)
    .optional(),
  endsWith: z
    .string()
    .regex(/^[0-9]{1,15}$/)
    .optional(),
  bestEffort: z.boolean().optional(),
  quickship: z.boolean().optional(),
  reservable: z.boolean().optional(),
  excludeHeld: z.boolean().optional(),
  excludePreviouslyOwned: z.boolean().optional(),
  bundle: z.boolean().optional(),
  consecutive: z.boolean().optional(),
  limit: z.int().min(1).max(100).default(25),
  locality: z.string().max(100).optional(),
  features: z
    .array(z.enum(['voice', 'sms', 'mms', 'fax', 'emergency', 'hd_voice']))
    .max(6)
    .optional(),
});
async function search(request, a) {
  const params = new URLSearchParams({
    'filter[country_code]': a.country,
    'filter[limit]': String(a.limit ?? 25),
  });
  if (a.numberType) params.set('filter[phone_number_type]', a.numberType);
  if (a.contains) params.set('filter[phone_number][contains]', a.contains);
  const filters = {
    areaCode: 'national_destination_code',
    state: 'administrative_area',
    rateCenter: 'rate_center',
    bestEffort: 'best_effort',
    quickship: 'quickship',
    reservable: 'reservable',
    excludeHeld: 'exclude_held_numbers',
    excludePreviouslyOwned: 'exclude_prev_owned_numbers',
    bundle: 'telnyx_bundle',
    consecutive: 'consecutive',
  };
  for (const [key, field] of Object.entries(filters))
    if (a[key]) params.set('filter[' + field + ']', String(a[key]));
  if (a.startsWith) params.set('filter[phone_number][starts_with]', a.startsWith);
  if (a.endsWith) params.set('filter[phone_number][ends_with]', a.endsWith);
  if (a.locality) params.set('filter[locality]', a.locality);
  for (const feature of a.features || []) params.append('filter[features]', feature);
  const { data } = await request('/available_phone_numbers?' + params);
  if (!Array.isArray(data)) throw unavailable();
  return data.map(availableView);
}
export function numberMarketReads(authz, scopeFor, request = voiceRequest) {
  if (!authz.can('numbers:read')) return {};
  const tool = (description, schema, fn) => ({
    family: 'voice',
    description,
    schema,
    async run(args) {
      const scope = await scopeFor('numbers:read');
      if (args.numberId) accessible(scope, args.numberId);
      else inventory(scope);
      return fn(args);
    },
  });
  return {
    search_available_phone_numbers: tool(
      'Search available Telnyx numbers and review their quoted prices before ordering.',
      searchSchema,
      (a) => search(request, a),
    ),
    get_number_market_information: tool(
      'Look up country regulatory requirements, inventory coverage or LERG locality suggestions before ordering.',
      z.strictObject({
        view: z.enum(['requirements', 'coverage', 'localities']),
        country,
        numberType: numberType.optional(),
        query: z.string().min(2).max(64).optional(),
        page: z.number().int().min(1).max(10000).default(1),
      }),
      async (a) => {
        const params = new URLSearchParams({
          'filter[country_code]': a.country,
          'page[number]': String(a.page),
          'page[size]': '25',
        });
        if (a.numberType) params.set('filter[phone_number_type]', a.numberType);
        if (a.view === 'coverage') params.set('filter[groupBy]', 'npa');
        if (a.view === 'localities' && !a.query)
          throw Object.assign(Error('Locality query required'), { status: 422 });
        const url =
          a.view === 'localities'
            ? '/lerg/typeahead?' + new URLSearchParams({ country_iso: a.country, query: a.query })
            : (a.view === 'coverage' ? '/inventory_coverage?' : '/regulatory_requirements?') + params;
        return configurationView(await request(url));
      },
    ),
    ...(authz.can('numbers:update')
      ? {
          get_phone_number_features: tool(
            'Look up carrier features for a selected inventory number.',
            base,
            async (a) => {
              accessible(await scopeFor('numbers:update'), a.numberId);
              const n = (await request(path(a))).data;
              if (n?.id !== a.numberId || !e164.safeParse(n.phone_number).success) throw unavailable();
              return configurationView(
                await request('/numbers_features', {
                  method: 'POST',
                  body: { phone_numbers: [n.phone_number] },
                }),
              );
            },
          ),
        }
      : {}),
  };
}
export const numberLifecycle = {
  propose_order_phone_numbers: {
    ...managed,
    requiresReceipt: true,
    creates: true,
    permissions: ['numbers:read', 'numbers:create'],
    target: (a) => 'number-order/' + a.numbers.slice().sort().join(','),
    description:
      'Preview ordering specific available E.164 numbers in one country, including price per number. Approval submits a billable number order. Provisioning can still be pending.',
    schema: z.strictObject({
      country,
      numbers: z
        .array(e164)
        .min(1)
        .max(10)
        .refine((v) => new Set(v).size === v.length),
    }),
    authorize(db, a, scopes) {
      scopes.forEach(inventory);
    },
    async snapshot(db, a, { voice = voiceRequest } = {}, row) {
      const after = { orderedNumbers: [...a.numbers].sort(), country: a.country };
      if (row?.receipt) {
        const { data } = await voice('/number_orders/' + row.receipt.orderId);
        const numbers = data?.phone_numbers?.map((n) => n.phone_number).sort();
        return {
          before: null,
          after,
          impact: row.preview.impact,
          revision: null,
          matches:
            data?.id === row.receipt.orderId &&
            digest(numbers ?? []) === digest(after.orderedNumbers) &&
            !['failure', 'cancelled'].includes(data.status),
        };
      }
      const quotes = await Promise.all(
        after.orderedNumbers.map(async (number) => {
          const match = (await search(voice, { country: a.country, contains: number.slice(1) })).find(
            (n) => n.number === number,
          );
          if (!match?.price) throw unavailable();
          return { number, price: match.price, type: match.type };
        }),
      );
      return {
        before: null,
        after,
        impact: { quotes, action: 'Submit a billable order. Regulatory approval may still be required.' },
        revision: digest(quotes),
        matches: false,
      };
    },
    async dispatch(db, a, s, { voice = voiceRequest } = {}) {
      const { data } = await voice('/number_orders', {
        method: 'POST',
        body: { phone_numbers: a.numbers.map((phone_number) => ({ phone_number })) },
      });
      if (!id.safeParse(data?.id).success) throw conflict();
      return { orderId: data.id, status: data.status };
    },
  },
  propose_phone_messaging_profile: {
    ...managed,
    permissions: ['numbers:read', 'numbers:update', 'messaging_admin:read'],
    description:
      'Review assigning or removing the Telnyx messaging profile on a number. Uses the number inventory account.',
    schema: base.extend({ profileId: id.nullable() }),
    async snapshot(db, a, { voice = voiceRequest } = {}) {
      const n = (await voice(path(a) + '/messaging')).data;
      if (n?.id !== a.numberId) throw unavailable();
      if (a.profileId && (await voice('/messaging_profiles/' + a.profileId)).data?.id !== a.profileId)
        throw unavailable();
      const before = { profileId: n.messaging_profile_id || null },
        after = { profileId: a.profileId };
      return {
        before,
        after,
        impact: { numberId: a.numberId, phoneNumber: n.phone_number },
        revision: digest(before),
        matches: before.profileId === a.profileId,
      };
    },
    async dispatch(db, a, s, { voice = voiceRequest } = {}) {
      await voice(path(a) + '/messaging', {
        method: 'PATCH',
        body: { messaging_profile_id: a.profileId ?? '' },
      });
    },
  },
  propose_release_phone_number: {
    ...managed,
    requiresReceipt: true,
    permissions: ['numbers:read', 'numbers:delete'],
    description:
      'Preview permanent release of an owned number, including its current voice and messaging bindings. A locked number requires a separate reviewed unlock.',
    schema: base,
    async snapshot(db, a, { voice = voiceRequest } = {}, row) {
      if (row?.receipt?.releasedNumberId === a.numberId) {
        const result = await voice(
          '/phone_numbers?' +
            new URLSearchParams({ 'filter[phone_number]': row.preview.before.number, 'page[size]': '100' }),
        );
        if (
          !Array.isArray(result.data) ||
          result.data.some((n) => n.phone_number !== row.preview.before.number) ||
          Number(result.meta?.total_pages) > 1
        )
          throw conflict();
        return { ...row.preview, matches: !result.data.some((n) => n.id === a.numberId) };
      }
      const number = (await voice(path(a))).data;
      if (number?.id !== a.numberId) throw unavailable();
      if (number.deletion_lock_enabled || number.release_in_progress) throw conflict();
      const before = {
        id: number.id,
        number: number.phone_number,
        connection: number.connection_id ?? null,
        profile: number.messaging_profile_id ?? null,
        emergencyEnabled: number.emergency_enabled ?? null,
      };
      return {
        before,
        after: null,
        impact: { number: number.phone_number, action: 'Release number and stop service' },
        revision: digest([before, number.updated_at]),
        matches: false,
      };
    },
    async dispatch(db, a, s, { voice = voiceRequest } = {}) {
      await voice(path(a), { method: 'DELETE' });
      return { releasedNumberId: a.numberId };
    },
  },
};
