import { describe, it, expect, vi } from 'vitest';
import type { Address, GeoPlacesClient } from '@aws-sdk/client-geo-places';
import { suggestionSchema, selectionSchema, suggestionValue, suggestions, resolveSelection } from '../functions/location-suggestions.js';
const address: Address = { Country: { Code2: 'IN' }, Region: { Name: 'Maharashtra' }, Locality: 'Mumbai', District: 'Andheri West' };
const scope = { state: 'Maharashtra', city: 'Mumbai' };
const fake = (...values: unknown[]) => ({ send: vi.fn().mockImplementation(async () => values.shift()) });
const client = (db: ReturnType<typeof fake>) => db as unknown as Pick<GeoPlacesClient, 'send'>;
describe('scoped location suggestions', () => {
  it('requires parent locations, bounded queries and strict selection input', () => {
    expect(suggestionSchema.safeParse({ field: 'city', q: 'Mu' }).success).toBe(false);
    expect(suggestionSchema.safeParse({ field: 'area', q: 'An', state: 'Maharashtra' }).success).toBe(false);
    expect(suggestionSchema.safeParse({ field: 'state', q: 'M' }).success).toBe(false);
    expect(suggestionSchema.safeParse({ field: 'state', q: 'x'.repeat(101) }).success).toBe(false);
    expect(selectionSchema.safeParse({ field: 'area', id: 'place', ...scope, latitude: 1 }).success).toBe(false);
  });
  it('returns only matching place components, excluding streets and other cities/states', () => {
    expect(suggestionValue(address, 'area', scope, 'andh')).toBe('Andheri West');
    expect(suggestionValue({ ...address, Street: 'Andheri Road', District: undefined }, 'area', scope, 'Andh')).toBeUndefined();
    expect(suggestionValue({ ...address, Locality: 'Pune' }, 'area', scope, 'andh')).toBeUndefined();
    expect(suggestionValue(address, 'city', { state: 'Punjab' }, 'Mu')).toBeUndefined();
    expect(suggestionValue({ ...address, Country: { Code2: 'US' } }, 'state', {}, 'Maha')).toBeUndefined();
    expect(suggestionValue(address, 'area', scope, 'Bandra')).toBeUndefined();
  });
  it('normalizes common place aliases without returning a location from another city', () => {
    expect(suggestionValue({ ...address, Locality: 'Bengaluru' }, 'area', { ...scope, city: 'Bangalore' }, 'And')).toBe('Andheri West');
    expect(suggestionValue(address, 'city', { state: '  MAHARASHTRA ' }, 'mum')).toBe('Mumbai');
  });
  it('deduplicates suggestion names and excludes unmatching regions', async () => {
    const item = { PlaceId: 'one', Address: address };
    const db = fake({ ResultItems: [item, { ...item, PlaceId: 'two' }, { PlaceId: 'foreign', Address: { ...address, Country: { Code2: 'US' } } }] });
    expect(await suggestions(client(db), { field: 'state', q: 'Mah' })).toEqual([{ id: 'one', value: 'Maharashtra', label: 'Maharashtra, India' }]);
    expect(db.send.mock.calls[0][0].input).toMatchObject({ IntendedUse: 'SingleUse', Filter: { IncludeCountries: ['IND'], IncludePlaceTypes: ['Region'] } });
  });
  it('bounds city search to the resolved state and checks the state again on results', async () => {
    const db = fake({ ResultItems: [{ Address: address, MapView: [72, 15, 81, 22] }] }, { ResultItems: [{ PlaceId: 'mumbai', Address: address }, { PlaceId: 'wrong-state', Address: { ...address, Region: { Name: 'Gujarat' } } }] });
    expect(await suggestions(client(db), { field: 'city', q: 'Mum', state: 'Maharashtra' })).toHaveLength(1);
    expect(db.send.mock.calls[0][0].input.IntendedUse).toBe('Storage');
    expect(db.send.mock.calls[1][0].input.Filter.BoundingBox).toEqual([72, 15, 81, 22]);
  });
  it('does not fall back to unscoped results when a parent cannot be resolved', async () => {
    const db = fake({ ResultItems: [] });
    expect(await suggestions(client(db), { field: 'area', q: 'And', state: 'Unknown', city: 'Unknown' })).toEqual([]);
    expect(db.send).toHaveBeenCalledTimes(1);
  });
  it('obtains storage rights for the selected label and rejects a foreign selection', async () => {
    const db = fake({ Address: address }, { Address: { ...address, Locality: 'Pune' } });
    expect(await resolveSelection(client(db), { field: 'area', id: 'chosen', ...scope })).toEqual({ value: 'Andheri West' });
    expect(db.send.mock.calls[0][0].input).toMatchObject({ PlaceId: 'chosen', IntendedUse: 'Storage' });
    expect(await resolveSelection(client(db), { field: 'area', id: 'foreign', ...scope })).toBeUndefined();
  });
});
