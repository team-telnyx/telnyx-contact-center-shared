import {z} from 'zod';
import {adminBrowser,body,json} from '@/lib/admin-chat/browser-api';
import {decideOperation,inspectOperation} from '@/lib/admin-chat/operations.mjs';
const route=adminBrowser(async(request,{params},authz,db)=>{
  const {id}=await params;
  if(!z.uuid().safeParse(id).success)return json({},400);
  if(request.method==='GET')return json(await inspectOperation(db,authz.user.id,id));
  const {digest,decision}=await body(request,z.strictObject({digest:z.string().regex(/^[0-9a-f]{64}$/),decision:z.enum(['approve','decline','reconcile'])}));
  return json(await decideOperation(db,authz.user.id,id,digest,decision));
});
export {route as GET,route as POST};
