import assert from 'node:assert';
import { describe, it } from 'node:test';
import { mkdtemp, rm, mkdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventEmitter } from 'node:events';
import { provisionAzureKeyVaultOnly, provisionAzureInfra } from '../lib/azure-cloud.mjs';

// Focused tests for provisionAzureKeyVaultOnly — the targeted
// (`-target=module.secrets`) terraform apply that bootstraps ONLY the
// resource group + Key Vault ahead of the certificate step, making the
// Azure wizard flow single-pass (see wizard.mjs's runAzureWizardTail and
// runAzureCertificateStep for the full picture). Mirrors gcp-cloud.test.mjs's
// fakeSpawnFactory/makeIo test-double style.

function fakeSpawnFactory({ exitCode = 0, stdoutChunks = ['Apply complete!\n'] } = {}) {
  return () => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    process.nextTick(() => {
      for (const chunk of stdoutChunks) child.stdout.emit('data', Buffer.from(chunk));
      child.emit('close', exitCode);
    });
    return child;
  };
}

function makeIo(overrides = {}) {
  const logs = [];
  return {
    log: (...args) => logs.push(args.join(' ')),
    confirm: overrides.confirm || (async () => true),
    step: (label) => {
      logs.push(`STEP: ${label}`);
      return {
        succeed: (m) => logs.push(`OK: ${m}`),
        fail: (m) => logs.push(`FAIL: ${m}`),
        warn: (m) => logs.push(`WARN: ${m}`),
        info: (m) => logs.push(m),
      };
    },
    longStep: (label) => {
      logs.push(`STEP: ${label}`);
      return {
        succeed: (m) => logs.push(`OK: ${m}`),
        fail: (m) => logs.push(`FAIL: ${m}`),
        warn: (m) => logs.push(`WARN: ${m}`),
        info: (m) => logs.push(m),
        stop: () => {},
      };
    },
    _logs: logs,
  };
}

async function makeDeployDir() {
  const dir = await mkdtemp(join(tmpdir(), 'cc-azure-cloud-test-'));
  await mkdir(join(dir, 'terraform', 'azure', 'single-node'), { recursive: true });
  return dir;
}

function vaultPlan(name, before = null, actions = ['create']) {
  return { stdout: JSON.stringify({ resource_changes: [{
    address: 'module.secrets.azurerm_key_vault.main',
    change: { actions, before, after: { name, resource_group_name: 'cc-main-rg' } },
  }] }) };
}

describe('Azure global name conflicts', () => {
  const storageAddress = 'module.storage.azurerm_storage_account.main';
  const postgresAddress = 'module.database.azurerm_postgresql_flexible_server.main';
  const versions = {
    'Microsoft.KeyVault/vaults': '2024-11-01',
    'Microsoft.Storage/storageAccounts': '2023-05-01',
    'Microsoft.DBforPostgreSQL/flexibleServers': '2024-08-01',
  };
  async function scenario(t, {
    available, tracked, failure, savedName, full = false, saved = {}, existing = {}, created = [],
  }) {
    const deployDir = await makeDeployDir();
    t.after(() => rm(deployDir, { recursive: true, force: true }));
    const state = {
      deploymentName: 'cc-main', region: 'centralus',
      infra: { azureSubscriptionId: 'sub-123', lbEnabled: !full, keyVaultName: savedName || null, ...saved },
    };
    const checks = [];
    const plans = [];
    let applies = 0;
    const io = makeIo({ confirm: async () => !full || Boolean(failure) });
    let storage, pg;
    const execImpl = async (cmd, args, opts) => {
      if (cmd === 'az' && args[0] === 'rest') {
        assert.strictEqual(args[args.indexOf('--subscription') + 1], 'sub-123');
        const body = JSON.parse(args[args.indexOf('--body') + 1]);
        const [provider] = body.type.split('/');
        assert.ok(versions[body.type]);
        assert.ok(args.includes(`/subscriptions/sub-123/providers/${provider}/checkNameAvailability?api-version=${versions[body.type]}`));
        checks.push(body.name);
        return { stdout: JSON.stringify(available(body.name, body.type)) };
      }
      if (cmd === 'az' || args[0] === 'init') return { stdout: '{}' };
      if (args[0] === 'plan') {
        const vars = JSON.parse(await readFile(join(opts.cwd, 'cc.auto.tfvars.json'), 'utf8'));
        storage = vars.storage_account_name || 'ccmainaa5f';
        pg = vars.db_server_name || 'cc-main-pg';
        plans.push({ name: vars.key_vault_name || 'cc-main-kv', targeted: args.includes('module.secrets') });
        return { stdout: 'Plan: 4 to add, 0 to change, 0 to destroy.' };
      }
      if (args[0] === 'show') {
        const name = plans.at(-1).name;
        const change = (address, next, previous) => ({
          address,
          change: {
            actions: !previous ? ['create'] : previous === next ? ['no-op'] : ['delete', 'create'],
            before: previous ? { name: previous, resource_group_name: 'cc-main-rg' } : null,
            after: { name: next, resource_group_name: 'cc-main-rg' },
          },
        });
        const changes = [change('module.secrets.azurerm_key_vault.main', name, tracked)];
        if (full) changes.push(change(storageAddress, storage, existing.storage), change(postgresAddress, pg, existing.pg));
        return { stdout: JSON.stringify({ resource_changes: changes }) };
      }
      if (args[0] === 'state') return { stdout: ['azurerm_resource_group.main', ...created].join('\n') };
      if (args[0] === 'output') return { stdout: JSON.stringify({
        resource_group_name: { value: 'cc-main-rg' }, key_vault_name: { value: plans.at(-1).name },
        storage_account_name: { value: storage }, db_server_name: { value: pg },
      }) };
      throw new Error(`Unexpected command: ${cmd} ${args.join(' ')}`);
    };
    const provision = full ? provisionAzureInfra : provisionAzureKeyVaultOnly;
    const result = await provision({
      state, io, deployDir, execImpl,
      spawnImpl: () => {
        applies++;
        return fakeSpawnFactory(failure ? { exitCode: 1, stdoutChunks: [failure] } : {})();
      },
    });
    return { ...result, checks, plans, applies, storage, pg, logs: io._logs.join('\n') };
  }

  const occupied = { nameAvailable: false, reason: 'AlreadyExists' };
  const available = name => name === 'cc-main-kv' ? occupied : { nameAvailable: true };

  it('replans once with a verified, stable name and pins it for the subsequent full plan', async t => {
    const bootstrap = await scenario(t, { available });
    const name = bootstrap.state.infra.keyVaultName;
    assert.match(name, /^cc-main-[0-9a-f]{8}-kv$/);
    assert.deepStrictEqual(bootstrap.checks, ['cc-main-kv', name]);
    assert.deepStrictEqual(bootstrap.plans, bootstrap.checks.map(name => ({ name, targeted: true })));
    assert.strictEqual(bootstrap.applies, 1);
    const full = await scenario(t, { full: true, savedName: name, tracked: name, available });
    assert.deepStrictEqual(full.plans, [{ name, targeted: false }]);
    assert.deepStrictEqual(full.checks, ['ccmainaa5f', 'cc-main-pg']);
    const http = await scenario(t, { full: true, available });
    assert.deepStrictEqual(http.plans, bootstrap.checks.map(name => ({ name, targeted: false })));
  });

  it('combines both data resource conflicts into one replan and recovers names on resume', async t => {
    const result = await scenario(t, {
      full: true, tracked: 'cc-main-kv',
      available: name => ['ccmainaa5f', 'cc-main-pg'].includes(name) ? occupied : { nameAvailable: true },
    });
    assert.strictEqual(result.plans.length, 2);
    assert.match(result.storage, /^ccmain[a-f0-9]{8}$/);
    assert.match(result.pg, /^cc-main-[a-f0-9]{8}-pg$/);
    assert.deepStrictEqual(result.checks, ['ccmainaa5f', 'cc-main-pg', result.storage, result.pg]);
    assert.match(result.logs, /Plan ready/);
    const existing = { storage: result.storage, pg: result.pg };
    for (const saved of [{}, { storageAccount: result.storage, azureDbServerName: result.pg }]) {
      const resumed = await scenario(t, { full: true, tracked: 'cc-main-kv', existing, saved });
      assert.deepStrictEqual(resumed.checks, []);
      assert.strictEqual(resumed.storage, result.storage);
      assert.strictEqual(resumed.pg, result.pg);
      assert.match(resumed.logs, /Plan ready/);
    }
  });

  it('blocks a second conflict, invalid name or saved resource mismatch before applying', async t => {
    for (const options of [
      { available: () => occupied },
      { available: () => ({ nameAvailable: false, reason: 'Invalid' }) },
      { saved: { storageAccount: 'savedaccount' }, existing: { storage: 'anotheraccount' }, available },
      { saved: { azureDbServerName: 'saved-pg' }, existing: { pg: 'another-pg' }, available },
    ]) {
      const result = await scenario(t, { full: true, tracked: 'cc-main-kv', ...options });
      assert.strictEqual(result.applies, 0);
      assert.match(result.logs, /globally reserved|Invalid|differs from Terraform state/);
      assert.doesNotMatch(result.logs, /Plan ready/);
    }
  });

  it('records only the resource that was created if a name is taken during apply', async t => {
    const storage = await scenario(t, {
      full: true, tracked: 'cc-main-kv', available, created: [storageAddress], failure: 'Error: ServerNameAlreadyExists\n',
    });
    assert.strictEqual(storage.state.infra.storageAccount, 'ccmainaa5f');
    assert.ok(!storage.state.infra.azureDbServerName);
    assert.match(storage.logs, /conflict for PostgreSQL Flexible Server.*resume/);
    const pg = await scenario(t, {
      full: true, tracked: 'cc-main-kv', available, created: [postgresAddress], failure: 'Error: StorageAccountAlreadyTaken\n',
    });
    assert.strictEqual(pg.state.infra.azureDbServerName, 'cc-main-pg');
    assert.ok(!pg.state.infra.storageAccount);
    assert.match(pg.logs, /conflict for Storage Account.*resume/);
  });

  it('recovers a tracked vault if the wizard was interrupted before saving the override', async t => {
    const result = await scenario(t, { tracked: 'cc-main-12345678-kv' });
    assert.strictEqual(result.aborted, false);
    assert.strictEqual(result.state.infra.keyVaultName, 'cc-main-12345678-kv');
    assert.deepStrictEqual(result.checks, []);
  });

  it('blocks a mismatch between the saved name and the Terraform-managed vault', async t => {
    const result = await scenario(t, { savedName: 'cc-main-kv', tracked: 'cc-main-12345678-kv' });
    assert.strictEqual(result.applies, 0);
    assert.deepStrictEqual(result.checks, []);
    assert.match(result.logs, /differs from Terraform state/);
  });

  it('stops before apply on a second conflict, a saved name conflict or an unknown API response', async t => {
    for (const options of [
      { available: () => occupied },
      { savedName: 'cc-main-kv', available: () => occupied },
      { available: () => ({}) },
    ]) {
      const result = await scenario(t, options);
      assert.strictEqual(result.aborted, true);
      assert.strictEqual(result.applies, 0);
      assert.match(result.logs, /reserved|unexpected response/);
    }
  });

  it('handles a conflict after planning and ignores phantom Terraform outputs', async t => {
    const result = await scenario(t, {
      available: () => ({ nameAvailable: true }),
      failure: 'Error: creating Key Vault: Code="VaultAlreadyExists"\n',
    });
    assert.strictEqual(result.aborted, true);
    assert.strictEqual(result.state.infra.keyVaultName, null);
    assert.strictEqual(result.state.infra.azureResourceGroup, 'cc-main-rg');
    assert.match(result.logs, /resume with .\/deploy\/cc up/);
  });
});

describe('azure-cloud.mjs — provisionAzureKeyVaultOnly', () => {
  it('runs init/plan/apply scoped to module.secrets and returns the resulting keyVaultName/azureResourceGroup', async () => {
    const deployDir = await makeDeployDir();
    try {
      const seenPlanArgs = [];
      const execImpl = async (cmd, args) => {
        if (cmd === 'terraform' && args[0] === 'show') return vaultPlan('cc-main-kv-a1b2');
        if (cmd === 'az' && args[0] === 'rest') return { stdout: '{"nameAvailable":true}' };
        if (cmd === 'terraform' && args[0] === 'init') return { stdout: '' };
        if (cmd === 'terraform' && args[0] === 'plan') {
          seenPlanArgs.push(args);
          return { stdout: 'Plan: 2 to add, 0 to change, 0 to destroy.\n' };
        }
        if (cmd === 'terraform' && args[0] === 'output') {
          return {
            stdout: JSON.stringify({
              key_vault_name: { value: 'cc-main-kv-a1b2' },
              resource_group_name: { value: 'cc-main-rg' },
            }),
          };
        }
        if (cmd === 'az') return { stdout: JSON.stringify({ id: 'x', user: { name: 'me@example.com' } }) };
        throw new Error(`unexpected: ${cmd} ${args.join(' ')}`);
      };
      const io = makeIo();
      const state = {
        deploymentName: 'cc-main', region: 'eastus2', infra: { azureSubscriptionId: 'sub-123', lbEnabled: true },
      };
      const result = await provisionAzureKeyVaultOnly({
        state, io, deployDir, execImpl, spawnImpl: fakeSpawnFactory(),
      });

      assert.strictEqual(result.aborted, false);
      assert.strictEqual(result.state.infra.keyVaultName, 'cc-main-kv-a1b2');
      assert.strictEqual(result.state.infra.azureResourceGroup, 'cc-main-rg');
      assert.ok(seenPlanArgs[0].includes('-target'), 'plan should be scoped with -target');
      assert.ok(seenPlanArgs[0].includes('module.secrets'), 'plan should target module.secrets specifically, not the full stack');
    } finally {
      await rm(deployDir, { recursive: true, force: true });
    }
  });

  it('aborts and returns aborted=true when the operator declines the confirm prompt', async () => {
    const deployDir = await makeDeployDir();
    try {
      const execImpl = async (cmd, args) => {
        if (cmd === 'terraform' && args[0] === 'show') return vaultPlan('cc-main-kv');
        if (cmd === 'az' && args[0] === 'rest') return { stdout: '{"nameAvailable":true}' };
        if (cmd === 'terraform' && args[0] === 'init') return { stdout: '' };
        if (cmd === 'terraform' && args[0] === 'plan') return { stdout: 'Plan: 2 to add, 0 to change, 0 to destroy.\n' };
        if (cmd === 'az') return { stdout: JSON.stringify({ id: 'x', user: { name: 'me@example.com' } }) };
        throw new Error(`unexpected apply call after decline: ${cmd} ${args.join(' ')}`);
      };
      const io = makeIo({ confirm: async () => false });
      const state = { deploymentName: 'cc-main', region: 'eastus2', infra: { azureSubscriptionId: 'sub-123', lbEnabled: true } };
      const result = await provisionAzureKeyVaultOnly({
        state, io, deployDir, execImpl, spawnImpl: fakeSpawnFactory(),
      });
      assert.strictEqual(result.aborted, true);
    } finally {
      await rm(deployDir, { recursive: true, force: true });
    }
  });

  it('aborts cleanly when terraform init fails', async () => {
    const deployDir = await makeDeployDir();
    try {
      const execImpl = async (cmd, args) => {
        if (cmd === 'terraform' && args[0] === 'init') throw new Error('no azurerm provider credentials');
        if (cmd === 'az') return { stdout: JSON.stringify({ id: 'x', user: { name: 'me@example.com' } }) };
        throw new Error(`unexpected: ${cmd} ${args.join(' ')}`);
      };
      const io = makeIo();
      const state = { deploymentName: 'cc-main', region: 'eastus2', infra: { azureSubscriptionId: 'sub-123', lbEnabled: true } };
      const result = await provisionAzureKeyVaultOnly({ state, io, deployDir, execImpl, spawnImpl: fakeSpawnFactory() });
      assert.strictEqual(result.aborted, true);
    } finally {
      await rm(deployDir, { recursive: true, force: true });
    }
  });

  it('aborts cleanly when the targeted apply itself fails', async () => {
    const deployDir = await makeDeployDir();
    try {
      const execImpl = async (cmd, args) => {
        if (cmd === 'terraform' && args[0] === 'show') return vaultPlan('cc-main-kv');
        if (cmd === 'az' && args[0] === 'rest') return { stdout: '{"nameAvailable":true}' };
        if (cmd === 'terraform' && args[0] === 'init') return { stdout: '' };
        if (cmd === 'terraform' && args[0] === 'plan') return { stdout: 'Plan: 2 to add, 0 to change, 0 to destroy.\n' };
        if (cmd === 'az') return { stdout: JSON.stringify({ id: 'x', user: { name: 'me@example.com' } }) };
        throw new Error(`unexpected: ${cmd} ${args.join(' ')}`);
      };
      const io = makeIo();
      const state = { deploymentName: 'cc-main', region: 'eastus2', infra: { azureSubscriptionId: 'sub-123', lbEnabled: true } };
      const result = await provisionAzureKeyVaultOnly({
        state, io, deployDir, execImpl, spawnImpl: fakeSpawnFactory({ exitCode: 1, stdoutChunks: ['Error: 403 Forbidden\n'] }),
      });
      assert.strictEqual(result.aborted, true);
      assert.ok(io._logs.some(line => line.includes('403 Forbidden')));
    } finally {
      await rm(deployDir, { recursive: true, force: true });
    }
  });
});
