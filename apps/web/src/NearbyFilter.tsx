import { useEffect, useRef, useState } from 'react';
import { LocateFixed, LoaderCircle } from 'lucide-react';
import { getCurrentCoordinates } from './geolocation';
import { nearbyCells, nearbyRadii, type NearbyRadius, type NearbySearch } from '../../../shared/nearby-rules';

export function NearbyFilter({ value, change, canSearch, signIn }: { value?: NearbySearch; change: (value?: NearbySearch) => void; canSearch: boolean; signIn: () => void }) {
  const [radius, setRadius] = useState<NearbyRadius>(value?.radiusKm ?? 10);
  const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  const request = useRef<AbortController | null>(null); const radiusRef = useRef(radius); radiusRef.current = radius;
  useEffect(() => () => { request.current?.abort(); request.current = null; }, []);
  function cancel() { request.current?.abort(); request.current = null; setBusy(false); }
  async function locate() {
    if (!canSearch) { signIn(); return; }
    if (request.current) return;
    const controller = new AbortController(); request.current = controller; setBusy(true); setError('');
    try {
      const center = await getCurrentCoordinates(controller.signal);
      if (controller.signal.aborted) return;
      nearbyCells(center, radiusRef.current); // Check coverage before activating the filter.
      change({ center, radiusKm: radiusRef.current });
    } catch (error) { if (!controller.signal.aborted) setError(error instanceof Error ? error.message : 'Could not get your location. You can browse by city instead.'); }
    finally { if (request.current === controller) { request.current = null; setBusy(false); } }
  }
  return <section className="nearby-filter stack" aria-label="Near me filter">
    <div><h2>Near me</h2><p className="muted">Find books within 5, 10 or 25 km of your current location.</p></div>
    <div className="nearby-controls"><div className="nearby-radii" role="group" aria-label="Nearby distance">{nearbyRadii.map(km => <button type="button" key={km} className={(value?.radiusKm ?? radius) === km ? 'secondary selected' : 'secondary'} aria-pressed={(value?.radiusKm ?? radius) === km} onClick={() => { setRadius(km); setError(''); if (value) { try {nearbyCells(value.center,km);change({...value,radiusKm:km});} catch(error) {setError(error instanceof Error ? error.message : 'Please browse by city instead.');} } }}>{km} km</button>)}</div>
      <button type="button" className="primary" disabled={busy} onClick={() => void locate()}>{busy ? <LoaderCircle size={16} className="spin"/> : <LocateFixed size={16}/>} {busy ? 'Finding nearby location...' : !canSearch ? 'Sign in to find nearby books' : value ? 'Update my location' : 'Find books near me'}</button>
      {busy && <button type="button" className="text-button" onClick={cancel}>Cancel nearby location</button>}
      {value && <button type="button" className="text-button" onClick={() => {cancel();setError('');change(undefined);}}>Clear near me</button>}
    </div>
    <p className="nearby-status" role="status">{busy ? 'Waiting for your browser location permission. You can cancel and browse by city.' : value ? `Showing books within ${value.radiusKm} km. Nearby search includes neighboring cities and states.` : 'Allow location when prompted to turn on this filter.'}</p>
    <small>Your precise location stays in this browser and is cleared when you clear this filter, sign out, or close the page. Distances are approximate straight-line distances from each listing’s area or city center. Books with unresolved locations are excluded. Applying a manual location switches off Near me.</small>
    {value?.center.accuracyMeters !== undefined && value.center.accuracyMeters > value.radiusKm * 1000 && <p className="muted">Your device reports location accuracy of about {Math.round(value.center.accuracyMeters / 1000)} km. Nearby results may be inaccurate; update your location or browse by city.</p>}
    {error && <p className="error" role="alert">{error}</p>}
  </section>;
}
