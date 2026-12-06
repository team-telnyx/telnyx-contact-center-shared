export async function ensureAiReportingSchema(db) {
  await db.query(`CREATE TABLE IF NOT EXISTS cc_ai_reporting_runs (
    id UUID PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    request_id UUID NOT NULL, request_hash TEXT NOT NULL, scope_hash TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('running','completed','failed')), spec JSONB NOT NULL,
    result JSONB, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), completed_at TIMESTAMPTZ,
    UNIQUE(owner_id,request_id)
  );
  CREATE INDEX IF NOT EXISTS cc_ai_reporting_runs_owner ON cc_ai_reporting_runs(owner_id,created_at DESC);
  CREATE TABLE IF NOT EXISTS cc_ai_reporting_reports (
    id UUID PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title TEXT NOT NULL, version INT NOT NULL DEFAULT 1, scope_hash TEXT NOT NULL, spec JSONB NOT NULL, messages JSONB NOT NULL DEFAULT '[]',
    run_id UUID REFERENCES cc_ai_reporting_runs(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );
  CREATE INDEX IF NOT EXISTS cc_ai_reporting_reports_owner ON cc_ai_reporting_reports(owner_id,updated_at DESC);
  CREATE TABLE IF NOT EXISTS cc_ai_reporting_report_revisions (
    report_id UUID NOT NULL REFERENCES cc_ai_reporting_reports(id) ON DELETE CASCADE,
    version INT NOT NULL CHECK(version>0), title TEXT NOT NULL, spec JSONB NOT NULL, messages JSONB NOT NULL,
    run_id UUID REFERENCES cc_ai_reporting_runs(id) ON DELETE SET NULL, scope_hash TEXT NOT NULL,
    restored_from INT, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY(report_id,version)
  );
  ALTER TABLE cc_ai_reporting_reports ADD COLUMN IF NOT EXISTS source_policy_hash TEXT;
  ALTER TABLE cc_ai_reporting_reports ADD COLUMN IF NOT EXISTS is_template BOOLEAN NOT NULL DEFAULT false;
  ALTER TABLE cc_ai_reporting_reports ADD COLUMN IF NOT EXISTS tags JSONB NOT NULL DEFAULT '[]';
  ALTER TABLE cc_ai_reporting_report_revisions ADD COLUMN IF NOT EXISTS source_policy_hash TEXT;
  INSERT INTO cc_ai_reporting_report_revisions(report_id,version,title,spec,messages,run_id,scope_hash,created_at)
    SELECT id,version,title,spec,messages,run_id,scope_hash,updated_at FROM cc_ai_reporting_reports ON CONFLICT DO NOTHING;
  CREATE TABLE IF NOT EXISTS cc_ai_reporting_shares (
    report_id UUID NOT NULL REFERENCES cc_ai_reporting_reports(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK(kind IN ('user','team')), subject_id TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY(report_id,kind,subject_id)
  );
  CREATE INDEX IF NOT EXISTS cc_ai_reporting_shares_subject ON cc_ai_reporting_shares(kind,subject_id);
  CREATE TABLE IF NOT EXISTS cc_ai_reporting_schedules (
    id UUID PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    report_id UUID NOT NULL REFERENCES cc_ai_reporting_reports(id) ON DELETE CASCADE,
    report_version INT NOT NULL, spec JSONB NOT NULL, scope_hash TEXT NOT NULL, operation_hash TEXT NOT NULL,
    cadence TEXT NOT NULL CHECK(cadence IN ('daily','weekly')), timezone TEXT NOT NULL, local_time TEXT NOT NULL,
    weekday INT NOT NULL CHECK(weekday BETWEEN 1 AND 7), enabled BOOLEAN NOT NULL DEFAULT true,
    formats JSONB NOT NULL DEFAULT '[]', next_at TIMESTAMPTZ NOT NULL,
    version INT NOT NULL DEFAULT 1, last_error TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );
  CREATE INDEX IF NOT EXISTS cc_ai_reporting_schedules_due ON cc_ai_reporting_schedules(next_at) WHERE enabled;
  CREATE TABLE IF NOT EXISTS cc_ai_reporting_jobs (
    id UUID PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    request_id UUID NOT NULL, request_hash TEXT NOT NULL, scope_hash TEXT NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('run','export')), spec JSONB NOT NULL, run_id UUID REFERENCES cc_ai_reporting_runs(id) ON DELETE SET NULL,
    format TEXT, widget TEXT NOT NULL DEFAULT 'all', formats JSONB NOT NULL DEFAULT '[]',
    schedule_id UUID REFERENCES cc_ai_reporting_schedules(id) ON DELETE SET NULL, scheduled_for TIMESTAMPTZ,
    state TEXT NOT NULL DEFAULT 'queued' CHECK(state IN ('queued','running','completed','failed','cancelled')),
    phase TEXT NOT NULL DEFAULT 'queued', attempts INT NOT NULL DEFAULT 0, lease_token UUID, lease_until TIMESTAMPTZ,
    cancel_requested BOOLEAN NOT NULL DEFAULT false, error TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(), completed_at TIMESTAMPTZ,
    UNIQUE(owner_id,request_id), UNIQUE(schedule_id,scheduled_for)
  );
  CREATE INDEX IF NOT EXISTS cc_ai_reporting_jobs_queue ON cc_ai_reporting_jobs(state,created_at);
  CREATE INDEX IF NOT EXISTS cc_ai_reporting_jobs_owner ON cc_ai_reporting_jobs(owner_id,created_at DESC);
  CREATE TABLE IF NOT EXISTS cc_ai_reporting_artifacts (
    job_id UUID NOT NULL REFERENCES cc_ai_reporting_jobs(id) ON DELETE CASCADE,
    format TEXT NOT NULL CHECK(format IN ('csv','xlsx','pdf')), content_type TEXT NOT NULL, bytes BYTEA NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL DEFAULT now()+interval '7 days', PRIMARY KEY(job_id,format)
  );
  CREATE TABLE IF NOT EXISTS cc_ai_reporting_plans (
    id UUID PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    request_id UUID NOT NULL, request_hash TEXT NOT NULL, scope_hash TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('running','completed','failed')), result JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(), UNIQUE(owner_id,request_id)
  );`);
}
