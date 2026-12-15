/** Resolve exactly the original AI call on the selected account, never the latest call. */
export async function fetchConversationByCallControlId(callControlId, useDemoApiKey = false, request = fetch) {
  if (!callControlId) return {ok:false,conversation:null,status:400};
  const params = new URLSearchParams({'metadata->call_control_id':`eq.${callControlId}`, pageSize:'1', order:'created_at.desc'});
  if (useDemoApiKey) params.set('useDemoApiKey','true');
  try {
    const response=await request(`/api/ai/conversations?${params}`,{cache:'no-store'});
    const data=await response.json();
    const conversation=response.ok && data?.ok && Array.isArray(data.items)
      ? data.items.find(item=>item?.metadata?.call_control_id===callControlId) : null;
    return {ok:!!conversation,conversation:conversation||null,status:response.status};
  } catch { return {ok:false,conversation:null,status:0}; }
}

// History is a privileged fallback for older interactions without an AI leg ID.
export function historySessionForAiLookup({ canReadHistory, aiCallId, direction, sessionId }) {
  if (!canReadHistory || aiCallId || !sessionId) return null;
  return ["incoming", "inbound"].includes(String(direction).toLowerCase()) ? sessionId : null;
}
