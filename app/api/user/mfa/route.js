import { withPermission } from "@/lib/authz/guard";
import { beginAddition, generateRecovery, profileStatus } from "@/lib/mfa/service.mjs";
import { failure, readBody, reply } from "@/lib/mfa/http.mjs";

async function GET_handler(request, context, { user }) {
  try { return reply(await profileStatus(user)); }
  catch (error) { return failure(error); }
}

async function POST_handler(request, context, { user }) {
  try {
    const { method, proof } = await readBody(request);
    if(method==="codes"){
      const result=await generateRecovery(user,proof);
      return reply(result,result.mfaRequired?403:200);
    }
    return reply(await beginAddition(user, method, proof));
  } catch (error) { return failure(error); }
}

export const GET = withPermission("authenticated", GET_handler, { route: "/api/user/mfa" });
export const POST = withPermission("authenticated", POST_handler, { route: "/api/user/mfa" });
