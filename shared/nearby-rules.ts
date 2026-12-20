export interface GeoPoint { lat: number; lon: number }
export interface BookGeoPoint extends GeoPoint { basis: 'area' | 'city' }
export interface DevicePoint extends GeoPoint { accuracyMeters?: number }
export type NearbyRadius = 5 | 10 | 25;
export interface NearbySearch { center: DevicePoint; radiusKm: NearbyRadius }
export const nearbyRadii = [5, 10, 25] as const;
const radians = (n: number) => n * Math.PI / 180;
const degrees = (n: number) => n * 180 / Math.PI;
const wrap = (lon: number) => ((lon + 180) % 360 + 360) % 360 - 180;
export const validPoint = (p: unknown): p is GeoPoint => !!p && typeof p === 'object' && Number.isFinite((p as GeoPoint).lat) && Number.isFinite((p as GeoPoint).lon) && Math.abs((p as GeoPoint).lat) <= 90 && Math.abs((p as GeoPoint).lon) <= 180;
export function distanceKm(a: GeoPoint, b: GeoPoint): number {
  const h = Math.sin(radians(b.lat - a.lat) / 2) ** 2 + Math.cos(radians(a.lat)) * Math.cos(radians(b.lat)) * Math.sin(radians(b.lon - a.lon) / 2) ** 2;
  return 6371.0088 * 2 * Math.asin(Math.sqrt(Math.max(0, Math.min(1, h))));
}
const latCell = (lat: number) => Math.min(719, Math.max(0, Math.floor((lat + 90) / 0.25)));
const lonCell = (lon: number) => Math.min(1439, Math.max(0, Math.floor((lon + 180) / 0.25)));
export const geoCell = (p: GeoPoint) => `${latCell(p.lat)}:${lonCell(wrap(p.lon))}`;
export const tenantGeoCell = (tenant: string, cell: string) => JSON.stringify([tenant, cell]);
export function validCell(cell: string) { const parts = cell.split(':'); return /^\d{1,3}:\d{1,4}$/.test(cell) && Number(parts[0]) <= 719 && Number(parts[1]) <= 1439 && `${Number(parts[0])}:${Number(parts[1])}` === cell; }
export function nearbyCells(center: GeoPoint, radiusKm: NearbyRadius): string[] {
  if (!validPoint(center) || !nearbyRadii.includes(radiusKm)) throw new Error('Choose a valid location and a distance of 5, 10 or 25 km.');
  const angle = radiusKm / 6371.0088;
  const latDelta = degrees(angle);
  const low = Math.max(-90, center.lat - latDelta), high = Math.min(90, center.lat + latDelta);
  const lonDelta = low === -90 || high === 90 ? 180 : degrees(Math.asin(Math.min(1, Math.sin(angle) / Math.cos(radians(center.lat)))));
  const lon = wrap(center.lon), west = lon - lonDelta, east = lon + lonDelta;
  const ranges = west < -180 ? [[west + 360, 180], [-180, east]] : east >= 180 ? [[west, 180], [-180, east - 360]] : [[west, east]];
  const cells = new Set<string>();
  for (let y = latCell(low); y <= latCell(high); y++) for (const [left, right] of ranges) for (let x = lonCell(left); x <= lonCell(right); x++) {
    cells.add(`${y}:${x}`);
    if (cells.size > 64) throw new Error('This location spans too many nearby areas. Please browse by city instead.');
  }
  return [...cells].sort();
}
export function nearbyBooks<T extends { geoPoint?: BookGeoPoint }>(books: T[], search: NearbySearch): (T & { distanceKm: number })[] {
  return books.flatMap(book => {
    if (!validPoint(book.geoPoint)) return [];
    const distance = distanceKm(search.center, book.geoPoint);
    return distance <= search.radiusKm + 1e-9 ? [{ ...book, distanceKm: distance }] : [];
  }).sort((a, b) => a.distanceKm - b.distanceKm);
}
