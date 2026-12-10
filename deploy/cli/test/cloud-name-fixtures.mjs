// Shape of the two resource changes read by the CLI from terraform show -json.
export function cloudPlan(target, { bucket, db, beforeBucket, beforeDb } = {}) {
  const aws = target === 'aws';
  const entry = (address, field, before, after) => ({
    address,
    change: {
      actions: !before ? ['create'] : before === after ? ['no-op'] : ['delete', 'create'],
      before: before ? { [field]: before } : null,
      after: after ? { [field]: after } : {},
      after_unknown: after ? {} : { [field]: true },
    },
  });
  return { stdout: JSON.stringify({ resource_changes: [
    entry(aws ? 'module.storage.aws_s3_bucket.main' : 'module.storage.google_storage_bucket.main',
      aws ? 'bucket' : 'name', beforeBucket, bucket),
    entry(aws ? 'module.database.aws_db_instance.main' : 'module.database.google_sql_database_instance.main',
      aws ? 'identifier' : 'name', beforeDb, db),
  ] }) };
}

export function trackedCloudPlan(target, bucket = 'cc-main-abcd', db = 'cc-main-pg') {
  return cloudPlan(target, { bucket, db, beforeBucket: bucket, beforeDb: db });
}
