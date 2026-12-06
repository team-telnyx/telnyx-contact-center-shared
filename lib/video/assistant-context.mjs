import { widgetDynamicVariables } from "../widgets/dynamic-variables.js";

// Read only the widget session belonging to this conference. Never resolve a
// visitor by phone, assistant ID, or the latest conversation on the account.
export async function conferenceAssistantSessionUpdate(db, videoSessionId) {
  const { rows } = await db.query(`SELECT s.context,s.id AS widget_session_id,s.origin,w.public_id
    FROM acd_video_sessions v
    JOIN cc_widget_sessions s ON s.conversation_id=v.conversation_id AND s.runtime_kind='video'
    JOIN cc_widgets w ON w.id=s.widget_id
    WHERE v.id=$1 ORDER BY s.created_at DESC,s.id LIMIT 1`, [videoSessionId]);
  const session = rows[0];
  // Non-widget conferences retain the assistant's saved defaults.
  if (!session) return { type: "session.update" };
  return {
    type: "session.update",
    session: { assistant: { dynamic_variables: {
      ...widgetDynamicVariables(session.context),
      widget_id: session.public_id,
      widget_session_id: session.widget_session_id,
      widget_origin: session.origin,
    } } },
  };
}
