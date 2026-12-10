import { randomBytes } from 'node:crypto';
import { terraformOutputs, terraformPlanWithNames, terraformStateList } from './terraform.mjs';

const resources = {
  aws: [
    { label: 'S3 bucket', address: 'module.storage.aws_s3_bucket.main', field: 'bucket',
      variable: 'storage_bucket_name', output: 'storage_bucket', stateKey: 'storageBucket', generated: true,
      conflict: /BucketAlready(?:Exists|OwnedByYou)/i },
    { label: 'RDS instance', address: 'module.database.aws_db_instance.main', field: 'identifier',
      variable: 'db_instance_name', output: 'db_instance_name', stateKey: 'dbInstanceName',
      conflict: /DBInstanceAlreadyExists/i },
  ],
  gcp: [
    { label: 'Cloud Storage bucket', address: 'module.storage.google_storage_bucket.main', field: 'name',
      variable: 'storage_bucket_name', output: 'storage_bucket', stateKey: 'storageBucket', generated: true,
      conflict: /already own this bucket|requested bucket name is not available/i },
    { label: 'Cloud SQL instance', address: 'module.database.google_sql_database_instance.main', field: 'name',
      variable: 'db_instance_name', output: 'db_instance_name', stateKey: 'dbInstanceName',
      conflict: /instanceAlreadyExists|already have a Cloud SQL instance/i },
  ],
};

// Neither service reserves the name during a metadata probe. A private S3
// bucket can return 403 with its region. Other permission failures are ambiguous.
async function bucketAvailable(target, region, name, fetchImpl) {
  const suffix = region.startsWith('cn-') ? 'amazonaws.com.cn' : 'amazonaws.com';
  if (!/^[a-z0-9-]+$/.test(region)) throw new Error('Invalid deployment region.');
  const endpoint = target === 'aws' ? `https://s3.${region}.${suffix}` : 'https://storage.googleapis.com';
  let response;
  try {
    response = await fetchImpl(`${endpoint}/${encodeURIComponent(name)}`, {
      method: 'HEAD', redirect: 'manual', signal: AbortSignal.timeout(15000),
    });
  } catch (err) {
    throw new Error(`Could not verify bucket "${name}" at ${endpoint}. ${err.message}`);
  }
  if (response.status === 200 || (target === 'aws' && response.status < 500 && response.headers?.get('x-amz-bucket-region'))) return false;
  if (response.status === 404) return true;
  // An anonymous HEAD on a private bucket can be forbidden. Only use a
  // different, independently verified name in that case.
  if (response.status === 403) return null;
  throw new Error(`Could not verify bucket "${name}" (HTTP ${response.status}). Check access to ${endpoint} and retry.`);
}

async function databaseAvailable(target, state, name, execImpl) {
  let deployment;
  if (target === 'aws') {
    let result;
    try {
      result = await execImpl('aws', [
        'rds', 'describe-db-instances', '--region', state.region, '--db-instance-identifier', name,
        '--query', 'DBInstances[0].{name:DBInstanceIdentifier,tags:TagList}', '--output', 'json',
      ]);
    } catch (err) {
      if (/\bDBInstanceNotFound(?:Fault)?\b/.test(err.stderr || err.message)) return true;
      throw err;
    }
    const db = JSON.parse(result.stdout);
    if (db?.name !== name) throw new Error(`Unexpected RDS response for "${name}".`);
    deployment = db.tags?.find(tag => tag.Key === 'Deployment')?.Value;
  } else {
    const { stdout } = await execImpl('gcloud', [
      'sql', 'instances', 'list', '--project', state.infra.gcpProjectId,
      '--filter', `name=${name}`, '--format=json(name,settings.userLabels)', '--quiet',
    ]);
    const instances = JSON.parse(stdout);
    if (!Array.isArray(instances)) throw new Error(`Unexpected Cloud SQL response for "${name}".`);
    const db = instances.find(instance => instance.name === name);
    if (!db) return true;
    deployment = db.settings?.userLabels?.deployment;
  }
  if (deployment === state.deploymentName) {
    throw new Error(`Database "${name}" belongs to this deployment but is missing from Terraform state. Restore the matching state before retrying.`);
  }
  return false;
}

export async function planCloudNames({ target, state, cwd, execImpl, fetchImpl = fetch, step }) {
  const slug = state.deploymentName;
  const selectName = async (resource, change) => {
    const { field, label, stateKey } = resource;
    const saved = state.infra?.[stateKey];
    const tracked = change.before?.[field];
    if (change.before) {
      const { tags, labels, settings, project } = change.before;
      const owner = tags?.Deployment || labels?.deployment || settings?.[0]?.user_labels?.deployment;
      if (!tracked || (saved && saved !== tracked) || (owner && owner !== slug) ||
          (target === 'gcp' && project && project !== state.infra.gcpProjectId)) {
        throw new Error(`${label} differs from Terraform state. Verify the deployment before retrying.`);
      }
      return tracked;
    }
    if (saved) throw new Error(`Saved ${label} "${saved}" is missing from Terraform state. Restore the matching state before retrying.`);
    if (!change.actions.includes('create')) throw new Error(`Unexpected Terraform action for ${label}.`);
    const freshName = () => {
      const suffix = randomBytes(8).toString('hex');
      return resource.generated ? `${slug}-${suffix}` : `${slug}-${suffix}-pg`;
    };
    const available = name => resource.generated
      ? bucketAvailable(target, state.region, name, fetchImpl)
      : databaseAvailable(target, state, name, execImpl);
    const name = change.after[field] || freshName();
    const first = await available(name);
    if (first) return name;
    const alternative = freshName();
    const second = await available(alternative);
    if (!second && (first === null || second === null)) {
      throw new Error(`Could not verify a free ${label} name (HTTP 403). Check bucket access and retry.`);
    }
    if (!second) {
      throw new Error(`Both ${label} names "${name}" and "${alternative}" are taken. Resume with ./deploy/cc up to retry.`);
    }
    return alternative;
  };
  return terraformPlanWithNames({ cwd, execImpl, step, resources: resources[target], selectName });
}

export async function failedCloudApply({ target, state, cwd, execImpl, step, err }) {
  const addresses = await terraformStateList({ cwd, execImpl });
  const infra = { ...state.infra, terraformDir: cwd };
  const outputs = await terraformOutputs({ cwd, execImpl }).catch(() => ({}));
  for (const resource of resources[target]) {
    if (addresses.includes(resource.address) && outputs[resource.output]) {
      infra[resource.stateKey] = outputs[resource.output];
    }
  }
  const message = err.message;
  const conflicts = resources[target].filter(resource => resource.conflict.test(message) ||
    (target === 'gcp' && /Error 409|alreadyExists/i.test(message) && message.includes(resource.address)));
  if (conflicts.length) {
    step.fail(`Name conflict for ${conflicts.map(r => r.label).join(', ')}. Keep Terraform state and resume with ./deploy/cc up to recheck the names.`);
  } else if (/EntityAlreadyExists|ResourceExistsException|DuplicateLoadBalancerName|DuplicateTargetGroupName|DBSubnetGroupAlreadyExists|DBParameterGroupAlreadyExists|already exists/i.test(message)) {
    step.fail(`${message}\nCheck the existing deployment and restore its Terraform state, or choose a unique deployment name for a new stack.`);
  } else {
    step.fail(message);
  }
  return { state: { ...state, infra }, aborted: true };
}
