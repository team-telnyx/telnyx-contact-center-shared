import { nativeActionAllowed, nativePhoneState } from './native-phone-state.mjs';

// One serialized observer per selected station. Notifications invalidate state;
// only authenticated command/status responses can change the toolbar.
export function createNativePhoneSync({ request, publish, onObservation, canRefresh, stateKnown }) {
  let alive=true, pending=null, busy=false, dirty=false, observation=null;
  function apply(result) {
    if(!alive)return;
    observation=result;publish({observation:result,loading:false,error:''});onObservation(result);
  }
  function refresh(afterAction=false) {
    if(pending)return pending;
    if(!alive||(busy&&!afterAction)||!canRefresh())return;
    dirty=false;
    pending=(async()=>{
      try { apply(await request('status')); }
      catch(error) { if(alive)publish({error:error.message,loading:false}); }
      finally {
        pending=null;
        if(dirty&&!busy&&alive)queueMicrotask(()=>refresh());
      }
    })();
    return pending;
  }
  function changed() {
    if(!alive)return;
    dirty=true;
    return refresh();
  }
  async function act({name,params={}}) {
    if(busy||!alive)return false;
    busy=true;publish({busy:true,error:''});
    let observed=false, failure;
    try {
      await pending;
      if(!alive)return false;
      const info=nativePhoneState(observation,{callStateKnown:stateKnown});
      if(!nativeActionAllowed(info,name))throw Error('This phone action is unavailable for the current call.');
      dirty=false;
      const result=await request(name,{...params,callRef:info.callRef});
      // Old bridges and acceptance-only drivers still use the status fallback.
      // In particular, {ok:true,call:null} alone is not evidence of an ended call.
      if(result.hasCallSnapshot===true&&result.callStateKnown!==false){apply(result);observed=true;}
      return true;
    } catch(error) { failure=error;throw error; }
    finally {
      if(!observed)await refresh(true);
      busy=false;
      if(alive){
        publish({busy:false,...(failure?{error:failure.message}:{})});
        // A handset event racing the response may be newer than that response.
        // Reconcile it without keeping the confirmed action button blocked.
        if(dirty)queueMicrotask(()=>refresh());
      }
    }
  }
  return {refresh,changed,act,stop(){alive=false;dirty=false;}};
}
