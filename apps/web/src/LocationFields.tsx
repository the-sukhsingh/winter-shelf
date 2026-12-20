import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { LocateFixed, LoaderCircle } from 'lucide-react';
import { locationLabel, type ShelfLocation, type BrowseLocation } from '../../../shared/location-rules';
import { LocationAutocomplete } from './LocationAutocomplete';
import { samePlace } from '../../../shared/location-suggestions';
import { detectCurrentLocation } from './geolocation';

function LocationInputs({ initial, cityRequired }: { initial?: BrowseLocation; cityRequired: boolean }) {
  const [values, setValues] = useState({ state: initial?.state ?? '', city: initial?.city ?? '', area: initial?.area ?? '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const request = useRef<AbortController | null>(null);
  const descriptionId = useId();
  useEffect(() => () => { request.current?.abort(); request.current = null; }, []);
  function cancel() { request.current?.abort(); request.current = null; setBusy(false); }
  function edit(field: 'state' | 'city' | 'area', value: string) {
    // Manual edits win over a slow GPS or lookup response.
    cancel(); setError(''); setNotice(''); setValues(previous => ({ ...previous, [field]: value, ...(field === 'state' && !samePlace(previous.state, value) ? {city:'',area:''} : field === 'city' && !samePlace(previous.city, value) ? {area:''} : {}) }));
  }
  async function detect() {
    if (request.current) return;
    const controller = new AbortController(); request.current = controller;
    setBusy(true); setError(''); setNotice('');
    try {
      const location = await detectCurrentLocation(controller.signal);
      if (controller.signal.aborted) return;
      setValues({ state: location.state, city: location.city, area: location.area ?? '' });
      setNotice('Location found. Check or edit the fields, then save or browse.');
    } catch (error) {
      if (!controller.signal.aborted) setError(error instanceof Error ? error.message : 'Could not detect your location. Enter it manually below.');
    } finally { if (request.current === controller) { request.current = null; setBusy(false); } }
  }
  return <>
    <div className="location-detection">
      <div className="location-detection-actions"><button type="button" className="secondary" disabled={busy} aria-describedby={descriptionId} onClick={() => void detect()}>{busy ? <LoaderCircle size={16} className="spin" aria-hidden="true"/> : <LocateFixed size={16} aria-hidden="true"/>}{busy ? 'Finding your location...' : 'Use my location'}</button>{busy && <button type="button" className="text-button" onClick={() => { cancel(); setNotice('Location detection cancelled. You can enter your location below.'); }}>Cancel detection</button>}</div>
      <small id={descriptionId}>Optional. With your permission, your browser sends coordinates to <a href="https://www.bigdatacloud.com/privacy-and-cookie-policy" target="_blank" rel="noreferrer">BigDataCloud</a> to find your city and area. Winter Shelf does not save your device coordinates.</small>
      <p className="location-detection-status" role="status">{busy ? 'Waiting for location access or looking up your city. You can cancel or type below.' : notice}</p>
      {error && <p className="error" role="alert">{error}</p>}
    </div>
    <div className="location-inputs">
      <LocationAutocomplete field="state" value={values.state} scope={values} required placeholder="e.g. Maharashtra" change={value => edit('state', value)}/>
      <LocationAutocomplete field="city" value={values.city} scope={values} required={cityRequired} placeholder={cityRequired ? 'e.g. Mumbai' : 'All cities in this state'} change={value => edit('city', value)}/>
      <LocationAutocomplete field="area" value={values.area} scope={values} placeholder={cityRequired ? 'e.g. Andheri' : 'All areas in this city'} change={value => edit('area', value)}/>

    </div>
    <small className="location-suggestion-credit">Suggestions cover India and are provided by Amazon Location Service. You can also type a location manually.</small>
  </>;
}
export function LocationFields({ location }: { location?: ShelfLocation }) {
  return <fieldset className="location-fields"><legend>Location</legend><LocationInputs initial={location} cityRequired/><small>You can always enter or edit these fields manually. Use local place names, not a home address.</small></fieldset>;
}
export function formLocation(data: FormData): ShelfLocation {
  return { state: String(data.get('state') ?? '').trim(), city: String(data.get('city') ?? '').trim(), area: String(data.get('area') ?? '').trim() || undefined };
}
export function LocationBrowser({ scope, apply, nearbyActive = false }: { scope?: BrowseLocation; apply: (scope: BrowseLocation) => void; nearbyActive?: boolean }) {
  const [error, setError] = useState('');
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); const location = formLocation(new FormData(event.currentTarget));
    if (location.area && !location.city) { setError('Choose a city before an area.'); return; }
    setError(''); apply({ ...location, city: location.city || undefined });
  }
  return <form className="location-browser stack" onSubmit={submit}><div><strong>Find your local shelf</strong><p className="muted">{nearbyActive ? 'Near me is active. Apply these fields to switch to place-based browsing.' : scope ? `Browsing ${locationLabel({ ...scope, city: scope.city ?? '' })}` : 'Choose a state to start browsing.'} Leave city blank to browse the whole state.</p></div><LocationInputs initial={scope} cityRequired={false}/><button className="secondary location-apply">Browse this location</button>{error && <p className="error" role="alert">{error}</p>}</form>;
}
