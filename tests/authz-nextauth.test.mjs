import test from 'node:test';
import assert from 'node:assert/strict';
import { loadRoute } from './helpers/route-harness.mjs';

async function fixture() {
  const state = { user: { id: 'test-user', username: 'test@example.test', active: false, verified: true, auth_strategy: 'local', roles: ['agent'] }, writes: 0, provisioning: 0, sessions: 0, failLookup: false, desktopUserId: null };
  const lookup = async () => { if (state.failLookup) throw new Error('database unavailable'); return state.user; };
  const providers = Object.fromEntries(['google', 'github', 'facebook', 'credentials'].map(provider => [`next-auth/providers/${provider}`, { default: options => ({ id: provider, ...options }) }]));
  const { authOptions } = await loadRoute('app/api/auth/[...nextauth]/route.js', {
    'next/headers': { cookies: async () => ({ set: (...args) => { state.cookie = args; } }) },
    '@/lib/mfa/service.mjs': {
      requireMfa: async (user, purpose) => state.mfa ? { challenge: purpose } : null,
      consumeProof: async (proof, purpose) => {
        if (proof !== 'accepted' || purpose !== 'web') throw new Error('Rejected');
        return { user: state.user, provider: 'google' };
      },
    },
    ...providers,
    'next-auth': { default: () => () => {} },
    '@/lib/desktop-auth.mjs': { consumeDesktopAuth: async () => state.desktopUserId },
    '@/lib/nextauth-pg-adapter': { PostgresNextAuthAdapter: () => ({}) },
    '@/lib/pgdb': { PgDb: { findUserByUsername: lookup, findUserById: lookup, updateUserById: async () => { state.writes++; }, upsertUserByUsername: async () => { state.writes++; } } },
    '@/lib/auth': { authenticateUser: lookup },
    '@/lib/accounts/onboarding.mjs': { googleAccess: async (email,profile) => {assert.equal(profile.email,email);assert.equal(profile.email_verified,true);} },
    '@/lib/postgres.mjs': { getPostgresPool: () => ({ query: async () => ({ rows: [{ enabled: true }] }) }) },
    '@/lib/telnyx-credentials': { createUserTelephonyCredentials: async () => { state.provisioning++; return { id: 'credential' }; } },
    '@/lib/auth-logging.mjs': { authErrorPayload: () => ({}), authUserPayload: () => ({}), logAuthEvent: () => {}, normalizeAuthEmail: email => String(email || '').trim().toLowerCase() },
    '@/lib/auth-session-tracking.mjs': { completeTrackedLogout: async () => {}, openTrackedAuthSession: async () => { state.sessions++; return {}; } },
    '@/lib/authz/page-access-server.mjs': { authzSnapshotFor: async () => ({ screens: [] }) },
  });
  return { state, authOptions };
}

function assertNoEffects(state) {
  assert.deepEqual([state.writes, state.provisioning, state.sessions], [0, 0, 0]);
}

test('NextAuth credentials rejects inactive accounts before telephony provisioning', async () => {
  const { state, authOptions } = await fixture();
  const credentials = authOptions.providers.find(provider => provider.id === 'credentials');
  const input = { username: state.user.username, password: 'valid-test-password' };
  assert.equal(await credentials.authorize(input), null);
  assertNoEffects(state);
  state.user.active = true;
  state.user.telephony_credentials_id = 'existing-credential';
  assert.equal((await credentials.authorize(input)).id, state.user.id);
});

test('NextAuth desktop sign-in requires an approved exchange and an active account', async () => {
  const { state, authOptions } = await fixture();
  const desktop = authOptions.providers.find(provider => provider.id === 'desktop');
  const input = { requestId: 'test-request', verifier: 'test-verifier' };
  state.user.active = true;
  assert.equal(await desktop.authorize(input), null);
  state.desktopUserId = state.user.id;
  state.user.active = false;
  assert.equal(await desktop.authorize(input), null);
  state.user.active = true;
  assert.equal((await desktop.authorize(input)).id, state.user.id);
  state.user = null;
  assert.equal(await desktop.authorize(input), null);
  state.failLookup = true;
  await assert.rejects(desktop.authorize(input), /database unavailable/);
  assertNoEffects(state);
});

for (const provider of ['credentials', 'desktop', 'google', 'github', 'facebook']) {
  test(`NextAuth ${provider} sign-in rejects inactive accounts and lookup failures before writes`, async () => {
    const { state, authOptions } = await fixture();
    const input = { user: { id: state.user.id, email: state.user.username }, account: { provider }, profile: { email_verified: true, email: state.user.username } };
    assert.equal(await authOptions.callbacks.signIn(input), false);
    assertNoEffects(state);
    state.user.active = true;
    assert.equal(await authOptions.callbacks.signIn(input), true);
    state.failLookup = true;
    assert.equal(await authOptions.callbacks.signIn(input), false);
    assertNoEffects(state);
  });
}

for (const oauth of [false, true]) {
  test(`NextAuth JWT rejects inactive accounts before provisioning or tracking (OAuth: ${oauth})`, async () => {
    const { state, authOptions } = await fixture();
    const token = { id: state.user.id, email: state.user.username };
    const input = { token, user: { id: state.user.id, email: state.user.username }, ...(oauth ? { account: { provider: 'google' }, profile: { email_verified: true, email: state.user.username } } : {}) };
    assert.equal(await authOptions.callbacks.jwt(input), null);
    assertNoEffects(state);
    state.user.active = true;
    state.user.telephony_credentials_id = 'existing-credential';
    assert.equal((await authOptions.callbacks.jwt(input)).id, state.user.id);
    assert.equal(state.sessions, 1);
  });
}

for (const withEmail of [false, true]) {
  test(`NextAuth session rejects a disabled existing session (email lookup: ${withEmail})`, async () => {
    const { state, authOptions } = await fixture();
    const input = { session: { user: {} }, token: { id: state.user.id, ...(withEmail ? { email: state.user.username } : {}) } };
    assert.equal(await authOptions.callbacks.session(input), null);
    assertNoEffects(state);
    state.user.active = true;
    state.user.telephony_credentials_id = 'existing-credential';
    assert.equal((await authOptions.callbacks.session(input)).user.id, state.user.id);
  });
}

test('desktop browser handoff freshness tracks a new Google login, not ordinary JWT refresh', async () => {
  const {state,authOptions}=await fixture();state.user.active=true;state.user.telephony_credentials_id='existing';
  const token={id:state.user.id,email:state.user.username,authProvider:'credentials',authenticatedAt:1};
  const fresh=await authOptions.callbacks.jwt({token,user:{id:state.user.id,email:state.user.username},account:{provider:'google'},profile:{email:state.user.username}});
  assert.equal(fresh.authProvider,'google');assert.ok(fresh.authenticatedAt>1);
  const time=fresh.authenticatedAt;
  const refreshed=await authOptions.callbacks.jwt({token:fresh});assert.equal(refreshed.authenticatedAt,time);
});

test('web credentials and OAuth stop before sessions or voice credentials when MFA is required', async () => {
  const { state, authOptions } = await fixture();
  state.user.active = true;
  state.mfa = true;
  const credentials = authOptions.providers.find(provider => provider.id === 'credentials');
  const user = await credentials.authorize({ username: state.user.username, password: 'valid-test-password' });
  for (const provider of ['credentials', 'google', 'facebook', 'github']) {
    const url = await authOptions.callbacks.signIn({ user, account: { provider }, profile: { email_verified: true, email: user.email } });
    assert.equal(new URL(url).search, '?mfa=1');
    assert.equal(state.cookie[1], 'web:' + provider);
    assert.equal(state.cookie[2].httpOnly, true);
    assert.equal(state.cookie[2].path, '/api/auth/mfa');
    assertNoEffects(state);
  }
  const mfa = authOptions.providers.find(provider => provider.id === 'mfa');
  assert.equal(await mfa.authorize({ proof: 'invalid' }), null);
  const completed = await mfa.authorize({ proof: 'accepted' });
  assert.equal(completed.id, state.user.id);
  assert.equal(completed.primaryProvider, 'google');
  assert.equal(await authOptions.callbacks.signIn({ user: completed, account: { provider: 'mfa' } }), true);
});
