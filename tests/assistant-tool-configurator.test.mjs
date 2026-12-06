import test from 'node:test';
import assert from 'node:assert/strict';
import {createDefaultTool} from '../lib/ai/assistant-tool-defaults.mjs';
import {normalizeAssistantTool} from '../lib/ai/assistant-payload.mjs';
import {validateAssistantToolConfiguration as validate} from '../lib/ai/assistant-tool-validation.js';
import {ASSISTANT_TOOL_TYPES} from '../config/assistant-tools.js';
import { transferSettingsForSave } from '../lib/ai/transfer-sip.mjs';
import { validateAssistantDraftChanges } from '../lib/ai/assistant-contract.mjs';
test('every tool can be added without browser globals or demo data',()=>{
 for(const {type} of ASSISTANT_TOOL_TYPES) {const tool=createDefaultTool(type);assert.equal(tool.type,type);assert.notEqual(tool,createDefaultTool(type));}
 const webhook=createDefaultTool('webhook');assert.equal(webhook.webhook.name,'custom_webhook');assert.equal(validate(webhook),'');assert(!JSON.stringify(webhook).includes('integration_secret'));assert.equal(normalizeAssistantTool(webhook).timeout_ms,30000);
});
test('variable editor rejects missing, duplicate and reserved names',()=>{
 const tool={type:'update_dynamic_variables',update_dynamic_variables:{name:'collect_details',description:'Collect caller details',updatable_variables:[{name:'customer_name',type:'string'}]}};
 assert.equal(validate(tool),'');for(const vars of [[],[{name:'telnyx_secret'}],[{name:'bad name'}],[{name:'a'},{name:'a'}]])assert(validate({...tool,update_dynamic_variables:{...tool.update_dynamic_variables,updatable_variables:vars}}));
});
test('payment requires connector and clear instructions',()=>{
 assert(validate(createDefaultTool('pay')));assert.equal(validate({type:'pay',pay:{connector_name:'test',description:'Collect only on request'}}),'');
});
test('retrieval preserves selected sources and rejects invalid result limits',()=>{
 const tool={type:'retrieval',retrieval:{bucket_ids:['controlled-test'],max_num_results:3}};assert.equal(validate(tool),'');
 for(const max_num_results of [0,-1,1.5])assert(validate({...tool,retrieval:{...tool.retrieval,max_num_results}}));assert(validate(createDefaultTool('retrieval')));
});

test('transfer save omits SIP options for phone numbers and preserves destination templates and explicit defaults', () => {
  const options = { sip_transport_protocol: 'UDP', media_encryption: 'disabled' };
  const phone = { to: '+12025550100', extension: 'ww42' };
  const sip = { to: 'test@example.invalid', ...options };
  const variable = { to: '{{destination}}', ...options };
  const draft = { sip_region: undefined, targets: [{ ...phone, ...options }, sip, variable] };
  assert.deepEqual(transferSettingsForSave(draft), { targets: [phone, sip, variable] });
  assert.deepEqual(draft.targets[0], { ...phone, ...options });
  assert.deepEqual(transferSettingsForSave({ sip_region: 'US', targets: '{{targets}}' }), { sip_region: 'US', targets: '{{targets}}' });
});

test('transfer contract validates the region at tool level and transport and encryption per target', () => {
  const validateTransfer = (region, transport, encryption) => validateAssistantDraftChanges({ tools: [{
    type: 'transfer',
    transfer: { from: '{{telnyx_agent_target}}', sip_region: region, targets: [{
      to: 'sip:test@example.invalid', sip_transport_protocol: transport, media_encryption: encryption,
    }] },
  }] });
  assert.deepEqual(validateTransfer('Middle East', 'TLS', 'DTLS'), []);
  const errors = validateTransfer('Staging', 'SCTP', 'AES').join('\n');
  for (const field of ['transfer.sip_region', 'targets[0].sip_transport_protocol', 'targets[0].media_encryption']) {
    assert.ok(errors.includes(field), field);
  }
});
