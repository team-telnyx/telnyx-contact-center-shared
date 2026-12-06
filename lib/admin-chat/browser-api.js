import {withPermission} from '@/lib/authz/guard';
import {getPostgresPool} from '@/lib/postgres.mjs';
import {readConferenceBody} from '@/lib/video/request-body.mjs';

export const json=(data,status=200)=>Response.json(data,{status,headers:{'Cache-Control':'private, no-store'}});
export function adminBrowser(handler) {
  return withPermission('screen:admin.administration-chat',async(request,context,authz)=>{
    if(!authz.can('administration_chat:use'))return json({},403);
    if(request.method!=='GET'){
      const origin=new URL(process.env.APP_BASE_URL||process.env.NEXTAUTH_URL||request.url).origin;
      if(request.headers.get('origin')!==origin)return json({},403);
    }
    return handler(request,context,authz,getPostgresPool());
  },{webSessionOnly:true});
}
export async function body(request,schema){
  const read=await readConferenceBody(request);
  const parsed=schema.safeParse(read);
  if(!parsed.success)throw Object.assign(Error('Invalid request'),{status:400});
  return parsed.data;
}
