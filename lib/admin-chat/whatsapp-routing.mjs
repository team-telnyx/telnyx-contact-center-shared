import { z } from 'zod';
import { channelInScope, queueInScope } from '../authz/scope.mjs';
import { whatsappAdminAction } from '../whatsapp/admin.mjs';

const unavailable = () => Object.assign(Error('Managed WhatsApp route unavailable'), {status:404});
const read = async (db,id) => {
  const row = (await db.query('SELECT id,name,phone_number,queue_id,routing_enabled,sending_enabled,messaging_profile_id,version FROM cc_whatsapp_numbers WHERE id=$1',[id])).rows[0];
  if (!row) throw unavailable();
  return row;
};

export const whatsappRoutingChange = {
  family:'whatsapp',
  permissions:['whatsapp_admin:read','whatsapp_admin:numbers.manage','queues:read'],
  schema:z.strictObject({numberId:z.uuid(),queueId:z.string().min(1).max(160),enabled:z.boolean()}),
  description:'Review inbound WhatsApp routing for one managed number. Select the destination queue and enable or pause routing.',
  target:args=>'whatsapp-number/'+args.numberId,
  objectId:(key,args)=>key.startsWith('whatsapp_admin:')?args.numberId:args.queueId,
  async authorize(db,args,scopes) {
    const row=await read(db,args.numberId);
    for(const queue of [row.queue_id,args.queueId]){
      if(scopes.some(scope=>!(scope.clauses||[scope]).some(grant=>queueInScope(grant,queue)&&channelInScope(grant,'whatsapp'))))throw unavailable();
    }
  },
  async snapshot(db,args) {
    const row=await read(db,args.numberId);
    const queue=(await db.query("SELECT q.name,q.enabled AND COALESCE(c.enabled,false) AS usable FROM cc_queues q LEFT JOIN cc_queue_channels c ON c.queue_id=q.id AND c.channel='whatsapp' WHERE q.id=$1",[args.queueId])).rows[0];
    if(!queue || (args.enabled && !queue.usable))throw unavailable();
    const before={queueId:row.queue_id,enabled:row.routing_enabled},after={queueId:args.queueId,enabled:args.enabled};
    return {before,after,revision:row.version,impact:{number:row.name,queue:queue.name},matches:before.queueId===after.queueId&&before.enabled===after.enabled,row};
  },
  async dispatch(db,args,state,_services,actor){
    const row=state.row;
    await whatsappAdminAction(db,{action:'save_number',id:row.id,version:row.version,phoneNumber:row.phone_number,
      name:row.name,queueId:args.queueId,routingEnabled:args.enabled,sendingEnabled:row.sending_enabled,
      profileId:row.messaging_profile_id,assignProfile:false},actor);
  },
};
