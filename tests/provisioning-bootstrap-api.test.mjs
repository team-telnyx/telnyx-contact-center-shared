import {before, after, test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
import {build} from 'esbuild';
import {prepareAcdTestPool} from './helpers/acd-test-db.mjs';
const root = fileURLToPath(new URL('..',import.meta.url));
const require = createRequire(new URL('../package.json',import.meta.url));
const fixture = {db:null,allowed:true,user:{experimental_features:true},events:[]};
let admin, download;
async function route(entry) {
  const mocks = {
    'next/server':'export const NextResponse=Response;',
    '@/lib/postgres.mjs':'export const getPostgresPool=()=>fixture.db;',
    '@/lib/authz/guard':'export const withPermission=(permission,handler)=>(request,context)=>fixture.allowed?handler(request,context,{user:fixture.user}):Response.json({error:"Forbidden"},{status:403});',
    '@/lib/hardphones/logging.mjs':'export const recordProvisioningEvent=async(db,event)=>fixture.events.push(event); export const phoneProvisioningLogger={warn(){}};',
    '@/lib/telephony/stations.mjs':'export const withStationMaintenance=()=>{throw Error("Unexpected device maintenance");};',
  };
  for(const [vendor,label] of [['polycom','Polycom'],['yealink','Yealink'],['audiocodes','AudioCodes']]) mocks[`@/lib/hardphones/${vendor}-provisioning.mjs`]=`export const configure${label}Provisioning=()=>{throw Error('Unexpected device write');};export const verify${label}Provisioning=configure${label}Provisioning;`;
  const result=await build({entryPoints:[root+entry],bundle:true,write:false,platform:'node',format:'cjs',packages:'external',alias:{'@':root},plugins:[{name:'controlled-boundaries',setup(b){
    b.onResolve({filter:/.*/},args=>Object.hasOwn(mocks,args.path)?{path:args.path,namespace:'fixture'}:undefined);
    b.onLoad({filter:/.*/,namespace:'fixture'},args=>({contents:mocks[args.path]}));
  }}]});
  const loaded={exports:{}};
  vm.runInNewContext(result.outputFiles[0].text,{module:loaded,exports:loaded.exports,require,fixture,Response,Request,URL,Buffer,process,console});
  return loaded.exports;
}
before(async()=>{
  fixture.db=await prepareAcdTestPool('cc_bootstrap_api_test');
  await fixture.db.query(`DROP TABLE IF EXISTS hp_device_enrollments,hp_phones,cc_phone_stations,cc_extension_assignments CASCADE;
    CREATE TABLE hp_phones(id uuid PRIMARY KEY,mac text,vendor text,model text,phone_name text,label text,assigned_phone_number_id text,
      assigned_phone_number text,sip_username text,sip_password text,admin_password text,settings jsonb,provisioning_state text,last_seen_at timestamptz,last_user_agent text);
    CREATE TABLE cc_phone_stations(id uuid,phone_id uuid);
    CREATE TABLE cc_extension_assignments(number text,station_id uuid,target_type text);`);
  process.env.HARDPHONE_PROVISIONING_SECRET='controlled-bootstrap-api-secret-at-least-32-characters';
  process.env.HARDPHONE_PROVISIONING_BASE_URL='https://cc.example.test';
  admin=await route('app/api/admin/phones-provisioning/phones/[id]/provision/route.js');
  download=await route('app/api/provisioning/[filename]/route.js');
});
after(async()=>{await fixture.db?.end();});
function post(id,operation='bootstrap') {return admin.POST(new Request('https://cc.example.test/api/admin/provision',{method:'POST',body:JSON.stringify({operation}),headers:{'Content-Type':'application/json'}}),{params:Promise.resolve({id})});}
for (const [vendor,model] of [['yealink','T22P'],['yealink','T46U'],['audiocodes','420HD'],['audiocodes','440HD'],['audiocodes','445HD'],['polycom','VVX 300']]) test(`${vendor} ${model}: existing phone enrollment, authenticated download and retry preserve SIP credentials`,async()=>{
  const id=randomUUID(),mac=id.replaceAll('-','').slice(0,12);
  await fixture.db.query(`INSERT INTO hp_phones(id,mac,vendor,model,sip_username,sip_password,settings,provisioning_state)
    VALUES($1,$2,$3,$4,'unchanged-user','unchanged-password','{}','provisioned')`,[id,mac,vendor,model]);
  const filename=vendor==='polycom'?`${mac}-reg.cfg`:`${mac}.cfg`;
  const get=authorization=>download.GET(new Request(`https://cc.example.test/api/provisioning/${filename}`,{headers:authorization?{authorization}:{}}),{params:Promise.resolve({filename})});
  assert.equal((await get()).status,401);
  fixture.allowed=false;assert.equal((await post(id)).status,403);fixture.allowed=true;
  const bootstrap=await post(id);assert.equal(bootstrap.status,200);assert.equal(bootstrap.headers.get('cache-control'),'no-store');
  const body=await bootstrap.text();assert.ok(!body.includes('unchanged-password'));
  const password=body.match(/[a-f0-9]{32}/)?.[0];assert.ok(password);
  const authorization=`Basic ${Buffer.from(`${mac}:${password}`).toString('base64')}`;
  assert.equal((await get()).status,401);
  assert.equal((await get('Basic '+Buffer.from(`${mac}:wrong`).toString('base64'))).status,401);
  const served=await get(authorization);assert.equal(served.status,200);assert.ok((await served.text()).includes('unchanged-user'));
  assert.equal(await (await post(id)).text(),body,'Downloading bootstrap again must not rotate credentials');
  const stored=(await fixture.db.query('SELECT * FROM hp_phones WHERE id=$1',[id])).rows[0];assert.equal(stored.sip_password,'unchanged-password');assert.equal(stored.provisioning_state,'provisioned');
  const status=await admin.GET(new Request('https://cc.example.test/status'),{params:Promise.resolve({id})});
  const state=await status.json();assert.equal(state.enrolled,true);assert.ok(state.downloadedAt);
  if(['T46U','445HD'].includes(model)) for(const operation of ['configure','verify']) assert.equal((await post(id,operation)).status,409);
  await fixture.db.query("UPDATE hp_phones SET provisioning_state='disabled' WHERE id=$1",[id]);
  assert.equal((await post(id)).status,409);assert.equal((await get(authorization)).status,404);
});
