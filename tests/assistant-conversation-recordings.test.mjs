import test from "node:test";
import assert from "node:assert/strict";
import {loadRoute} from "./helpers/route-harness.mjs";

test("a scoped supervisor streams only recordings from the verified assistant session and account", async () => {
  let allowed = false;
  let legacy = false;
  const requests = [];
  let provider;
  const {GET} = await loadRoute("app/api/ai/conversations/[id]/recordings/route.js", {
    env: {TELNYX_DEMO_PORTAL_API_KEY: "test-account"},
    fetch: (...args) => provider(...args),
    "@/lib/authz/guard":{withPermission:(_keys, fn)=>fn},
    "@/lib/authz/scope.mjs":{workItemInScope:async()=>allowed},
    "@/lib/postgres.mjs":{getPostgresPool:()=>({query:async(_sql,[leg])=>({rows:leg === "ai" ? [{work_item_id:"ours"}] : []})})},
    "@/lib/telnyx.js":{buildTelnyxV2Url:path=>"https://api.telnyx.com/v2"+path},
  });
  const run = recording => GET(new Request("https://cc.test/conversations/conv/recordings?useDemoApiKey=true&recording="+recording,{headers:{Range:"bytes=0-7"}}),
    {params:Promise.resolve({id:"conv"})},{can:()=>true,scope:{restricted:true}});
  provider = async (url,options) => {
    requests.push(url);
    if (url === "https://media.test/own") {
      assert.deepEqual(options.headers,{Range:"bytes=0-7"});
      return new Response("12345678",{status:206,headers:{"Content-Range":"bytes 0-7/321"}});
    }
    assert.equal(options.headers.Authorization,"Bearer test-account");
    if (url.endsWith("/conv")) return Response.json({data:{id:"conv",metadata:{call_control_id:"ai",call_session_id:legacy ? null : "assistant-session"}}});
    if (url.includes("/webhook-logs")) return Response.json({data:[{data:{payload:JSON.stringify({call:{telnyx_call_session_id:"assistant-session"}})}}]});
    assert.ok(url.endsWith("/recordings?filter[call_session_id]=assistant-session"));
    return Response.json({data:[
      {id:"elsewhere",call_control_id:"unrelated",call_session_id:"other",download_urls:{wav:"https://media.test/other"}},
      {id:"own",call_control_id:"ai",call_session_id:"assistant-session",download_urls:{wav:"https://media.test/own"}},
    ]});
  };
  assert.equal((await run("own")).status,403);
  assert.equal(requests.length,1);
  allowed = true;
  assert.equal((await run("elsewhere")).status,404);
  const list=await (await run("")).json();
  assert.deepEqual(list.recordings,[{id:"own"}]);
  legacy = true;
  const audio=await run("own");
  assert.equal(audio.status,206);
  assert.equal(audio.headers.get("content-range"),"bytes 0-7/321");
  assert.equal(await audio.text(),"12345678");
});
