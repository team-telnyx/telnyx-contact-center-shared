import {createUIMessageStream, createUIMessageStreamResponse} from 'ai';
import {generateCopilotImage} from './images.mjs';
import {beginMcpRequest, checkControl} from './control-store.mjs';
import {chatOwner, saveTurn} from './history';
import {requirePermission} from '@/lib/authz/guard';

async function reserveImage({db, owner}) {
  await checkControl(db, 'internal', 'images');
  return beginMcpRequest(db, owner.userId, 'internal-image');
}

export async function prepareImage(context, reservation) {
  const {request, db, text, model} = context;
  const lease = reservation || await reserveImage(context);
  if (!lease) throw Object.assign(Error('Too many image requests'), {status: 429});
  try {
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(150000)]);
    const bytes = await generateCopilotImage(model, text, signal);
    signal.throwIfAborted();
    return {data: {id: crypto.randomUUID(), model}, bytes};
  } finally {
    await db.query('UPDATE cc_mcp_requests SET finished=true WHERE id=$1', [lease]);
  }
}

export async function saveImageTurn({request, db, owner, thread, parentId}, messages, image) {
  const current = await requirePermission('screen:admin.administration-chat', {request, webSessionOnly:true});
  current.workspace = 'admin';
  if (!current.can('administration_chat:use') || !current.can('ai_models:read') || (await chatOwner(current)).key !== owner.key)
    throw Error('Access changed');
  await checkControl(db, 'internal', 'images');
  request.signal.throwIfAborted();
  const tx = await db.connect();
  try {
    await tx.query('BEGIN');
    await saveTurn(owner, thread, parentId, messages, tx);
    await tx.query('INSERT INTO cc_copilot_images(id,owner_id,scope_key,image) VALUES($1,$2,$3,$4)',
      [image.data.id, owner.userId, owner.key, image.bytes]);
    await tx.query('COMMIT');
  } catch (error) {
    await tx.query('ROLLBACK');
    throw error;
  } finally {
    tx.release();
  }
}

export async function imageReply(context) {
  const {history, userMessage} = context;
  const lease = await reserveImage(context);
  if (!lease) return new Response(null, {status:429, headers:{'Retry-After':'60'}});
  const messageId = crypto.randomUUID();
  const stream = createUIMessageStream({
    async execute({writer}) {
      writer.write({type:'start', messageId});
      const image = await prepareImage(context, lease);
      const part = {type:'data-generated-image', data:image.data};
      await saveImageTurn(context, [...history, userMessage, {role:'assistant', id:messageId, parts:[part]}], image);
      writer.write(part);
      writer.write({type:'finish'});
    },
    onError:()=>'The image could not be generated or saved.',
  });
  return createUIMessageStreamResponse({stream, headers:{'Cache-Control':'no-store'}});
}
