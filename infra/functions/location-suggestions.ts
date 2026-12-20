import { GeoPlacesClient, AutocompleteCommand, GeocodeCommand, GetPlaceCommand, type Address } from '@aws-sdk/client-geo-places';
import type { APIGatewayProxyHandlerV2 } from 'aws-lambda';
import { z } from 'zod';
import { locationPart } from '../../shared/location-rules.js';
import { samePlace, type LocationField, type LocationScope, type LocationSuggestion } from '../../shared/location-suggestions.js';

export const suggestionSchema = z.object({ field: z.enum(['state', 'city', 'area']), q: z.string().trim().min(2).max(100), state: z.string().trim().min(1).max(80).optional(), city: z.string().trim().min(1).max(100).optional() }).strict().refine(v => (v.field === 'state' || !!v.state) && (v.field !== 'area' || !!v.city), 'Choose a state and city before narrowing the search.');
export const selectionSchema = z.object({ field: z.enum(['state', 'city', 'area']), id: z.string().min(1).max(500), state: z.string().trim().min(1).max(80).optional(), city: z.string().trim().min(1).max(100).optional() }).strict().refine(v => (v.field === 'state' || !!v.state) && (v.field !== 'area' || !!v.city), 'Choose the parent location first.');
const places = new GeoPlacesClient({ maxAttempts: 2 });
type PlacesClient = Pick<GeoPlacesClient, 'send'>;
// Only parent bounds obtained using IntendedUse=Storage are cached. Autocomplete results are never cached.
const bounds = new Map<string, { box: number[]; expires: number }>();
const response = (statusCode: number, body: unknown) => ({ statusCode, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }, body: JSON.stringify(body) });

function scoped(address: Address, field: LocationField, scope: LocationScope) {
  return address.Country?.Code2 === 'IN' && (field === 'state' || samePlace(address.Region?.Name ?? '', scope.state ?? '')) && (field !== 'area' || samePlace(address.Locality ?? '', scope.city ?? ''));
}
export function suggestionValue(address: Address, field: LocationField, scope: LocationScope, query?: string): string | undefined {
  if (!scoped(address, field, scope)) return;
  const values = field === 'state' ? [address.Region?.Name] : field === 'city' ? [address.Locality] : [address.SubDistrict, address.District];
  const name = values.find(value => value && (!query || locationPart(value).includes(locationPart(query))));
  return name && name.length <= (field === 'state' ? 80 : 100) ? name : undefined;
}
async function parentBounds(db: PlacesClient, field: LocationField, scope: LocationScope): Promise<number[] | undefined> {
  if (field === 'state') return;
  const key = JSON.stringify([field, scope.state, field === 'area' ? scope.city : '']);
  const cached = bounds.get(key); if (cached && cached.expires > Date.now()) return cached.box;
  const result = await db.send(new GeocodeCommand({ QueryText: [field === 'area' ? scope.city : '', scope.state, 'India'].filter(Boolean).join(', '), Filter: { IncludeCountries: ['IND'], IncludePlaceTypes: field === 'area' ? ['Locality'] : ['Region'] }, MaxResults: 1, IntendedUse: 'Storage', Language: 'en' }));
  const parent = result.ResultItems?.[0];
  if (!parent?.Address || !parent.MapView || !scoped(parent.Address, field === 'area' ? 'area' : 'city', scope)) return;
  // A city's gazetteer extent can cover only its core. Include suburbs, then strictly check city/state on every result.
  const margin = field === 'area' ? 0.3 : 0;
  const box = parent.MapView.map((n, i) => Math.max(i % 2 ? -90 : -180, Math.min(i % 2 ? 90 : 180, n + (i < 2 ? -margin : margin))));
  if (bounds.size >= 100) bounds.delete(bounds.keys().next().value!);
  bounds.set(key, { box, expires: Date.now() + 600000 }); return box;
}
export async function suggestions(db: PlacesClient, input: z.infer<typeof suggestionSchema>): Promise<LocationSuggestion[]> {
  const box = await parentBounds(db, input.field, input);
  if (input.field !== 'state' && !box) return [];
  const result = await db.send(new AutocompleteCommand({ QueryText: input.q, Filter: { IncludeCountries: ['IND'], ...(box ? { BoundingBox: box } : {}), ...(input.field === 'state' ? { IncludePlaceTypes: ['Region'] as const } : input.field === 'city' ? { IncludePlaceTypes: ['Locality'] as const } : {}) }, MaxResults: 20, AdditionalFeatures: ['Core'], IntendedUse: 'SingleUse', Language: 'en' }));
  const seen = new Set<string>(); const rows: LocationSuggestion[] = [];
  for (const item of result.ResultItems ?? []) {
    if (!item.Address || !item.PlaceId) continue;
    const value = suggestionValue(item.Address, input.field, input, input.q);
    if (!value || seen.has(locationPart(value))) continue;
    seen.add(locationPart(value)); rows.push({ id: item.PlaceId, value, label: [value, input.field === 'area' ? input.city : '', input.field !== 'state' ? input.state : '', 'India'].filter(Boolean).join(', ') });
    if (rows.length === 8) break;
  }
  return rows;
}
export async function resolveSelection(db: PlacesClient, input: z.infer<typeof selectionSchema>) {
  // Storage rights are requested for the chosen result before its label can enter a saved profile/listing.
  const result = await db.send(new GetPlaceCommand({ PlaceId: input.id, IntendedUse: 'Storage', Language: 'en' }));
  const value = result.Address && suggestionValue(result.Address, input.field, input);
  return value ? { value } : undefined;
}
export const handler: APIGatewayProxyHandlerV2 = async event => {
  try {
    if (event.routeKey === 'GET /locations/suggestions') return response(200, { suggestions: await suggestions(places, suggestionSchema.parse(event.queryStringParameters ?? {})) });
    if (event.routeKey === 'POST /locations/selection') {
      if (!event.body || event.body.length > 3000) return response(400, { message: 'Invalid selection.' });
      let body: unknown; try { body = JSON.parse(event.isBase64Encoded ? Buffer.from(event.body, 'base64').toString() : event.body); } catch { return response(400, { message: 'Invalid selection.' }); }
      const selection = await resolveSelection(places, selectionSchema.parse(body));
      return selection ? response(200, selection) : response(400, { message: 'That suggestion does not match the selected state or city. Enter the location manually or choose another suggestion.' });
    }
    return response(404, { message: 'Route not found.' });
  } catch (error) {
    if (error instanceof z.ZodError) return response(400, { message: 'Choose a state before a city, and a city before an area. Type at least two characters.' });
    console.error('Location suggestions failed', { errorName: error instanceof Error ? error.name : 'Unknown' });
    return response(503, { message: 'Suggestions are temporarily unavailable. You can still enter your location manually.' });
  }
};
