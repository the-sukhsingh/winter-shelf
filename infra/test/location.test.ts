import { describe, it, expect } from 'vitest';
import { inLocation, locationKeys } from '../../shared/location-rules.js';
import { wishMatches, type Wish } from '../../shared/wishlist-rules.js';
import { locationSchema, browseSchema } from '../functions/validation.js';
const location = {state:'Maharashtra',city:'Mumbai',area:'Andheri'};
describe('local shelves', () => {
  it('normalizes case, unicode and whitespace without merging different cities or tenants', () => {
    expect(inLocation(location,{state:' MAHARASHTRA ',city:'mumbai'})).toBe(true);
    expect(inLocation(location,{state:'Maharashtra'})).toBe(true);
    expect(inLocation(location,{state:'Maharashtra',city:'Pune'})).toBe(false);
    expect(inLocation(location,{state:'Maharashtra',city:'Mumbai',area:'Bandra'})).toBe(false);
    expect(locationKeys('tenant-a',location).stateKey).not.toBe(locationKeys('tenant-b',location).stateKey);
    expect(inLocation(undefined,{state:'Maharashtra'})).toBe(false);
  });
  it('requires state and city for a saved location and city for an area filter', () => {
    expect(locationSchema.safeParse({state:'Maharashtra',city:' '}).success).toBe(false);
    expect(browseSchema.safeParse({state:'Maharashtra',area:'Andheri'}).success).toBe(false);
    expect(locationSchema.safeParse({...location,latitude:1}).success).toBe(false);
  });
  it('limits book-match alerts to the wish location, including its optional area', () => {
    const wish = {wishId:'wish',userId:'reader',displayName:'Reader',campusId:'tenant',title:'Book',note:'',titleKey:'book',status:'OPEN',createdAt:'now',location} as Wish;
    const book = {title:'Book',author:'Author',campusId:'tenant',ownerId:'owner',status:'AVAILABLE',availableUntil:'2099-01-01',location};
    expect(wishMatches(wish,book,'2026-12-19')).toBe(true);
    expect(wishMatches(wish,{...book,location:{...location,area:'Bandra'}},'2026-12-19')).toBe(false);
    expect(wishMatches(wish,{...book,location:undefined},'2026-12-19')).toBe(false);
    expect(wishMatches({...wish,location:{state:'Maharashtra',city:'Mumbai'}},book,'2026-12-19')).toBe(true);
  });
});
