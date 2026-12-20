import { GeoPlacesClient, GeocodeCommand } from '@aws-sdk/client-geo-places';
import type { ShelfLocation } from '../../shared/location-rules.js';
import { samePlace } from '../../shared/location-suggestions.js';
import { validPoint, type BookGeoPoint } from '../../shared/nearby-rules.js';
const places = new GeoPlacesClient({ maxAttempts: 1, requestHandler: { requestTimeout: 4000 } });
export async function geocodeBookLocation(location: ShelfLocation, client: Pick<GeoPlacesClient, 'send'> = places): Promise<BookGeoPoint | undefined> {
  try {
    const found = await client.send(new GeocodeCommand({ QueryText: [location.area, location.city, location.state, 'India'].filter(Boolean).join(', '), Filter: { IncludeCountries: ['IND'] }, MaxResults: 5, IntendedUse: 'Storage', Language: 'en' }));
    for (const item of found.ResultItems ?? []) {
      const address = item.Address;
      if (!address || address.Country?.Code2 !== 'IN' || !samePlace(address.Region?.Name ?? '', location.state) || !samePlace(address.Locality ?? '', location.city)) continue;
      if (location.area ? ![address.SubDistrict, address.District].some(area => area && samePlace(area, location.area!)) : item.PlaceType !== 'Locality') continue;
      if (!['District', 'SubDistrict', 'Locality'].includes(item.PlaceType ?? '') || !item.Position) continue;
      const point = { lat: Math.round(item.Position[1] * 1000) / 1000, lon: Math.round(item.Position[0] * 1000) / 1000, basis: location.area ? 'area' as const : 'city' as const };
      if (validPoint(point)) return point;
    }
  } catch (error) { console.error('Book area lookup unavailable', { errorName: error instanceof Error ? error.name : 'Unknown' }); }
  return undefined;
}
