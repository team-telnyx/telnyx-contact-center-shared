export const mfaSchema = `
  CREATE TABLE IF NOT EXISTS cc_mfa_policy (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    installation uuid NOT NULL DEFAULT gen_random_uuid(),
    revision integer NOT NULL DEFAULT 0,
    totp boolean NOT NULL DEFAULT false, sms boolean NOT NULL DEFAULT false,
    profile_id text, countries text[] NOT NULL DEFAULT '{}',
    CHECK (NOT sms OR profile_id IS NOT NULL)
  );
  ALTER TABLE cc_mfa_policy
    ADD COLUMN IF NOT EXISTS whatsapp boolean NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS call boolean NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS security jsonb NOT NULL DEFAULT '{}';
  ALTER TABLE cc_mfa_policy ADD COLUMN IF NOT EXISTS email boolean NOT NULL DEFAULT false;

  INSERT INTO cc_mfa_policy(singleton) VALUES (true) ON CONFLICT DO NOTHING;
  CREATE TABLE IF NOT EXISTS cc_mfa_factors (
    actor text PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    secret jsonb, last_counter bigint, phone text, revision integer NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS cc_mfa_challenges (
    digest text PRIMARY KEY, actor text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    purpose text NOT NULL, binding text NOT NULL, method text, secret jsonb, verification text,
    verified boolean NOT NULL DEFAULT false, expires timestamptz NOT NULL DEFAULT now()+interval '10 minutes'
  );
  ALTER TABLE cc_mfa_factors ADD COLUMN IF NOT EXISTS email text;
  -- Existing shared numbers may remain in place. Serialize new claims across
  -- profiles and enrolled factors, even if a profile has since changed number.
  CREATE OR REPLACE FUNCTION cc_mobile_key(raw_number text) RETURNS text
    LANGUAGE sql IMMUTABLE STRICT AS $$
    SELECT nullif(regexp_replace(regexp_replace(raw_number, '[^0-9]', '', 'g'), '^00', ''), '')
  $$;
  CREATE INDEX IF NOT EXISTS cc_users_mobile_key ON users(cc_mobile_key(mobile));
  CREATE INDEX IF NOT EXISTS cc_factors_mobile_key ON cc_mfa_factors(cc_mobile_key(phone));
  CREATE OR REPLACE FUNCTION cc_mobile_available(number_key text, owner_id text) RETURNS boolean
    LANGUAGE sql AS $$
    SELECT NOT EXISTS (SELECT FROM users WHERE cc_mobile_key(mobile)=number_key AND id IS DISTINCT FROM owner_id)
       AND NOT EXISTS (SELECT FROM cc_mfa_factors WHERE cc_mobile_key(phone)=number_key AND actor IS DISTINCT FROM owner_id)
  $$;
  CREATE OR REPLACE FUNCTION cc_guard_mobile() RETURNS trigger LANGUAGE plpgsql AS $$
  DECLARE
    number_key text;
    owner_id text;
  BEGIN
    IF TG_TABLE_NAME='users' THEN
      number_key := cc_mobile_key(NEW.mobile);
      owner_id := NEW.id;
      IF TG_OP='UPDATE' AND number_key IS NOT DISTINCT FROM cc_mobile_key(OLD.mobile) THEN RETURN NEW; END IF;
    ELSE
      number_key := cc_mobile_key(NEW.phone);
      owner_id := NEW.actor;
      IF TG_OP='UPDATE' AND owner_id=OLD.actor AND number_key IS NOT DISTINCT FROM cc_mobile_key(OLD.phone) THEN RETURN NEW; END IF;
    END IF;
    IF number_key IS NULL THEN RETURN NEW; END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended(number_key, 617));
    IF NOT cc_mobile_available(number_key, owner_id) THEN
      RAISE EXCEPTION 'This mobile number cannot be used. Choose another number or contact your administrator.'
        USING ERRCODE='23505', CONSTRAINT='cc_mobile_owner';
    END IF;
    RETURN NEW;
  END $$;
  CREATE OR REPLACE TRIGGER cc_users_mobile_owner AFTER INSERT OR UPDATE OF mobile ON users
    FOR EACH ROW EXECUTE FUNCTION cc_guard_mobile();
  CREATE OR REPLACE TRIGGER cc_factors_mobile_owner AFTER INSERT OR UPDATE OF phone,actor ON cc_mfa_factors
    FOR EACH ROW EXECUTE FUNCTION cc_guard_mobile();
  CREATE TABLE IF NOT EXISTS cc_recovery_codes (
    actor text REFERENCES users(id) ON DELETE CASCADE, digest text PRIMARY KEY
  );
  DO $upgrade$ BEGIN
    IF EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid='cc_mfa_policy'::regclass AND attname='flashcall' AND NOT attisdropped) THEN
      IF EXISTS(SELECT 1 FROM cc_mfa_policy WHERE flashcall AND NOT (sms OR whatsapp OR call)
        AND (NOT totp OR EXISTS(SELECT 1 FROM cc_mfa_factors WHERE phone IS NOT NULL AND secret IS NULL))) THEN
        RAISE EXCEPTION 'Enable another Verify channel before retiring the legacy phone method';
      END IF;
      UPDATE cc_mfa_policy SET revision=revision+1 WHERE flashcall;
      ALTER TABLE cc_mfa_policy DROP COLUMN flashcall;
    END IF;
  END $upgrade$;
  CREATE INDEX IF NOT EXISTS cc_mfa_expiry ON cc_mfa_challenges(expires);
  CREATE TABLE IF NOT EXISTS cc_mfa_limits (
    bucket text PRIMARY KEY, attempts integer NOT NULL, expires timestamptz NOT NULL
  );
  CREATE INDEX IF NOT EXISTS cc_mfa_limits_expiry ON cc_mfa_limits(expires);
`;
