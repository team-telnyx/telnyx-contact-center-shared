import {test} from 'node:test';import assert from 'node:assert/strict';
import {readCompletedInitialTurn} from '../lib/widgets/initial-turn.mjs';
import {widgetDynamicVariables} from '../lib/widgets/dynamic-variables.js';

test('first message is conversation content, never a dynamic instruction variable',()=>{
 assert.deepEqual(widgetDynamicVariables({initial_message:'hello',customer_name:'Alex',example_session_token:'signed'}),{customer_name:'Alex',example_session_token:'signed'});
});
test('initial turn waits for the greeting, excludes tool data and preserves order',async()=>{
 const u={role:'user',content:'Hello',created_at:'2026-10-23T00:00:00Z'},a={role:'assistant',content:'Hello Alex',created_at:'2026-10-23T00:00:01Z'},b={role:'assistant',content:'Here are the benefits.',created_at:'2026-10-23T00:00:03Z'};let reads=0;
 const reply=await readCompletedInitialTurn({content:'Hello',reply:b.content,read:async()=>({data:++reads===1?[u,b]:[b,{role:'tool',content:'private'},a,u]}),pause:async()=>{}});
 assert.equal(reply,'Hello Alex\n\nHere are the benefits.');assert.equal(reads,3);
});

test('Telnyx history text field includes the intermediate greeting',async()=>{
 const reply=await readCompletedInitialTurn({content:'Hi',reply:'Done',pause:async()=>{},read:async()=>({data:[{role:'assistant',text:'Done',created_at:'2026-10-23T00:00:03Z'},{role:'assistant',text:'Welcome Alex',created_at:'2026-10-23T00:00:01Z'},{role:'user',text:'Hi',created_at:'2026-10-23T00:00:00Z'}]})});
 assert.equal(reply,'Welcome Alex\n\nDone');
});
