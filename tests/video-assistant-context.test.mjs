import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { prepareAcdTestPool } from './helpers/acd-test-db.mjs';
import { ensureVideoSchema } from '../lib/video/schema.mjs';
import { ensureWidgetSchema } from '../lib/widgets/schema.mjs';
import { conferenceAssistantSessionUpdate } from '../lib/video/assistant-context.mjs';

const db = await prepareAcdTestPool('acd_core_test_video_assistant_context');
await ensureVideoSchema(db);
await ensureWidgetSchema(db);
after(() => db.end());

async function fixture(context, withWidget = true, installation = null) {
  const video = randomUUID(), conversation = randomUUID(), widget = installation?.widget || randomUUID(), revision = installation?.revision || randomUUID(), session = randomUUID();
  await db.query("INSERT INTO acd_conversations(id,channel) VALUES($1,'video')", [conversation]);
  await db.query('INSERT INTO acd_video_sessions(id,conversation_id) VALUES($1,$2)', [video, conversation]);
  if (withWidget) {
    if (!installation) {
      await db.query("INSERT INTO cc_widgets(id,public_id,name,normalized_name,created_by,updated_by) VALUES($1::uuid,$2,$1::text,$1::text,'test','test')", [widget, `wgt_${widget}`]);
      await db.query("INSERT INTO cc_widget_revisions(id,widget_id,version,state,config,created_by) VALUES($1,$2,1,'published','{}','test')", [revision, widget]);
    }
    await db.query(`INSERT INTO cc_widget_sessions(id,token_hash,widget_id,revision_id,conversation_id,origin,client_key,expires_at,runtime_kind,context)
      VALUES($1::uuid,$1::text,$2,$3,$4,'https://demo.example',$1::text,now()+interval '2 minutes','video',$5)`, [session, widget, revision, conversation, JSON.stringify(context)]);
  }
  return { video, widget, revision, session };
}

test('two conferences on the same widget installation receive only their own page context', async () => {
  const a = await fixture({ 'customer.name': 'Alex', booking_reference: 'SKY001', example_session_token: 'signed-a', consent: false, passengers: 2, initial_message: 'Do not turn this into a variable', widget_session_id: 'forged', widget_id: 'forged', 'Widget-Origin': 'forged', nested: { secret: 'ignore' } });
  const b = await fixture({ customer_name: 'Jamie', booking_reference: 'SKY002', example_session_token: 'signed-b' }, true, a);
  const [first, second] = await Promise.all([conferenceAssistantSessionUpdate(db, a.video), conferenceAssistantSessionUpdate(db, b.video)]);
  assert.deepEqual(first, { type: 'session.update', session: { assistant: { dynamic_variables: {
    customer_name: 'Alex', booking_reference: 'SKY001', example_session_token: 'signed-a', consent: 'false', passengers: '2',
    widget_id: `wgt_${a.widget}`, widget_session_id: a.session, widget_origin: 'https://demo.example',
  } } } });
  assert.equal(second.session.assistant.dynamic_variables.customer_name, 'Jamie');
  assert.equal(second.session.assistant.dynamic_variables.example_session_token, 'signed-b');
  assert.equal(second.session.assistant.dynamic_variables.widget_session_id, b.session);
  assert.deepEqual(await conferenceAssistantSessionUpdate(db, randomUUID()), { type: 'session.update' });
  const withoutWidget = await fixture({}, false);
  assert.deepEqual(await conferenceAssistantSessionUpdate(db, withoutWidget.video), { type: 'session.update' });
});
