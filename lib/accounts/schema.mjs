export const accountSchema = `
ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified_at timestamptz,
 ADD COLUMN IF NOT EXISTS mobile_verified_at timestamptz,
 ADD COLUMN IF NOT EXISTS account_stage text,
 ADD COLUMN IF NOT EXISTS credentials_changed_at timestamptz,
 ADD COLUMN IF NOT EXISTS locked_until timestamptz,
 ADD COLUMN IF NOT EXISTS password_history jsonb NOT NULL DEFAULT '[]';
CREATE TABLE IF NOT EXISTS cc_registration_requests (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), ticket text UNIQUE NOT NULL,
 kind text NOT NULL, username text NOT NULL, mobile text, first_name text, last_name text,
 actor text REFERENCES users(id) ON DELETE CASCADE,
 revision int NOT NULL, state text NOT NULL DEFAULT 'verify',
 email_checked boolean NOT NULL DEFAULT false, mobile_checked boolean NOT NULL DEFAULT false,
 method text, verification text, deadline timestamptz, credentials jsonb,
 created_at timestamptz DEFAULT now(), expires timestamptz NOT NULL, decided_by text, decided_at timestamptz
);
CREATE INDEX IF NOT EXISTS cc_registration_expiry ON cc_registration_requests(expires);
CREATE UNIQUE INDEX IF NOT EXISTS cc_one_registration ON cc_registration_requests(lower(username)) WHERE state='approval';
CREATE TABLE IF NOT EXISTS cc_activation_grants (
 actor text PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, method text NOT NULL, digest text UNIQUE,
 destination text, expires timestamptz NOT NULL, issued_by text NOT NULL
);
CREATE TABLE IF NOT EXISTS cc_notifications (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), category text NOT NULL, kind text NOT NULL,
 entity_type text NOT NULL, entity_id text NOT NULL, title text NOT NULL, detail text NOT NULL,
 priority text NOT NULL, permission text NOT NULL, recipient text, assigned_to text, due_at timestamptz,
 requires_action boolean NOT NULL, status text NOT NULL DEFAULT 'pending',
 created_at timestamptz NOT NULL DEFAULT now(), completed_at timestamptz, completed_by text,
 resolution text
);
CREATE UNIQUE INDEX IF NOT EXISTS cc_open_notification ON cc_notifications(kind,entity_type,entity_id,coalesce(recipient,'')) WHERE completed_at IS NULL AND requires_action;
CREATE INDEX IF NOT EXISTS cc_notification_feed ON cc_notifications(created_at DESC);
CREATE TABLE IF NOT EXISTS cc_notification_reads (
 notification uuid REFERENCES cc_notifications ON DELETE CASCADE, actor text REFERENCES users(id) ON DELETE CASCADE,
 read_at timestamptz DEFAULT now(), PRIMARY KEY(notification,actor)
);
CREATE TABLE IF NOT EXISTS cc_account_events (
 id bigserial PRIMARY KEY, actor text, subject text, action text NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);

-- All writers (including profile edits and legacy imports) must invalidate
-- stale proofs when an identifier changes.
CREATE OR REPLACE FUNCTION cc_invalidate_account_proofs() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  renamed boolean := lower(NEW.username) IS DISTINCT FROM lower(OLD.username);
  changed_phone boolean := NEW.mobile IS DISTINCT FROM OLD.mobile;
BEGIN
  IF renamed THEN
    NEW.email_verified_at := NULL;
    NEW.activation_token := NULL;
    NEW.invite_token := NULL;
    IF NEW.invite_status='pending' THEN NEW.invite_status := 'none'; END IF;
  END IF;
  IF changed_phone THEN NEW.mobile_verified_at := NULL; END IF;
  IF renamed OR changed_phone OR NEW.credentials_changed_at IS DISTINCT FROM OLD.credentials_changed_at THEN
    NEW.reset_password_token := NULL;
    NEW.reset_password_token_expires := NULL;
    DELETE FROM cc_registration_requests WHERE actor=NEW.id;
    DELETE FROM cc_mfa_challenges WHERE actor=NEW.id;
    IF renamed OR changed_phone THEN
      DELETE FROM cc_activation_grants WHERE actor=NEW.id;
    END IF;
  END IF;
  IF renamed THEN
    NEW.refresh_tokens := '[]';
    NEW.credentials_changed_at := now();
  END IF;
  IF NEW.account_stage IS NOT NULL AND NEW.account_stage <> 'ready' THEN
    NEW.active := false;
    NEW.verified := false;
  END IF;
  RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER cc_account_proof_changes BEFORE UPDATE OF username,mobile,credentials_changed_at,account_stage,active,verified
 ON users FOR EACH ROW EXECUTE FUNCTION cc_invalidate_account_proofs();
`;
