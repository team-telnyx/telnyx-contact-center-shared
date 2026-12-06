import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { desktopPhoneProvisioningStatus, prepareDesktopPhone } from '../lib/telephony/desktop-enrollment.mjs';
import { PHONE_NOT_PROVISIONED } from '../lib/telephony/desktop-provisioning-state.mjs';

const device={mac:'00908f000003',vendor:'audiocodes',model:'420HD',ip_address:'192.168.1.20',localHost:'192.168.1.10'};
const missing=error=>error.status===409&&error.message===PHONE_NOT_PROVISIONED;

test('status normalizes and deduplicates MACs and discloses only requested membership',async()=>{
  const calls=[];
  const pool={query:async(sql,args)=>{calls.push({sql,args});return {rows:[{mac:device.mac,sip_password:'never disclose',agent_id:'other'}]};}};
  const result=await desktopPhoneProvisioningStatus(pool,{macs:['00:90:8F:00:00:03',device.mac,'001565000004']});
  assert.deepEqual(result,{phones:[{mac:device.mac,configured:true},{mac:'001565000004',configured:false}]});
  assert.deepEqual(calls[0].args,[[device.mac,'001565000004']]);
  assert.match(calls[0].sql,/SELECT mac FROM hp_phones WHERE mac=ANY/);
});

test('an empty server does not trust a phone configured in another environment',async()=>{
  const pool={query:async()=>({rows:[]})};
  assert.deepEqual(await desktopPhoneProvisioningStatus(pool,{macs:[device.mac]}),{phones:[{mac:device.mac,configured:false}]});
});

test('invalid and excessive status requests are rejected without querying the database',async()=>{
  const pool={query:()=>assert.fail('unexpected database query')};
  for(const macs of [undefined,'00908f000003',['bad'],[null],[{}],Array(257).fill(device.mac)]){
    await assert.rejects(desktopPhoneProvisioningStatus(pool,{macs}),e=>e.status===400);
  }
  assert.deepEqual(await desktopPhoneProvisioningStatus(pool,{macs:[]}),{phones:[]});
});

test('unknown phones fail before enrollment, credentials, database writes or remote provisioning, even for admins',async()=>{
  for(const admin of [false,true]){
    const calls=[];
    const pool={query:async(sql)=>{calls.push(sql);return {rows:[],rowCount:0};},connect:()=>assert.fail('must not start setup')};
    await assert.rejects(prepareDesktopPhone(pool,{id:'agent'},{phone:device},{admin}),missing);
    assert.deepEqual(calls,['SELECT mac FROM hp_phones WHERE mac=$1']);
  }
});

test('phone deletion between preflight and locked lookup rolls back instead of recreating inventory',async()=>{
  const previous=process.env.TELNYX_PHONE_ADMIN_PASSWORD;process.env.TELNYX_PHONE_ADMIN_PASSWORD='test-only-password';
  const calls=[];let released=false;
  const db={query:async(sql)=>{calls.push(sql);return {rows:[],rowCount:0};},release:()=>{released=true;}};
  const pool={query:async(sql)=>sql.includes('hp_phones')?{rows:[{mac:device.mac}],rowCount:1}:{rows:[{created_by:'agent',token_hash:createHash('sha256').update('test-token').digest('hex')}]},connect:async()=>db};
  try{
    await assert.rejects(prepareDesktopPhone(pool,{id:'agent'},{phone:device,bridgeId:'bridge',bridgeToken:'test-token'}),missing);
    assert.equal(calls.at(-1),'ROLLBACK');assert.equal(released,true);
    assert.ok(calls.every(sql=>!/^INSERT|^UPDATE|^DELETE/.test(sql)));
  }finally{if(previous===undefined)delete process.env.TELNYX_PHONE_ADMIN_PASSWORD;else process.env.TELNYX_PHONE_ADMIN_PASSWORD=previous;}
});

test('registered phones still reach the existing configuration prerequisites',async()=>{
  const previous=process.env.TELNYX_PHONE_ADMIN_PASSWORD;delete process.env.TELNYX_PHONE_ADMIN_PASSWORD;
  try{
    await assert.rejects(prepareDesktopPhone({query:async()=>({rowCount:1})},{id:'agent'},{phone:device}),/TELNYX_PHONE_ADMIN_PASSWORD/);
  }finally{if(previous!==undefined)process.env.TELNYX_PHONE_ADMIN_PASSWORD=previous;}
});
