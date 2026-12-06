import test from 'node:test';
import assert from 'node:assert/strict';
import { VENDOR_MODELS } from '../lib/hardphones/model-catalog.mjs';
import { provisioningSupport } from '../lib/hardphones/provisioning-support.mjs';
import { provisioningCredentials, authorizeProvisioning, polycomBootstrapConfig, yealinkBootstrapConfig, audiocodesBootstrapConfig } from '../lib/hardphones/provisioning-access.mjs';
process.env.HARDPHONE_PROVISIONING_SECRET = 'controlled-test-provisioning-key-with-32-characters';
const enrollment = {generation:'test-generation',base_url:'https://cc.example.test'};
const adapters = {polycom:polycomBootstrapConfig,yealink:yealinkBootstrapConfig,audiocodes:audiocodesBootstrapConfig};
for (const [vendor,models] of Object.entries(VENDOR_MODELS)) for (const model of models) {
  test(`${vendor} ${model}: authenticated bootstrap is available without replacing SIP credentials`, () => {
    const phone = {id:`fixture-${vendor}-${model}`,vendor,model,mac:'000000000001',sip_username:'sip-identity',sip_password:'sip-secret',admin_password:'admin-secret'};
    assert.equal(provisioningSupport(phone).bootstrap,true);
    const credential = provisioningCredentials(phone,enrollment);
    const config = adapters[vendor](phone,enrollment);
    assert.ok(config.includes(credential.password));
    assert.ok(config.includes(credential.username));
    for (const secret of [phone.sip_username,phone.sip_password,phone.admin_password]) assert.ok(!config.includes(secret));
    const header = `Basic ${Buffer.from(`${credential.username}:${credential.password}`).toString('base64')}`;
    assert.equal(authorizeProvisioning(header,phone,null),false);
    assert.equal(authorizeProvisioning(null,phone,enrollment),false);
    assert.equal(authorizeProvisioning(header,phone,enrollment),true);
    assert.equal(authorizeProvisioning(header,{...phone,id:'another-device'},enrollment),false);
  });
}
test('only verified remote protocols expose configure/verify; other models retain bootstrap', () => {
  for(const [vendor,model] of [['yealink','T46U'],['audiocodes','445HD']]) assert.deepEqual(provisioningSupport({vendor,model}),{bootstrap:true,remote:false});
  for(const [vendor,model] of [['yealink','T22P'],['audiocodes','420HD'],['audiocodes','440HD'],['polycom','VVX 300']]) assert.deepEqual(provisioningSupport({vendor,model}),{bootstrap:true,remote:true});
  assert.deepEqual(provisioningSupport({vendor:'unknown'}),{bootstrap:false,remote:false});
});
