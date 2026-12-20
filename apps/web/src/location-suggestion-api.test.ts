import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
import { getLocationSuggestions, selectLocationSuggestion } from './location-suggestion-api';
import { locationQueryReady, suggestionScopeKey } from '../../../shared/location-suggestions';
const scope = { state: 'Maharashtra', city: 'Mumbai' };
const network = vi.fn();
beforeEach(() => { vi.stubEnv('VITE_API_URL', 'https://api.example.test'); network.mockReset(); vi.stubGlobal('fetch', network); });
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
describe('manual location autocomplete', () => {
  it('waits for meaningful text and selected parents without making requests', async () => {
    expect(await getLocationSuggestions('state', 'M', {}, new AbortController().signal)).toEqual([]);
    expect(await getLocationSuggestions('city', 'Mu', {}, new AbortController().signal)).toEqual([]);
    expect(await getLocationSuggestions('area', 'An', { state: 'Maharashtra' }, new AbortController().signal)).toEqual([]);
    expect(network).not.toHaveBeenCalled();
  });
  it('separates query results by state and city to prevent stale-scope reuse', () => {
    expect(locationQueryReady('area', 'An', scope)).toBe(true);
    expect(suggestionScopeKey('area', 'An', scope)).not.toBe(suggestionScopeKey('area', 'An', { ...scope, city: 'Pune' }));
    expect(suggestionScopeKey('city', 'Mu', scope)).not.toBe(suggestionScopeKey('city', 'Mu', { ...scope, state: 'Punjab' }));
  });
  it('sends only the place query and required parent labels to the app endpoint', async () => {
    network.mockResolvedValue({ ok: true, json: async () => ({ suggestions: [{ id: 'one', value: 'Andheri', label: 'Andheri, Mumbai, Maharashtra, India' }] }) });
    expect(await getLocationSuggestions('area', ' An ', scope, new AbortController().signal)).toHaveLength(1);
    const [url, options] = network.mock.calls[0];
    expect(new URL(url).searchParams.get('q')).toBe('An'); expect(new URL(url).searchParams.get('city')).toBe('Mumbai');
    expect(options.credentials).toBe('omit'); expect(options.headers).toBeUndefined();
  });
  it('resolves a chosen suggestion before providing a value to the form', async () => {
    network.mockResolvedValue({ ok: true, json: async () => ({ value: 'Andheri West' }) });
    expect(await selectLocationSuggestion('area', 'chosen', scope, new AbortController().signal)).toBe('Andheri West');
    expect(JSON.parse(network.mock.calls[0][1].body)).toEqual({ field: 'area', id: 'chosen', ...scope });
  });
  it.each([false, true])('preserves the manual path on failed or malformed responses (HTTP ok: %s)', async ok => {
    network.mockResolvedValue({ ok, json: async () => ({ suggestions: [{ id: 'broken' }] }) });
    await expect(getLocationSuggestions('state', 'Ma', {}, new AbortController().signal)).rejects.toThrow(/manually/);
  });
  it('aborts an old query rather than turning it into a visible failure', async () => {
    network.mockImplementation((_url, options) => new Promise((_resolve, reject) => options.signal.addEventListener('abort', () => reject(new DOMException('Cancelled', 'AbortError')))));
    const controller = new AbortController();
    const result = expect(getLocationSuggestions('city', 'Mu', scope, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
    controller.abort(); await result;
  });
});
