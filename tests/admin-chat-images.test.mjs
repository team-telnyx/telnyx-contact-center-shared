import test from 'node:test';
import assert from 'node:assert/strict';
import {explicitPicture, mentionsFlow, mentionsReport, referredFlow} from '../lib/admin-chat/visual-request.mjs';
import {flowDiagram} from '../lib/admin-chat/flow-diagram.mjs';
import {imageProvider} from '../lib/ai-operations/image-model.mjs';

test('route explicit picture requests but keep capability questions and reports in chat', () => {
  for (const prompt of ['generate picture with a diagram for this flow', 'Please draw a picture of a heron', 'Czy możesz wygenerować ilustrację kota?', 'Narysuj schemat tego przepływu.'])
    assert.equal(explicitPicture(prompt), true, prompt);
  for (const prompt of ['Which models can generate pictures?', 'Do not generate an image', 'Show me how to generate a picture', 'Show the image generation settings', 'Generate a queue report', 'Jak działa generowanie obrazów?'])
    assert.equal(explicitPicture(prompt), false, prompt);
});

test('bind follow-ups to the selected or uniquely inspected flow, never a comparison or another named flow', () => {
  const inspected = id => ({type:'tool-inspect_call_app_flow', state:'output-available', output:{id}});
  const history = [{role:'assistant', parts:[inspected('a')]}];
  assert.equal(referredFlow('generate picture with a diagram for this flow', [], history), 'a');
  assert.equal(referredFlow('Narysuj diagram tego przepływu', [], history), 'a');
  assert.equal(referredFlow('Draw a diagram for the Billing flow', [], history), null);
  assert.equal(referredFlow('Draw a diagram', [{kind:'flow', id:'selected'}], history), 'selected');
  assert.equal(referredFlow('Draw this flow', [], [{parts:[inspected('a'), inspected('b')]}]), null);
});

test('distinguish saved telephony flows from illustrations containing the word flow', () => {
  for (const prompt of ['Draw the call flow', 'Narysuj diagram tego przepływu', 'Generate a diagram of this flow',
    'Generate a picture of the Billing flow', 'Narysuj diagram flow o nazwie Sales'])
    assert.equal(mentionsFlow(prompt),true,prompt);
  for (const prompt of ['Generate an image of a cash flow diagram', 'Draw a process flow', 'Narysuj przepływ wody'])
    assert.equal(mentionsFlow(prompt),false,prompt);
});

test('pictures of reporting data stay on the reporting path', () => {
  for (const text of ['Generate an image of our queue performance', 'Make an image of a bar chart of call volume',
    'Wygeneruj obraz ze statystykami kolejki', 'Draw a chart of answered calls']) assert.ok(mentionsReport(text));
  assert.ok(!mentionsReport('Generate a picture of a headset.'));
});

test('draw every branch and loop with safe generated identifiers; omit private configuration', () => {
  const nodes=[{id:'xx', label:'Start', configuration:{password:'discard'}},{id:'bad\nclick n0',label:'"><script>'},{id:'done',type:'hangup'}];
  const edges=[{source:'xx',target:'bad\nclick n0',label:'after hours'},{source:'xx',target:'done',sourceHandle:'open'},{source:'bad\nclick n0',target:'xx'}];
  const {diagram}=flowDiagram({id:'f',name:'Test',nodes,edges});
  assert.equal(diagram.split('\n').length, 7);
  assert.match(diagram,/n0 -->\|"after hours"\| n1/);
  assert.match(diagram,/n0 -->\|"open"\| n2/);
  assert.match(diagram,/n1 --> n0/);
  assert.doesNotMatch(diagram,/script>|click n0|discard/);
  assert.throws(()=>flowDiagram({nodes,edges:[{source:'xx',target:'missing'}]}));
});

test('image capability requires both an exact tested ID and its direct credential', () => {
  const saved=process.env.OPENAI_API_KEY;
  try {
    process.env.OPENAI_API_KEY='test';
    assert.equal(imageProvider('openai/gpt-5.6-luna'), 'OpenAI');
    assert.equal(imageProvider('openai/gpt-5.6-luna-preview'), null);
    assert.equal(imageProvider('openai/gpt-oss-120b'), null);
    delete process.env.OPENAI_API_KEY;
    assert.equal(imageProvider('openai/gpt-5.6-luna'), null);
  } finally { if(saved===undefined)delete process.env.OPENAI_API_KEY;else process.env.OPENAI_API_KEY=saved; }
});

test('the same flow command returns a diagram internally and a real PNG over MCP', async () => {
  const {flowImageCommand, artifactContent} = await import('../lib/admin-chat/artifacts.mjs');
  const inspect = {run:async({id})=>({id,nodes:[{id:'first',label:'Start'},{id:'two',label:'After hours'}],edges:[
    {source:'first',target:'two',label:'after hours'},{source:'first',target:'two',label:'weekend'},{source:'two',target:'two'}]})};
  for (const external of [false,true]) {
    const output = artifactContent(await flowImageCommand(inspect,external).run({id:'example'}));
    assert.match(JSON.parse(output.content[0].text).diagram,/weekend/);
    if (external) assert.equal(Buffer.from(output.content[1].data,'base64').subarray(1,4).toString(), 'PNG');
    else assert.equal(output.content.length,1);
  }
});
