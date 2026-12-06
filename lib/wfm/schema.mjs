// WFM owns planning data. Operational users, routing and business calendars remain authoritative.
export async function ensureWfmSchema(db) {
  await db.query(`
    CREATE TABLE IF NOT EXISTS wfm_units (
      id UUID PRIMARY KEY, name TEXT NOT NULL, timezone TEXT NOT NULL,
      config JSONB NOT NULL, version INT NOT NULL DEFAULT 1,
      created_by TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS wfm_simulations (
      unit_id UUID PRIMARY KEY REFERENCES wfm_units(id) ON DELETE CASCADE,
      data JSONB NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS wfm_datasets (
      id UUID PRIMARY KEY, unit_id UUID NOT NULL REFERENCES wfm_units(id), name TEXT NOT NULL,
      kind TEXT NOT NULL CHECK(kind IN ('history','forecast')), source TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('validated','invalid','committed','superseded')),
      checksum TEXT NOT NULL, mapping JSONB NOT NULL DEFAULT '{}', metadata JSONB NOT NULL DEFAULT '{}',
      validation JSONB NOT NULL, created_by TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), committed_at TIMESTAMPTZ,
      UNIQUE(unit_id,kind,checksum)
    );
    CREATE TABLE IF NOT EXISTS wfm_interval_facts (
      dataset_id UUID NOT NULL REFERENCES wfm_datasets(id), group_id TEXT NOT NULL,
      interval_start TIMESTAMPTZ NOT NULL, offered DOUBLE PRECISION, handled DOUBLE PRECISION,
      handle_seconds DOUBLE PRECISION, effort_seconds DOUBLE PRECISION, backlog DOUBLE PRECISION,
      flags JSONB NOT NULL DEFAULT '[]', PRIMARY KEY(dataset_id,group_id,interval_start),
      CHECK(offered>=0), CHECK(handled>=0), CHECK(handle_seconds>=0), CHECK(effort_seconds>=0), CHECK(backlog>=0)
    );
    ALTER TABLE wfm_interval_facts ADD COLUMN IF NOT EXISTS service_metrics JSONB NOT NULL DEFAULT '{}';
    CREATE INDEX IF NOT EXISTS wfm_facts_interval ON wfm_interval_facts(interval_start,group_id);
    CREATE TABLE IF NOT EXISTS wfm_forecasts (
      id UUID PRIMARY KEY, unit_id UUID NOT NULL REFERENCES wfm_units(id), name TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','approved')),
      version INT NOT NULL DEFAULT 1, input JSONB NOT NULL, summary JSONB NOT NULL,
      created_by TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), approved_at TIMESTAMPTZ
    );
    CREATE TABLE IF NOT EXISTS wfm_forecast_intervals (
      forecast_id UUID NOT NULL REFERENCES wfm_forecasts(id), group_id TEXT NOT NULL, interval_start TIMESTAMPTZ NOT NULL,
      data JSONB NOT NULL, PRIMARY KEY(forecast_id,group_id,interval_start)
    );
    CREATE TABLE IF NOT EXISTS wfm_jobs (
      id UUID PRIMARY KEY, unit_id UUID NOT NULL REFERENCES wfm_units(id), kind TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','running','completed','failed','canceled')),
      stage TEXT NOT NULL DEFAULT 'queued', input JSONB NOT NULL, result JSONB, error JSONB,
      request_key TEXT NOT NULL, request_hash TEXT NOT NULL, created_by TEXT NOT NULL,
      attempts INT NOT NULL DEFAULT 0, lease_until TIMESTAMPTZ, lease_token UUID,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE(unit_id,created_by,request_key)
    );
    CREATE INDEX IF NOT EXISTS wfm_jobs_pending ON wfm_jobs(status,created_at);
    CREATE TABLE IF NOT EXISTS wfm_schedules (
      id UUID PRIMARY KEY, unit_id UUID NOT NULL REFERENCES wfm_units(id), name TEXT NOT NULL,
      from_at TIMESTAMPTZ NOT NULL, to_at TIMESTAMPTZ NOT NULL, forecast_id UUID REFERENCES wfm_forecasts(id),
      version INT NOT NULL DEFAULT 1, published_revision INT NOT NULL DEFAULT 0,
      draft JSONB NOT NULL, created_by TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      CHECK(to_at>from_at)
    );
    CREATE TABLE IF NOT EXISTS wfm_schedule_revisions (
      schedule_id UUID NOT NULL REFERENCES wfm_schedules(id), revision INT NOT NULL, document JSONB NOT NULL,
      published_by TEXT NOT NULL, published_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY(schedule_id,revision)
    );
    CREATE TABLE IF NOT EXISTS wfm_agent_calendar (
      id UUID PRIMARY KEY, unit_id UUID NOT NULL REFERENCES wfm_units(id), schedule_id UUID NOT NULL REFERENCES wfm_schedules(id),
      revision INT NOT NULL, agent_id TEXT NOT NULL, starts_at TIMESTAMPTZ NOT NULL, ends_at TIMESTAMPTZ NOT NULL,
      activity TEXT NOT NULL, group_id TEXT, data JSONB NOT NULL, CHECK(ends_at>starts_at)
    );
    CREATE INDEX IF NOT EXISTS wfm_calendar_agent ON wfm_agent_calendar(agent_id,starts_at,ends_at);
    CREATE TABLE IF NOT EXISTS wfm_requests (
      id UUID PRIMARY KEY, unit_id UUID NOT NULL REFERENCES wfm_units(id), agent_id TEXT NOT NULL,
      kind TEXT NOT NULL CHECK(kind IN ('time_off','availability','preference','trade','opportunity','explanation')),
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','denied','canceled')),
      version INT NOT NULL DEFAULT 1, data JSONB NOT NULL, decision JSONB,
      request_key TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE(agent_id,request_key)
    );
    CREATE TABLE IF NOT EXISTS wfm_rounds (
      id UUID PRIMARY KEY, unit_id UUID NOT NULL REFERENCES wfm_units(id), kind TEXT NOT NULL CHECK(kind IN ('work_plan','schedule_set','opportunity','contest')),
      name TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','open','closed','finalized','canceled')),
      version INT NOT NULL DEFAULT 1, data JSONB NOT NULL, result JSONB, created_by TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS wfm_bids (
      round_id UUID NOT NULL REFERENCES wfm_rounds(id), agent_id TEXT NOT NULL, preferences JSONB NOT NULL,
      version INT NOT NULL DEFAULT 1, updated_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY(round_id,agent_id)
    );
    CREATE TABLE IF NOT EXISTS wfm_metric_observations (
      id UUID PRIMARY KEY, unit_id UUID NOT NULL REFERENCES wfm_units(id), agent_id TEXT NOT NULL, metric TEXT NOT NULL,
      day DATE NOT NULL, value DOUBLE PRECISION NOT NULL, sample_size INT NOT NULL CHECK(sample_size>0),
      source TEXT NOT NULL, external_key TEXT NOT NULL, created_by TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE(unit_id,external_key)
    );
    CREATE TABLE IF NOT EXISTS wfm_notifications (
      id BIGSERIAL PRIMARY KEY, unit_id UUID NOT NULL REFERENCES wfm_units(id), agent_id TEXT NOT NULL,
      kind TEXT NOT NULL, data JSONB NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), acknowledged_at TIMESTAMPTZ
    );
    CREATE INDEX IF NOT EXISTS wfm_notifications_agent ON wfm_notifications(agent_id,id);
    CREATE TABLE IF NOT EXISTS wfm_audit (
      id BIGSERIAL PRIMARY KEY, unit_id UUID NOT NULL REFERENCES wfm_units(id), actor_id TEXT NOT NULL,
      action TEXT NOT NULL, resource_id TEXT NOT NULL, data JSONB NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS wfm_sources (
      id UUID PRIMARY KEY, unit_id UUID NOT NULL REFERENCES wfm_units(id), name TEXT NOT NULL,
      enabled BOOLEAN NOT NULL DEFAULT false, version INT NOT NULL DEFAULT 1, config JSONB NOT NULL,
      next_run_at TIMESTAMPTZ NOT NULL DEFAULT now(), last_to TIMESTAMPTZ, last_error JSONB,
      created_by TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS wfm_sources_due ON wfm_sources(next_run_at) WHERE enabled;
    CREATE TABLE IF NOT EXISTS wfm_time_off_balances (
      id UUID PRIMARY KEY, unit_id UUID NOT NULL REFERENCES wfm_units(id), agent_id TEXT NOT NULL,
      remaining_minutes INT NOT NULL CHECK(remaining_minutes>=0), as_of TIMESTAMPTZ NOT NULL,
      source TEXT NOT NULL, external_key TEXT NOT NULL, created_by TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE(unit_id,external_key)
    );
    CREATE TABLE IF NOT EXISTS wfm_segment_routes (
      segment_id UUID PRIMARY KEY, queue_id TEXT, channel TEXT NOT NULL, direction TEXT NOT NULL,
      skills JSONB NOT NULL, language TEXT NOT NULL, captured_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS wfm_engagement_preferences (
      unit_id UUID NOT NULL REFERENCES wfm_units(id), agent_id TEXT NOT NULL,
      opt_in BOOLEAN NOT NULL DEFAULT false, display_name TEXT NOT NULL, version INT NOT NULL DEFAULT 1,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY(unit_id,agent_id)
    );
  `);
}

// Preserve route attributes at segment creation. The live work item can change
// after transfers; using its later skills to classify older visits is incorrect.
export async function ensureWfmRouteCapture(db) {
  await db.query(`
    DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='wfm_segment_routes_segment_fk' AND conrelid='wfm_segment_routes'::regclass) THEN
        ALTER TABLE wfm_segment_routes ADD CONSTRAINT wfm_segment_routes_segment_fk FOREIGN KEY(segment_id) REFERENCES acd_segments(id) ON DELETE CASCADE;
      END IF;
    END $$;
    CREATE OR REPLACE FUNCTION wfm_capture_segment_route() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF NEW.kind IN ('queue_wait','agent') THEN
        INSERT INTO wfm_segment_routes(segment_id,queue_id,channel,direction,skills,language)
        SELECT NEW.id,NEW.queue_id,w.channel,w.direction,COALESCE(w.required_skills,'{}'::jsonb),COALESCE(w.attributes->>'caller_language','')
        FROM acd_work_items w WHERE w.id=NEW.work_item_id ON CONFLICT(segment_id) DO NOTHING;
      END IF;
      RETURN NEW;
    END; $$;
    CREATE OR REPLACE TRIGGER wfm_capture_route AFTER INSERT ON acd_segments
      FOR EACH ROW EXECUTE FUNCTION wfm_capture_segment_route();
  `);
}
