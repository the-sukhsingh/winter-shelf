import type { DevicePoint } from '../../../shared/nearby-rules';
import { locationPart, type ShelfLocation } from '../../../shared/location-rules';

const manual = 'You can enter your state, city, and area manually.';
const aborted = () => new DOMException('Location detection cancelled.', 'AbortError');

export function locationFromGeocoder(value: unknown): ShelfLocation {
  if (!value || typeof value !== 'object') throw new Error(`Could not identify this location. ${manual}`);
  const data = value as Record<string, unknown>;
  const text = (key: string) => typeof data[key] === 'string' ? data[key].trim() : '';
  if (data.lookupSource && data.lookupSource !== 'reverseGeocoding') throw new Error(`An accurate location could not be found. ${manual}`);
  const state = text('principalSubdivision');
  const locality = text('locality') || text('localityName');
  const city = text('city') || locality;
  const area = locality && locationPart(locality) !== locationPart(city) ? locality : undefined;
  if (!state || !city || state.length > 80 || city.length > 100 || (area && area.length > 100)) throw new Error(`Could not identify your state and city. ${manual}`);
  return { state, city, area };
}

function currentPosition(signal: AbortSignal, highAccuracy: boolean): Promise<GeolocationPosition> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (action: () => void) => {
      if (settled) return;
      settled = true; clearTimeout(timer); signal.removeEventListener('abort', cancel); action();
    };
    const cancel = () => finish(() => reject(aborted()));
    // Bound time spent on the permission prompt as well as obtaining a position.
    const timer = setTimeout(() => finish(() => reject(new Error(`Location detection timed out. ${manual}`))), 25000);
    signal.addEventListener('abort', cancel, { once: true });
    if (signal.aborted) { cancel(); return; }
    try {
      navigator.geolocation.getCurrentPosition(
        position => finish(() => resolve(position)),
        error => finish(() => reject(new Error(`${error.code === 1 ? 'Location permission was denied. Allow location in your browser settings to try again.' : error.code === 3 ? 'Location detection timed out.' : 'Your browser could not determine your location.'} ${manual}`))),
        { enableHighAccuracy: highAccuracy, maximumAge: 0, timeout: 12000 },
      );
    } catch { finish(() => reject(new Error(`Your browser could not request location access. ${manual}`))); }
  });
}

export async function getCurrentCoordinates(signal: AbortSignal, highAccuracy = true): Promise<DevicePoint> {
  if (signal.aborted) throw aborted();
  if (!globalThis.isSecureContext) throw new Error(`Location detection requires HTTPS. ${manual}`);
  if (!globalThis.navigator?.geolocation) throw new Error(`This browser does not support location detection. ${manual}`);
  const position = await currentPosition(signal, highAccuracy);
  if (signal.aborted) throw aborted();
  const { latitude, longitude, accuracy } = position.coords;
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) throw new Error(`Your browser returned an invalid location. ${manual}`);
  return {lat:latitude, lon:longitude, ...(Number.isFinite(accuracy) && accuracy >= 0 ? {accuracyMeters:accuracy} : {})};
}
export async function detectCurrentLocation(signal: AbortSignal): Promise<ShelfLocation> {
  const point = await getCurrentCoordinates(signal, false);
  const latitude = point.lat, longitude = point.lon;
  const controller = new AbortController();
  const cancel = () => controller.abort();
  signal.addEventListener('abort', cancel, { once: true });
  const timer = setTimeout(cancel, 10000);
  try {
    // Provider permits only live, consented coordinates sent directly by the device.
    // Coordinates never go to our AWS API, application storage, or analytics.
    const params = new URLSearchParams({ latitude: String(latitude), longitude: String(longitude), localityLanguage: 'en' });
    const response = await fetch(`https://api.bigdatacloud.net/data/reverse-geocode-client?${params}`, { signal: controller.signal, credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store' });
    if (!response.ok) throw new Error('Lookup failed');
    const data: unknown = await response.json();
    if (signal.aborted) throw aborted();
    return locationFromGeocoder(data);
  } catch (error) {
    if (signal.aborted) throw aborted();
    if (error instanceof Error && error.message.includes(manual)) throw error;
    throw new Error(`Could not look up your city right now. ${manual}`);
  } finally { clearTimeout(timer); signal.removeEventListener('abort', cancel); }
}
