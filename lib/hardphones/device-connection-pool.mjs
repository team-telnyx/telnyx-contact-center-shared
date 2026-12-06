import { createDeviceTlsAgent } from './device-web.mjs';

// Reuse only an authenticated TLS channel to the same IP/port/certificate.
// Idle and total lifetimes are bounded; errors evict the channel. This pool
// never retries requests, especially mutations with an uncertain outcome.
export function createDeviceConnectionPool({idleMs=10000,maxAgeMs=60000,maxEntries=32}={}) {
  const entries=new Map();
  function remove(key,entry){
    if(entries.get(key)===entry)entries.delete(key);
    clearTimeout(entry.timer);entry.agent.destroy();
  }
  function acquire({host,port=443,fingerprint}){
    if(!fingerprint)throw Error('certificate_required');
    const key=JSON.stringify([host,port,fingerprint.toUpperCase()]);
    let entry=entries.get(key);
    if(entry&&!entry.active&&Date.now()-entry.bornAt>=maxAgeMs){remove(key,entry);entry=null;}
    if(!entry){
      // Certificate rotation cannot reuse an older idle channel for this host.
      for(const [oldKey,old] of entries)if(!old.active&&(old.host===host&&old.port===port||entries.size>=maxEntries))remove(oldKey,old);
      entry={agent:createDeviceTlsAgent({host,port,fingerprint,keepAlive:true}),host,port,bornAt:Date.now(),active:0};
      if(entries.size<maxEntries)entries.set(key,entry);
    }
    clearTimeout(entry.timer);entry.active++;
    let released=false;
    return {agent:entry.agent,release(error=false){
      if(released)return;released=true;entry.active--;
      if(error||entries.get(key)!==entry||Date.now()-entry.bornAt>=maxAgeMs){if(!entry.active||error)remove(key,entry);return;}
      if(!entry.active){entry.timer=setTimeout(()=>remove(key,entry),idleMs);entry.timer.unref?.();}
    }};
  }
  return {acquire,close(){for(const [key,entry] of entries)remove(key,entry);}};
}
