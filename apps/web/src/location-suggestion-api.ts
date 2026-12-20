import { locationQueryReady, type LocationField, type LocationScope, type LocationSuggestion } from '../../../shared/location-suggestions';

const unavailable = 'Suggestions are temporarily unavailable. You can still enter your location manually.';
async function lookup(path: string, signal: AbortSignal, body?: unknown): Promise<unknown> {
  const api = import.meta.env.VITE_API_URL;
  if (!api) throw new Error(unavailable);
  const controller = new AbortController(); const cancel = () => controller.abort();
  signal.addEventListener('abort', cancel, { once: true }); if (signal.aborted) cancel();
  const timer = setTimeout(cancel, 10000);
  try {
    const result = await fetch(`${api.replace(/\/$/, '')}/locations/${path}`, { method: body ? 'POST' : 'GET', credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store', signal: controller.signal, ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}) });
    if (!result.ok) throw new Error(unavailable);
    return await result.json();
  } catch { if (signal.aborted) throw new DOMException('Cancelled', 'AbortError'); throw new Error(unavailable); }
  finally { clearTimeout(timer); signal.removeEventListener('abort', cancel); }
}
export async function getLocationSuggestions(field: LocationField, q: string, scope: LocationScope, signal: AbortSignal): Promise<LocationSuggestion[]> {
  if (!locationQueryReady(field, q, scope)) return [];
  const params = new URLSearchParams({ field, q: q.trim() });
  if (field !== 'state') params.set('state', scope.state!.trim());
  if (field === 'area') params.set('city', scope.city!.trim());
  const data = await lookup(`suggestions?${params}`, signal) as { suggestions?: unknown };
  if (!Array.isArray(data?.suggestions) || data.suggestions.some(row => !row || typeof row.id !== 'string' || typeof row.value !== 'string' || typeof row.label !== 'string')) throw new Error(unavailable);
  return data.suggestions.slice(0, 8);
}
export async function selectLocationSuggestion(field: LocationField, id: string, scope: LocationScope, signal: AbortSignal): Promise<string> {
  const data = await lookup('selection', signal, { field, id, ...(field !== 'state' ? { state: scope.state } : {}), ...(field === 'area' ? { city: scope.city } : {}) }) as { value?: unknown };
  if (typeof data?.value !== 'string' || !data.value.trim() || data.value.length > (field === 'state' ? 80 : 100)) throw new Error(unavailable);
  return data.value;
}
