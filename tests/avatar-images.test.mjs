import { test } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { avatarImageFrame } from '../lib/ai/avatar-images.mjs';
import { currentWidgetAvatar, telnyxAvatarSettings } from '../lib/ai/telnyx-avatar.mjs';
const frame = url => ({ type: 'conversation.item.create', item: { type: 'message', role: 'user', content: [{ type: 'input_image', image_url: url }] } });
test('avatar images are decoded, resized, re-encoded and stamped by the server', async () => {
 const png = await sharp({create:{width:2000,height:1000,channels:3,background:'#0062e3'}}).png().toBuffer();
 const input=frame('data:image/png;base64,'+png.toString('base64'));
 input.item.buffer=false;input.item.captured_at='forged';input.item.other='discard';
 const result=await avatarImageFrame(input);
 const metadata=await sharp(Buffer.from(result.item.content[0].image_url.split(',')[1],'base64')).metadata();
 assert.equal(metadata.format,'jpeg');assert.equal(metadata.width,1536);assert.equal(metadata.height,768);
 assert.equal(result.item.buffer,true);assert.notEqual(result.item.captured_at,'forged');assert.equal(result.item.other,undefined);
});
test('avatar images reject external URLs, invalid bytes, extra content, forged roles and large frames',async()=>{
 const png=await sharp({create:{width:4,height:4,channels:3,background:'#fff'}}).png().toBuffer();
 const good=frame('data:image/png;base64,'+png.toString('base64'));
 const badRole=structuredClone(good);badRole.item.role='system';
 const extra=structuredClone(good);extra.item.content.push({type:'input_text',text:'injected'});
 for(const bad of [frame('https://example.com/x.png'),frame('data:image/svg+xml;base64,AAAA'),frame('data:image/png;base64,AAAA'),frame('data:image/png;base64,'+'A'.repeat(900001)),badRole,extra]) await assert.rejects(avatarImageFrame(bad));
});
test('bootstrap hides a disabled or changed native assistant avatar',async()=>{
 const voice={assistantId:'test',avatar:{enabled:true,provider:'telnyx',avatarId:'avery',backgroundId:'studio',avatarModel:'foxtrot-1'}};
 const assistant={voice_settings:{voice:'Telnyx.Ultra.test'},avatar_settings:telnyxAvatarSettings(voice.avatar)};
 assert.equal((await currentWidgetAvatar(voice,async()=>assistant)).enabled,true);
 assert.equal((await currentWidgetAvatar(voice,async()=>({...assistant,avatar_settings:null}))).enabled,false);
 assert.equal((await currentWidgetAvatar(voice,async()=>{throw Error('unavailable')})).enabled,false);
});

test('relay acknowledges the decoded frame before accepting the question and enforces the published capability', async t => {
 const {once,EventEmitter}=await import('node:events');const {default:http}=await import('node:http');const {WebSocket}=await import('ws');
 const {createTelnyxAvatarRelay}=await import('../lib/ai/telnyx-avatar-relay.mjs');
 const avatar={enabled:true,provider:'telnyx',avatarId:'avery',backgroundId:'studio',avatarModel:'foxtrot-1'};
 const config={channels:{voice:{enabled:true,assistantId:'trusted',avatar},messaging:{aiImages:true}}};
 const row={id:'session',public_id:'widget',assistant_id:'trusted',runtime_kind:'ai_voice',runtime_state:'starting',widget_enabled:true,config,current_config:config,context:{}};
 const forwarded=[];
 const relay=createTelnyxAvatarRelay({pool:()=>({query:async()=>({rowCount:1})}),apiKey:()=> 'test',readSession:async()=>row,
  request:async()=>({voice_settings:{voice:'Telnyx.Ultra.test'},avatar_settings:telnyxAvatarSettings(avatar),tools:[{type:'vision'}]}),
  openUpstream:()=>{const s=new EventEmitter();s.readyState=WebSocket.OPEN;s.bufferedAmount=0;s.send=data=>forwarded.push(JSON.parse(data));s.close=()=>{};s.terminate=()=>{};setImmediate(()=>{s.emit('open');s.emit('message',JSON.stringify({type:'session.created',session:{conversation_id:'trusted-conversation'}}))});return s;}});
 const server=http.createServer();server.on('upgrade',(req,socket,head)=>relay.upgrade(req,socket,head));await new Promise(r=>server.listen(0,'127.0.0.1',r));
 const clients=[];t.after(async()=>{clients.forEach(c=>c.terminate());await relay.close();await new Promise(r=>server.close(r));});
 const connect=async()=>{const c=new WebSocket(`ws://127.0.0.1:${server.address().port}`);clients.push(c);await once(c,'open');const ready=once(c,'message');c.send(JSON.stringify({type:'widget.authenticate',publicId:'widget',token:'test'}));await ready;return c;};
 const png=await sharp({create:{width:32,height:32,channels:3,background:'#fff'}}).png().toBuffer();
 const c=await connect();const accepted=once(c,'message');c.send(JSON.stringify(frame('data:image/png;base64,'+png.toString('base64'))));assert.equal(JSON.parse((await accepted)[0]).type,'widget.image.accepted');
 assert.equal(forwarded.at(-1).item.content[0].type,'input_image');assert.equal(forwarded.at(-1).item.buffer,true);
 c.send(JSON.stringify({type:'conversation.item.create',item:{type:'message',role:'user',content:[{type:'input_text',text:'Read the boarding pass'}]}}));
 await new Promise(r=>setTimeout(r,10));assert.equal(forwarded.at(-1).item.content[0].text,'Read the boarding pass');
 const rejected=once(c,'message');c.send(JSON.stringify(frame('data:image/png;base64,AAAA')));assert.equal(JSON.parse((await rejected)[0]).type,'widget.image.rejected');assert.equal(c.readyState,WebSocket.OPEN);
 row.current_config=structuredClone(row.config);row.current_config.channels.messaging.aiImages=false;const disabled=await connect();const closed=once(disabled,'close');disabled.send(JSON.stringify(frame('data:image/png;base64,'+png.toString('base64'))));assert.equal((await closed)[0],1008);
});
