import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import PhoneModelSelect from '../../components/telephony/PhoneModelSelect';
import StationArtwork from '../../components/telephony/StationArtwork';
import { VENDOR_MODELS } from '../../lib/hardphones/model-catalog.mjs';

function ArtworkFixture() {
  const [vendor, setVendor] = useState('polycom');
  const [model, setModel] = useState('');
  return <main className="mx-auto max-w-6xl p-6 text-foreground" style={{ fontFamily: 'Arial, sans-serif' }}>
    <h1 className="mb-4 text-2xl font-semibold">Phone model artwork</h1>
    <section className="mb-6 grid gap-6 rounded-xl border bg-card p-5 sm:grid-cols-2" data-testid="picker">
      <div>
        <label htmlFor="vendor">Vendor</label>
        <select id="vendor" className="mb-5 block w-full rounded-md border bg-background p-2" value={vendor}
          onChange={event => { setVendor(event.target.value); setModel(''); }}>
          {Object.keys(VENDOR_MODELS).map(key => <option key={key} value={key}>{key}</option>)}
        </select>
        <label htmlFor="model">Model</label>
        <PhoneModelSelect id="model" label="Model" vendor={vendor} value={model} onValueChange={setModel} placeholder="Select model" />
        <output data-testid="selection" className="mt-3 block">{model || 'No model selected'}</output>
      </div>
      <div data-testid="preview">
        <StationArtwork station={{ vendor, model, kind: 'deskphone' }} size="preview" className="h-52 w-full" />
      </div>
    </section>
    <section className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-6" data-testid="gallery">
      {VENDOR_MODELS[vendor].map(name => <article key={`${vendor}-${name}`} className="rounded-xl border bg-card p-3 text-center">
        <StationArtwork station={{ vendor, model: name, kind: 'deskphone' }} className="mx-auto size-36" />
        <div className="mt-2 text-sm">{name}</div>
      </article>)}
    </section>
  </main>;
}
createRoot(document.getElementById('root')).render(<ArtworkFixture />);
