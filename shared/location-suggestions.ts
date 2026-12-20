import { locationPart } from './location-rules.js';
export type LocationField = 'state' | 'city' | 'area';
export interface LocationScope { state?: string; city?: string }
export interface LocationSuggestion { id: string; value: string; label: string }
export const suggestionScopeKey = (field: LocationField, query: string, scope: LocationScope) => JSON.stringify([field, locationPart(query), locationPart(scope.state ?? ''), locationPart(scope.city ?? '')]);
const aliases: Record<string, string> = {
  bombay: 'mumbai', bangalore: 'bengaluru', calcutta: 'kolkata', madras: 'chennai', poona: 'pune', gurgaon: 'gurugram', allahabad: 'prayagraj', orissa: 'odisha', pondicherry: 'puducherry',
  'nct of delhi': 'delhi', 'national capital territory of delhi': 'delhi', 'national capital territory delhi': 'delhi',
};
export const samePlace = (a: string, b: string) => (aliases[locationPart(a)] ?? locationPart(a)) === (aliases[locationPart(b)] ?? locationPart(b));
export function locationQueryReady(field: LocationField, query: string, scope: LocationScope) {
  return query.trim().length >= 2 && (field === 'state' || !!scope.state?.trim()) && (field !== 'area' || !!scope.city?.trim());
}
