export const homeSchema = `
  CREATE TABLE IF NOT EXISTS cc_dashboard_layouts (
    user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    layout jsonb NOT NULL,
    workspace text NOT NULL DEFAULT 'agent',
    PRIMARY KEY (user_id, workspace)
  );
  DO $dashboard$
  BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_attribute
        WHERE attrelid='cc_dashboard_layouts'::regclass AND attname='workspace' AND NOT attisdropped) THEN
      ALTER TABLE cc_dashboard_layouts
        ADD COLUMN workspace text NOT NULL DEFAULT 'agent',
        DROP CONSTRAINT cc_dashboard_layouts_pkey,
        ADD PRIMARY KEY (user_id, workspace);
    END IF;
  END $dashboard$;
  CREATE TABLE IF NOT EXISTS cc_announcements (
    id uuid PRIMARY KEY,
    title text NOT NULL,
    body text NOT NULL,
    pinned boolean NOT NULL DEFAULT false,
    published_at timestamptz,
    updated_by text REFERENCES users(id) ON DELETE SET NULL,
    updated_at timestamptz NOT NULL DEFAULT now(),
    revision integer NOT NULL DEFAULT 1
  );
`;

export function announcementInput(input) {
  if (
    typeof input?.title !== "string" ||
    !input.title.trim() ||
    input.title.length > 150 ||
    typeof input.body !== "string" ||
    !input.body.trim() ||
    input.body.length > 10000 ||
    typeof input.pinned !== "boolean" ||
    typeof input.published !== "boolean"
  )
    return null;
  if (
    input.id != null &&
    (typeof input.id !== "string" ||
      !/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(input.id) ||
      !Number.isSafeInteger(input.revision) ||
      input.revision < 1)
  )
    return null;
  return {
    title: input.title.trim(),
    body: input.body.trim(),
    pinned: input.pinned,
    published: input.published,
    id: input.id,
    revision: input.revision,
  };
}

export async function listAnnouncements(db, manage) {
  return (
    await db.query(
      `SELECT id, title, body, pinned, published_at, updated_at, revision
    FROM cc_announcements WHERE $1::boolean OR published_at IS NOT NULL
    ORDER BY pinned DESC, COALESCE(published_at,updated_at) DESC, id`,
      [manage],
    )
  ).rows;
}

export async function saveAnnouncement(db, actor, item) {
  const args = [item.title, item.body, item.pinned, item.published, actor];
  if (!item.id)
    return db.query(
      `INSERT INTO cc_announcements
    (title, body, pinned, published_at, updated_by, id)
    VALUES ($1,$2,$3,CASE WHEN $4 THEN now() END,$5,$6)`,
      [...args, crypto.randomUUID()],
    );
  return db.query(
    `UPDATE cc_announcements SET title=$1, body=$2, pinned=$3,
    published_at=CASE WHEN $4 THEN COALESCE(published_at,now()) END, updated_by=$5,
    updated_at=now(), revision=revision+1 WHERE id=$6 AND revision=$7`,
    [...args, item.id, item.revision],
  );
}

// Only return configuration flags. No queue, endpoint or customer information.
export async function channelStatus(db) {
  const { rows } = await db.query(`
    SELECT DISTINCT channel FROM cc_queues q
    CROSS JOIN unnest(ARRAY['voice','chat','email','sms','whatsapp','video','task']) AS ch(channel)
    WHERE q.enabled AND q.active AND COALESCE(
      (SELECT c.enabled FROM cc_queue_channels c WHERE c.queue_id=q.id AND c.channel=ch.channel),
      ch.channel='voice')
    UNION
    SELECT DISTINCT 'widget-' || k FROM cc_widgets w
    JOIN cc_widget_revisions r ON r.id=w.published_revision_id AND r.widget_id=w.id
    CROSS JOIN unnest(ARRAY['messaging','voice','video']) AS keys(k)
    WHERE w.enabled AND r.state='published' AND r.config->'channels'->k->'enabled'='true'::jsonb
  `);
  return rows.map((row) => row.channel);
}

export function latestRelease(markdown) {
  const match =
    /^## \[([^\]]+)\] - (\d{4}-\d{2}-\d{2})\s+([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(
      markdown,
    );
  if (!match) return null;
  const [, version, date, content] = match;
  const title = /^\*\*(.+?)\*\*/.exec(content)?.[1];
  return {
    version,
    date,
    title,
    body: (title ? content.slice(title.length + 4) : content).trim(),
  };
}
