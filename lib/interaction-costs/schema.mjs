// Billing references are derived from operational ownership. Late webhooks or a
// widget handoff therefore update the report without copying customer content.
export async function ensureInteractionCostSchema(db) {
  await db.query(`
    CREATE TABLE IF NOT EXISTS cc_cost_lookups (
      channel text NOT NULL, kind text NOT NULL, provider_id text NOT NULL,
      service_at timestamptz NOT NULL, checked_at timestamptz, next_at timestamptz NOT NULL DEFAULT now(),
      status text NOT NULL DEFAULT 'pending', attempts integer NOT NULL DEFAULT 0, lease uuid,
      PRIMARY KEY(channel,kind,provider_id)
    );
    CREATE INDEX IF NOT EXISTS cc_cost_lookup_due ON cc_cost_lookups(next_at);
    CREATE TABLE IF NOT EXISTS cc_cost_collection_limits (
      provider text PRIMARY KEY, retry_at timestamptz NOT NULL
    );
    CREATE TABLE IF NOT EXISTS cc_cost_events (
      channel text NOT NULL, kind text NOT NULL, provider_id text NOT NULL, event_key text NOT NULL,
      product text NOT NULL, amount numeric NOT NULL, currency text NOT NULL, occurred_at timestamptz,
      details jsonb NOT NULL DEFAULT '{}',
      PRIMARY KEY(channel,kind,provider_id,event_key),
      FOREIGN KEY(channel,kind,provider_id) REFERENCES cc_cost_lookups ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS cc_cost_events_identity ON cc_cost_events(event_key);
    CREATE INDEX IF NOT EXISTS cc_cost_events_date ON cc_cost_events(occurred_at);
    CREATE OR REPLACE VIEW cc_cost_sources AS
    WITH widgets AS (
      SELECT s.id,s.created_at,s.provider_conversation_id,
        CASE WHEN s.runtime_kind='ai_voice' THEN 'voice' ELSE 'chat' END AS channel,
        COALESCE(h.work_item_id,owner.id) AS work_id
      FROM cc_widget_sessions s LEFT JOIN cc_widget_handoffs h ON h.session_id=s.id
      LEFT JOIN LATERAL (SELECT min(w.id::text)::uuid AS id FROM acd_work_items w
        WHERE w.conversation_id=s.conversation_id HAVING count(*)=1) owner ON true
      WHERE s.provider_conversation_id IS NOT NULL AND (s.runtime_kind IN ('ai_chat','ai_voice')
        OR (s.runtime_kind='human' AND h.work_item_id IS NOT NULL))
    ), video_refs AS (
      SELECT v.id AS video_id,v.work_item_id,ref.kind,ref.id,COALESCE(v.started_at,v.created_at) AS service_at
        FROM acd_video_sessions v CROSS JOIN LATERAL (
          SELECT 'room-session-event' AS kind,v.room_session_id AS id
          UNION ALL SELECT 'room-session-participant-event',p->>'participant_id' FROM jsonb_array_elements(v.participants) p
          UNION ALL SELECT 'room-session-composition-event',v.composition_id WHERE v.composition_id IS NOT NULL
          UNION ALL SELECT 'recording-lookup',v.room_session_id WHERE jsonb_array_length(v.recordings)>0
          UNION ALL SELECT 'ai-voice-assistant',a.provider_conversation_id FROM cc_video_ai_sessions a
            WHERE a.video_session_id=v.id AND a.provider_conversation_id IS NOT NULL
        ) ref
    ), refs(work_id,kind,provider_id,service_at) AS (
      SELECT w.id,'call-session',w.provider_session_id,w.created_at FROM acd_work_items w
        WHERE w.channel='voice' AND w.provider_session_id IS NOT NULL
      UNION ALL SELECT l.work_item_id,'call-session',l.provider_session_id,l.created_at
        FROM acd_legs l WHERE l.provider_session_id IS NOT NULL
      UNION ALL SELECT w.id,'ai-voice-assistant',w.attributes->>'ai_conversation_id',w.created_at
        FROM acd_work_items w WHERE w.channel='voice' AND w.attributes->>'ai_conversation_id' IS NOT NULL
      UNION ALL SELECT m.work_item_id,CASE WHEN w.channel='email' THEN 'email-lookup' ELSE 'message' END,
        COALESCE(s.provider_message_id,p.provider_message_id,e.provider_message_id),m.created_at
        FROM acd_messages m JOIN acd_work_items w ON w.id=m.work_item_id
        LEFT JOIN cc_sms_messages s ON w.channel='sms' AND s.message_id=m.id
        LEFT JOIN cc_whatsapp_messages p ON w.channel='whatsapp' AND p.message_id=m.id
        LEFT JOIN cc_email_messages e ON w.channel='email' AND e.message_id=m.id
        WHERE w.channel IN ('sms','whatsapp','email') AND m.sender_role IN ('customer','agent','assistant')
      UNION ALL SELECT work_id,CASE channel WHEN 'chat' THEN 'chat-lookup' ELSE 'ai-voice-assistant' END,
        provider_conversation_id,created_at FROM widgets WHERE work_id IS NOT NULL
      UNION ALL SELECT work_item_id,kind,id,service_at FROM video_refs WHERE work_item_id IS NOT NULL
      UNION ALL SELECT a.work_item_id,'storage-lookup',a.provider_recording_id,COALESCE(a.started_at,a.created_at)
        FROM acd_recordings a WHERE a.work_item_id IS NOT NULL AND a.provider_recording_id IS NOT NULL
    ), billing_refs AS (
      SELECT * FROM refs
      UNION ALL SELECT work_id,'streaming-lookup',provider_id,service_at FROM refs WHERE kind='call-session'
      UNION ALL SELECT w.id,'unlinked',NULL,w.created_at FROM acd_work_items w
        WHERE EXISTS (SELECT 1 FROM refs r WHERE r.work_id=w.id AND r.kind='storage-lookup')
        AND NOT EXISTS (SELECT 1 FROM refs r WHERE r.work_id=w.id AND r.kind<>'storage-lookup')
    )
    SELECT w.id AS interaction_id,w.id AS work_id,w.channel,w.direction,w.queue_id AS base_queue,
      COALESCE(r.kind,'unlinked') AS kind,NULLIF(r.provider_id,'') AS provider_id,
      COALESCE(r.service_at,w.created_at) AS service_at
      FROM acd_work_items w LEFT JOIN billing_refs r ON r.work_id=w.id
    UNION ALL SELECT s.id,NULL::uuid,s.channel,'inbound',NULL::text,
      CASE s.channel WHEN 'chat' THEN 'chat-lookup' ELSE 'ai-voice-assistant' END,s.provider_conversation_id,s.created_at
      FROM widgets s WHERE s.work_id IS NULL
    UNION ALL SELECT video_id,NULL::uuid,'video','inbound',NULL::text,kind,id,service_at
      FROM video_refs WHERE work_item_id IS NULL;
  `);
}
