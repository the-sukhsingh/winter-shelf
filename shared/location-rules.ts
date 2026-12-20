export interface ShelfLocation { state: string; city: string; area?: string }
export interface BrowseLocation { state: string; city?: string; area?: string }
export const locationPart = (value: string) => value.normalize('NFKC').trim().toLocaleLowerCase('en-IN').replace(/\s+/g, ' ');
export function locationKeys(tenant: string, location: ShelfLocation) {
  return { stateKey: JSON.stringify([tenant, locationPart(location.state)]), cityKey: locationPart(location.city), areaKey: locationPart(location.area ?? '') };
}
export function inLocation(location: ShelfLocation | undefined, scope: BrowseLocation): boolean {
  return !!location && locationPart(location.state) === locationPart(scope.state) && (!scope.city || locationPart(location.city) === locationPart(scope.city)) && (!scope.area || locationPart(location.area ?? '') === locationPart(scope.area));
}
export const locationLabel = (location?: ShelfLocation) => location ? [location.area, location.city, location.state].filter(Boolean).join(', ') : 'Location not set';
export function browseParams(scope?: BrowseLocation): URLSearchParams {
  const params = new URLSearchParams();
  if (scope) for (const field of ['state', 'city', 'area'] as const) if (scope[field]) params.set(field, scope[field]!);
  return params;
}
