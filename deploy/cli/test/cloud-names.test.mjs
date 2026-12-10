import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { provisionAwsInfra, writeAwsTfvars } from '../lib/aws-cloud.mjs';
import { provisionGcpInfra, writeGcpTfvars } from '../lib/gcp-cloud.mjs';
import { failedCloudApply } from '../lib/cloud-names.mjs';
import { tfvarsPath } from '../lib/terraform.mjs';
import { cloudPlan, trackedCloudPlan } from './cloud-name-fixtures.mjs';

for (const target of ['aws', 'gcp']) describe(`${target} resource name checks`, () => {
  const aws = target === 'aws';
  const state = {
    deploymentName: 'cc-test', region: aws ? 'us-east-2' : 'europe-west3',
    infra: aws ? { awsTopology: 'ha' } : { gcpProjectId: 'test-project', gcpZone: 'europe-west3-a' },
  };
  const tracked = { beforeBucket: 'cc-test-original', beforeDb: 'cc-test-original-pg' };
  async function preview(t, { plan, saved, bucket, database } = {}) {
    const deployDir = await mkdtemp(join(tmpdir(), 'cc-name-check-'));
    t.after(() => rm(deployDir, { recursive: true, force: true }));
    const options = { deployDir, state: { ...state, infra: { ...state.infra, ...saved } } };
    const { root, vars } = await (aws ? writeAwsTfvars : writeGcpTfvars)({
      ...options, topology: 'ha', acmCertificateArn: 'arn:cert', streamingWsDomainName: 'ws.example.com',
    });
    const readVars = async () => JSON.parse(await readFile(tfvarsPath(root), 'utf8'));
    const result = { plans: 0, prompts: 0, errors: [], buckets: [], databases: [], vars };
    const io = {
      step: () => ({ succeed() {}, fail: message => result.errors.push(message) }),
      confirm: async () => { result.prompts++; return false; }, log() {},
    };
    const fetchImpl = async (url, opts) => {
      assert.equal(opts.method, 'HEAD');
      assert.equal(opts.redirect, 'manual');
      const { hostname, pathname } = new URL(url);
      assert.equal(hostname, aws ? 's3.us-east-2.amazonaws.com' : 'storage.googleapis.com');
      result.buckets.push(pathname.slice(1));
      return bucket ? bucket(result.buckets.length) : new Response(null, { status: 404 });
    };
    const execImpl = async (cmd, args) => {
      if (cmd === 'terraform') {
        if (args[0] === 'init') return { stdout: '' };
        if (args[0] === 'plan') {
          result.plans++;
          return { stdout: 'Plan: 2 to add, 0 to change, 0 to destroy.' };
        }
        assert.deepEqual(args, ['show', '-json', 'cc.tfplan']);
        const current = await readVars();
        const names = { bucket: current.storage_bucket_name, db: current.db_instance_name || 'cc-test-pg' };
        return plan ? plan(names, result.plans) : cloudPlan(target, names);
      }
      assert.equal(cmd, aws ? 'aws' : 'gcloud');
      assert.equal(args[args.indexOf(aws ? '--region' : '--project') + 1], aws ? state.region : state.infra.gcpProjectId);
      const value = args[args.indexOf(aws ? '--db-instance-identifier' : '--filter') + 1];
      const name = aws ? value : value.replace(/^name=/, '');
      result.databases.push(name);
      const owner = database?.(name);
      if (aws && !owner) throw new Error('An error occurred (DBInstanceNotFound)');
      const db = aws ? { name, tags: [{ Key: 'Deployment', Value: owner }] }
        : { name, settings: { userLabels: { deployment: owner } } };
      return { stdout: JSON.stringify(aws ? db : owner ? [db] : []) };
    };
    const { aborted } = await (aws ? provisionAwsInfra : provisionGcpInfra)({
      ...options, execImpl, fetchImpl, io, spawnImpl: () => assert.fail('unexpected apply'),
    });
    assert.equal(aborted, true);
    return { ...result, finalVars: await readVars() };
  }

  it('pins an unknown bucket and resolves both collisions with a single replan before confirmation', async t => {
    const result = await preview(t, {
      bucket: n => n > 1 ? new Response(null, { status: 404 })
        : new Response(null, aws ? { status: 403, headers: { 'x-amz-bucket-region': 'eu-west-1' } } : { status: 200 }),
      database: name => name === 'cc-test-pg' && 'other-stack',
    });
    assert.deepEqual(result.errors, []);
    assert.equal(result.plans, 2);
    assert.equal(result.prompts, 1);
    assert.equal(result.buckets.length, 2);
    assert.notEqual(result.buckets[0], result.buckets[1]);
    assert.match(result.buckets[1], /^cc-test-[0-9a-f]{16}$/);
    assert.equal(result.databases[0], 'cc-test-pg');
    assert.match(result.databases[1], /^cc-test-[0-9a-f]{16}-pg$/);
    assert.deepEqual(result.finalVars, { ...result.vars, storage_bucket_name: result.buckets[1], db_instance_name: result.databases[1] });
  });

  it('restores the original names from a partial apply without probing or replacing them', async t => {
    const result = await preview(t, { plan: names => cloudPlan(target, { ...tracked, ...names }) });
    assert.deepEqual(result.errors, []);
    assert.equal(result.prompts, 1);
    assert.equal(result.plans, 2);
    assert.deepEqual(result.buckets, []);
    assert.deepEqual(result.databases, []);
    assert.equal(result.finalVars.storage_bucket_name, tracked.beforeBucket);
    assert.equal(result.finalVars.db_instance_name, tracked.beforeDb);
  });

  it('reuses names saved after apply without a second plan', async t => {
    const result = await preview(t, {
      saved: { storageBucket: tracked.beforeBucket, dbInstanceName: tracked.beforeDb },
      plan: ({ bucket, db }) => trackedCloudPlan(target, bucket, db),
    });
    assert.equal(result.vars.db_instance_name, tracked.beforeDb);
    assert.equal(result.vars.storage_bucket_name, tracked.beforeBucket);
    assert.equal(result.plans, 1);
    assert.equal(result.prompts, 1);
  });

  it('blocks confirmation if the second plan still replaces a database', async t => {
    const result = await preview(t, { plan: (names, n) => {
      const json = cloudPlan(target, { ...tracked, ...names });
      const plan = JSON.parse(json.stdout);
      if (n === 2) plan.resource_changes[1].change.actions = ['delete', 'create'];
      return { stdout: JSON.stringify(plan) };
    } });
    assert.equal(result.prompts, 0);
    assert.match(result.errors[0], /would replace/);
  });

  it('stops when the database belongs to this deployment but is absent from state', async t => {
    const result = await preview(t, { database: () => 'cc-test' });
    assert.equal(result.prompts, 0);
    assert.match(result.errors[0], /belongs to this deployment.*Restore/);
  });

  it('does not silently recreate a saved bucket with missing state', async t => {
    const result = await preview(t, { saved: { storageBucket: tracked.beforeBucket } });
    assert.equal(result.prompts, 0);
    assert.match(result.errors[0], /missing from Terraform state/);
  });

  it('does not treat ambiguous HTTP or database permission errors as availability', async t => {
    const blocked = await preview(t, { bucket: () => new Response(null, { status: 403 }) });
    assert.match(blocked.errors[0], /HTTP 403/);
    assert.equal(blocked.prompts, 0);
    const denied = await preview(t, { database: () => { throw new Error('AccessDenied'); } });
    assert.match(denied.errors[0], /AccessDenied/);
    assert.equal(denied.prompts, 0);
  });

  it('uses a separately checked bucket when the initial name is private', async t => {
    const result = await preview(t, { bucket: n => new Response(null, { status: n === 1 ? 403 : 404 }) });
    assert.equal(result.prompts, 1);
    assert.equal(result.buckets.length, 2);
    assert.equal(result.finalVars.storage_bucket_name, result.buckets[1]);
  });

  it('limits retries when the alternative is taken too', async t => {
    const result = await preview(t, { database: () => 'another-deployment' });
    assert.equal(result.databases.length, 2);
    assert.equal(result.prompts, 0);
    assert.match(result.errors[0], /both .* taken/i);
  });

  it('recovers only tracked outputs if a name is taken during apply', async () => {
    let failure;
    const { state: recovered, aborted } = await failedCloudApply({
      target, state, cwd: '/test', step: { fail: msg => { failure = msg; } },
      err: new Error(aws ? 'DBInstanceAlreadyExists' : 'Error 409 with module.database.google_sql_database_instance.main'),
      execImpl: async (_, args) => args[0] === 'state'
        ? { stdout: aws ? 'module.storage.aws_s3_bucket.main' : 'module.storage.google_storage_bucket.main' }
        : { stdout: JSON.stringify({ storage_bucket: { value: tracked.beforeBucket }, db_instance_name: { value: 'phantom' } }) },
    });
    assert.equal(aborted, true);
    assert.equal(recovered.infra.storageBucket, tracked.beforeBucket);
    assert.equal(recovered.infra.dbInstanceName, undefined);
    assert.match(failure, /resume with .*cc up/);
  });
});
