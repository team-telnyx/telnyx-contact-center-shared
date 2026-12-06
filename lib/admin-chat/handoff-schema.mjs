export const reconciliationSchema = `CREATE TABLE IF NOT EXISTS cc_mcp_handoff_schedules (
  assistant_id text NOT NULL,channel text NOT NULL CHECK(channel IN ('phone_call','web_chat')), enabled boolean NOT NULL, days int NOT NULL CHECK(days BETWEEN 1 AND 31),
  revision uuid NOT NULL UNIQUE, actor text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  grant_id uuid REFERENCES cc_mcp_client_grants(id) ON DELETE CASCADE, account_hash text, next_at timestamptz NOT NULL DEFAULT now(),
  next_day date,cycle_end date,last_completed_at timestamptz,last_error text, PRIMARY KEY(assistant_id,channel)
);
CREATE INDEX IF NOT EXISTS cc_mcp_handoff_due ON cc_mcp_handoff_schedules(next_at) WHERE enabled;
CREATE TABLE IF NOT EXISTS cc_mcp_handoff_daily (
  revision uuid NOT NULL REFERENCES cc_mcp_handoff_schedules(revision) ON DELETE CASCADE, day date NOT NULL,
  measured_at timestamptz NOT NULL DEFAULT now(),summary jsonb NOT NULL,PRIMARY KEY(revision,day)
)`;
