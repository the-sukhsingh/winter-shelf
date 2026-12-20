import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { detectCurrentLocation, getCurrentCoordinates, locationFromGeocoder } from './geolocation';

const data = { principalSubdivision: ' Maharashtra ', city: 'Mumbai', locality: 'Andheri', latitude: 19.1, longitude: 72.8, postcode: '000000', lookupSource: 'reverseGeocoding' };
const position = { coords: { latitude: 19.1, longitude: 72.8 } } as GeolocationPosition;
const success = (callback: PositionCallback) => callback(position);
let getPosition: ReturnType<typeof vi.fn>;
let network: ReturnType<typeof vi.fn>;
beforeEach(() => {
  getPosition = vi.fn(success);
  network = vi.fn().mockResolvedValue({ ok: true, json: async () => data });
  vi.stubGlobal('isSecureContext', true);
  vi.stubGlobal('navigator', { geolocation: { getCurrentPosition: getPosition } });
  vi.stubGlobal('fetch', network);
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('consented browser location', () => {
  it('keeps Near me coordinates local without contacting a reverse geocoder', async () => {
    expect(await getCurrentCoordinates(new AbortController().signal)).toEqual({lat:19.1,lon:72.8});
    expect(getPosition.mock.calls[0][2].enableHighAccuracy).toBe(true);
    expect(network).not.toHaveBeenCalled();
  });
  it('requests a fresh position and returns only editable place labels', async () => {
    const location = await detectCurrentLocation(new AbortController().signal);
    expect(location).toEqual({ state: 'Maharashtra', city: 'Mumbai', area: 'Andheri' });
    expect(getPosition.mock.calls[0][2]).toEqual({ enableHighAccuracy: false, maximumAge: 0, timeout: 12000 });
    expect(network).toHaveBeenCalledTimes(1);
    const [url, options] = network.mock.calls[0];
    expect(new URL(url).origin).toBe('https://api.bigdatacloud.net');
    expect(new URL(url).searchParams.get('latitude')).toBe('19.1');
    expect(options).toMatchObject({ credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store' });
    expect(location).not.toHaveProperty('latitude'); expect(location).not.toHaveProperty('postcode');
  });
  it.each([[1, /denied/], [2, /could not determine/], [3, /timed out/]])('keeps manual fallback on geolocation error %s without contacting the provider', async (code, message) => {
    getPosition.mockImplementation((_success, error) => error({ code }));
    await expect(detectCurrentLocation(new AbortController().signal)).rejects.toThrow(message);
    expect(network).not.toHaveBeenCalled();
  });
  it('supports browsers without geolocation or a secure context', async () => {
    vi.stubGlobal('isSecureContext', false);
    await expect(detectCurrentLocation(new AbortController().signal)).rejects.toThrow(/HTTPS.*manually/);
    vi.stubGlobal('isSecureContext', true); vi.stubGlobal('navigator', {});
    await expect(detectCurrentLocation(new AbortController().signal)).rejects.toThrow(/does not support.*manually/);
    expect(network).not.toHaveBeenCalled();
  });
  it('bounds a browser that never settles the permission prompt', async () => {
    vi.useFakeTimers(); getPosition.mockImplementation(() => {});
    const result = expect(detectCurrentLocation(new AbortController().signal)).rejects.toThrow(/timed out.*manually/);
    await vi.advanceTimersByTimeAsync(25000); await result;
    expect(network).not.toHaveBeenCalled();
  });
  it('cancels a pending location prompt and ignores a late GPS callback', async () => {
    let callback!: PositionCallback;
    getPosition.mockImplementation(resolve => { callback = resolve; });
    const controller = new AbortController();
    const result = expect(detectCurrentLocation(controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
    controller.abort(); callback(position); await result;
    expect(network).not.toHaveBeenCalled();
  });
  it('does not query location when already cancelled', async () => {
    const controller = new AbortController(); controller.abort();
    await expect(detectCurrentLocation(controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(getPosition).not.toHaveBeenCalled();
  });
  it('cancels an in-flight reverse lookup when the user switches to manual entry', async () => {
    const controller = new AbortController();
    network.mockImplementation((_url, options) => new Promise((_resolve, reject) => options.signal.addEventListener('abort', () => reject(new DOMException('Cancelled', 'AbortError')))));
    const result = expect(detectCurrentLocation(controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
    await vi.waitFor(() => expect(network).toHaveBeenCalled());
    controller.abort(); await result;
  });
  it('bounds a slow reverse lookup with a manual fallback', async () => {
    vi.useFakeTimers();
    network.mockImplementation((_url, options) => new Promise((_resolve, reject) => options.signal.addEventListener('abort', () => reject(new DOMException('Timed out', 'AbortError')))));
    const result = expect(detectCurrentLocation(new AbortController().signal)).rejects.toThrow(/look up your city.*manually/);
    await vi.advanceTimersByTimeAsync(10000); await result;
  });
  it.each([false, true])('handles provider failures without exposing its response (HTTP ok: %s)', async ok => {
    network.mockResolvedValue({ ok, json: async () => { throw new Error('Private provider diagnostics'); } });
    await expect(detectCurrentLocation(new AbortController().signal)).rejects.toThrow('Could not look up your city right now.');
  });
  it('does not send invalid coordinates', async () => {
    getPosition.mockImplementation(resolve => resolve({ coords: { latitude: NaN, longitude: 1 } }));
    await expect(detectCurrentLocation(new AbortController().signal)).rejects.toThrow(/invalid location/);
    expect(network).not.toHaveBeenCalled();
  });
});

describe('geocoder locality labels', () => {
  it('supports towns and villages and avoids duplicating the city as the area', () => {
    expect(locationFromGeocoder({ principalSubdivision: 'State', locality: 'Village' })).toEqual({ state: 'State', city: 'Village', area: undefined });
    expect(locationFromGeocoder({ ...data, locality: ' MUMBAI ' }).area).toBeUndefined();
  });
  it.each([null, {}, { ...data, principalSubdivision: '' }, { ...data, city: '', locality: '' }, { ...data, lookupSource: 'ipGeolocation' }, { ...data, city: 'x'.repeat(101) }])('rejects incomplete or IP-based guesses', value => {
    expect(() => locationFromGeocoder(value)).toThrow(/manually/);
  });
});
