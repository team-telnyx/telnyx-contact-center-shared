import {z} from 'zod';
import {adminBrowser} from '@/lib/admin-chat/browser-api';
import {chatOwner} from '@/lib/admin-chat/history';
import {checkControl} from '@/lib/admin-chat/control-store.mjs';

export const GET=adminBrowser(async (_request,{params},authz,db)=>{
  const {id}=await params;
  if(!z.uuid().safeParse(id).success)return new Response(null,{status:400});
  if(!authz.can('ai_models:read'))return new Response(null,{status:403});
  authz.workspace='admin';
  await checkControl(db,'internal','images');
  const owner=await chatOwner(authz);
  const {rows:[result]}=await db.query('SELECT image FROM cc_copilot_images WHERE id=$1 AND owner_id=$2 AND scope_key=$3',[id,owner.userId,owner.key]);
  if(!result)return new Response(null,{status:404});
  return new Response(result.image,{headers:{'Content-Type':'image/png','Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'}});
});
