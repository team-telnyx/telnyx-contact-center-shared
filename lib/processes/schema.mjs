export async function ensureProcessSchema(db) {
  await db.query(`
    CREATE TABLE IF NOT EXISTS cc_process_versions (
      flow_id text NOT NULL, version integer NOT NULL, name text NOT NULL, graph jsonb NOT NULL,
      created_by text NOT NULL, published_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (flow_id,version)
    );
    ALTER TABLE cc_process_versions ADD COLUMN IF NOT EXISTS retired_at timestamptz, ADD COLUMN IF NOT EXISTS retired_by text;
    CREATE TABLE IF NOT EXISTS cc_process_instances (
      id uuid PRIMARY KEY, flow_id text NOT NULL, version integer NOT NULL, state text NOT NULL,
      business_status text NOT NULL DEFAULT '', node_id text NOT NULL, actor text NOT NULL,
      launch_key text NOT NULL, request_hash text NOT NULL, data jsonb NOT NULL,
      origin_id uuid, inline_agent text, created_at timestamptz NOT NULL DEFAULT now(), ended_at timestamptz,
      UNIQUE (flow_id,actor,launch_key), FOREIGN KEY(flow_id,version) REFERENCES cc_process_versions
    );
    CREATE INDEX IF NOT EXISTS cc_process_state ON cc_process_instances(state,created_at);
    CREATE TABLE IF NOT EXISTS cc_process_steps (
      id uuid PRIMARY KEY, instance_id uuid NOT NULL REFERENCES cc_process_instances, node_id text NOT NULL,
      state text NOT NULL, started_at timestamptz NOT NULL DEFAULT now(), ended_at timestamptz,
      lease uuid, lease_until timestamptz, deadline timestamptz, work_id uuid UNIQUE,
      assignee text, queue_id text, draft jsonb NOT NULL DEFAULT '{}', revision integer NOT NULL DEFAULT 0,
      result jsonb, command_id text, completed_by text, error text
    );
    ALTER TABLE cc_process_steps ADD COLUMN IF NOT EXISTS dispatched_lease uuid, ADD COLUMN IF NOT EXISTS poll_after timestamptz;
    CREATE UNIQUE INDEX IF NOT EXISTS cc_process_current_step ON cc_process_steps(instance_id) WHERE ended_at IS NULL;
    CREATE INDEX IF NOT EXISTS cc_process_due_work ON cc_process_steps(state,lease_until,deadline) WHERE ended_at IS NULL;
    CREATE TABLE IF NOT EXISTS cc_process_events (
      id bigserial PRIMARY KEY, instance_id uuid NOT NULL REFERENCES cc_process_instances, step_id uuid,
      kind text NOT NULL, actor text NOT NULL, detail jsonb NOT NULL DEFAULT '{}', occurred_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS cc_process_history ON cc_process_events(instance_id,id);
    CREATE TABLE IF NOT EXISTS cc_process_signals (
      principal text NOT NULL, event_id text NOT NULL, digest text NOT NULL, outcome jsonb NOT NULL,
      PRIMARY KEY(principal,event_id)
    );
    CREATE TABLE IF NOT EXISTS cc_process_clocks (
      id uuid PRIMARY KEY, instance_id uuid NOT NULL REFERENCES cc_process_instances, step_id uuid,
      policy jsonb NOT NULL, started_at timestamptz NOT NULL, warning_at timestamptz NOT NULL, due_at timestamptz NOT NULL,
      ended_at timestamptz, warned boolean NOT NULL DEFAULT false, breached boolean NOT NULL DEFAULT false,
      UNIQUE(instance_id,step_id)
    );
    ALTER TABLE cc_process_clocks ADD COLUMN IF NOT EXISTS paused_at timestamptz, ADD COLUMN IF NOT EXISTS remaining_target_ms bigint,
      ADD COLUMN IF NOT EXISTS remaining_warning_ms bigint, ADD COLUMN IF NOT EXISTS breach_dispatched boolean NOT NULL DEFAULT false;
    CREATE UNIQUE INDEX IF NOT EXISTS cc_process_overall_clock ON cc_process_clocks(instance_id) WHERE step_id IS NULL;
    CREATE TABLE IF NOT EXISTS cc_process_notices(id bigserial PRIMARY KEY, instance_id uuid REFERENCES cc_process_instances,step_id uuid REFERENCES cc_process_steps,recipient text NOT NULL,message text NOT NULL,created_at timestamptz NOT NULL DEFAULT now());
    CREATE INDEX IF NOT EXISTS cc_process_notice_recipient ON cc_process_notices(recipient,id);
    CREATE INDEX IF NOT EXISTS cc_process_open_clocks ON cc_process_clocks(warning_at,due_at) WHERE ended_at IS NULL;
    CREATE TABLE IF NOT EXISTS cc_process_alerts (
      id bigserial PRIMARY KEY, clock_id uuid NOT NULL REFERENCES cc_process_clocks, kind text NOT NULL, recipient text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(clock_id,kind,recipient)
    );
  `);
}
