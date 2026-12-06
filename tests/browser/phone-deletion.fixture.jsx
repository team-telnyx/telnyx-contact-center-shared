import React from 'react';
import { createRoot } from 'react-dom/client';
import PhonesPage from '../../app/(portal)/admin/phones-provisioning/page';
import { Toaster } from '../../components/ToastNotify';
const phone = { id: 'controlled-phone', mac: '020000000001', vendor: 'yealink', model: 'T46U', phone_name: 'Deletion test phone', extension: '1100', provisioning_state: 'pending', settings: {} };
let fail = true, phones = [phone];
window.fetch = async (input, options = {}) => {
  const url = new URL(input, location.href);
  if (options.method === 'DELETE') {
    if (fail) return Response.json({ error: 'Telnyx denied permission to delete the credentials. The phone was kept. Contact your administrator.' }, { status: 502 });
    phones = []; return Response.json({ ok: true, credentialDeleted: true });
  }
  if (url.pathname.endsWith('/phones')) return Response.json({ phones, config: { phoneAdminPasswordConfigured: true, outboundVoiceProfileConfigured: true } });
  if (url.pathname === '/api/admin/extensions') return Response.json({ current: '1100', pool: { name: 'Test', start_number: 1100, end_number: 1199 }, numbers: ['1100'] });
  if (url.pathname.endsWith('/provision')) return Response.json({ enrolled: false });
  return Response.json({ items: [], bridges: [], events: [], total: 0 });
};
createRoot(document.getElementById('root')).render(<><div className="border-b p-2"><button onClick={() => { fail = false; }}>Test: allow next deletion</button></div><PhonesPage /><Toaster /></>);
