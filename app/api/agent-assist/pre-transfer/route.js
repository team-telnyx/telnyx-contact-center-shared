import { readHandoffBody } from '@/lib/ai/handoff-body.mjs';
import { verifyHandoffSignature } from '@/lib/ai/handoff-auth.mjs';
import { requireAiApiKey } from '@/app/api/_utils/ai-auth';
import { getPostgresPool } from '@/lib/postgres.mjs';
import { receivePreTransferContext } from '@/lib/acd/pre-transfer-context.mjs';
export const dynamic='force-dynamic';
export async function POST(request) {
  try {
    const signed=request.headers.has('x-ai-handoff-signature');
    const legacyAuth=signed ? null : requireAiApiKey(request);
    if(legacyAuth && !legacyAuth.ok) return Response.json({error:legacyAuth.error},{status:legacyAuth.status});
    const text=await readHandoffBody(request);
    const auth=signed
      ? {ok:verifyHandoffSignature(text,request.headers,process.env.TELNYX_DEMO_PORTAL_API_KEY),status:401,error:'Invalid handoff signature'}
      : legacyAuth;
    if(!auth.ok) return Response.json({error:auth.error},{status:auth.status});
    let input;try{input=JSON.parse(text);}catch{ return Response.json({error:'Invalid JSON'},{status:400}); }
    return Response.json(await receivePreTransferContext(getPostgresPool(),input),{headers:{'Cache-Control':'no-store'}});
  }catch(error){ return Response.json({error:error.status?error.message:'Unable to save handoff context'},{status:error.status||503}); }
}
