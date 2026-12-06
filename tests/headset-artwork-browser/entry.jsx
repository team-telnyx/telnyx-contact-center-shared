import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { HeadsetArtwork } from '../../components/headsets/HeadsetArtwork';
import { HEADSET_DEVICE_CATALOG } from '../../lib/headsets/headset-device-catalog';

function ArtworkFixture() {
  const [vendor, setVendor] = useState('epos');
  return <main className="mx-auto max-w-6xl p-6 text-foreground" style={{ fontFamily: 'Arial, sans-serif' }}>
    <h1 className="mb-4 text-2xl font-semibold">Headset artwork</h1>
    <label htmlFor="vendor">Vendor</label>
    <select id="vendor" className="mb-5 block rounded-md border bg-background p-2" value={vendor} onChange={event => setVendor(event.target.value)}>
      {['epos', 'jabra', 'poly'].map(key => <option key={key} value={key}>{key}</option>)}
    </select>
    <section className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-6" data-testid="gallery">
      {HEADSET_DEVICE_CATALOG.filter(entry => entry.vendor === vendor).map(entry => <article key={entry.id} data-entry={entry.id} className="rounded-xl border bg-card p-3 text-center">
        <HeadsetArtwork device={{ vendor, model: entry.name }} className="mx-auto size-28" />
        <div className="mt-2 text-sm">{entry.name}</div>
      </article>)}
    </section>
    <section data-testid="unknown" className="mt-5"><HeadsetArtwork device={{ vendor, model: 'Unknown headset' }} className="size-20" />Unknown headset</section>
  </main>;
}
createRoot(document.getElementById('root')).render(<ArtworkFixture />);
