import { describe, it, expect, vi } from 'vitest';
import type { GeoPlacesClient } from '@aws-sdk/client-geo-places';
import { geocodeBookLocation } from '../functions/book-geocoding.js';
const location={state:'Maharashtra',city:'Mumbai',area:'Andheri West'};
const candidate={PlaceType:'District',Position:[72.846789,19.123456],Address:{Country:{Code2:'IN'},Region:{Name:'Maharashtra'},Locality:'Mumbai',District:'Andheri West'}};
const fake=(...values:unknown[])=>({send:vi.fn().mockImplementation(async()=>{const v=values.shift();if(v instanceof Error)throw v;return v;})});
const client=(db:ReturnType<typeof fake>)=>db as unknown as Pick<GeoPlacesClient,'send'>;
describe('public listing centers',()=>{
  it('stores a rounded area centroid from a storage-authorized lookup',async()=>{
    const db=fake({ResultItems:[candidate]});
    expect(await geocodeBookLocation(location,client(db))).toEqual({lat:19.123,lon:72.847,basis:'area'});
    expect(db.send.mock.calls[0][0].input).toMatchObject({IntendedUse:'Storage',QueryText:'Andheri West, Mumbai, Maharashtra, India'});
  });
  it('never substitutes a street address or a different city for an area center',async()=>{
    for(const patch of [{PlaceType:'Street'},{Address:{...candidate.Address,Locality:'Pune'}},{Address:{...candidate.Address,District:'Bandra'}},{Position:[200,200]}]) {
      expect(await geocodeBookLocation(location,client(fake({ResultItems:[{...candidate,...patch}]})))).toBeUndefined();
    }
  });
  it('labels city-only listings as approximate city centers',async()=>{
    expect(await geocodeBookLocation({state:location.state,city:location.city},client(fake({ResultItems:[{...candidate,PlaceType:'Locality'}]})))).toMatchObject({basis:'city'});
  });
  it('allows normal listing publication if geocoding is unavailable',async()=>{
    const spy=vi.spyOn(console,'error').mockImplementation(()=>{});
    expect(await geocodeBookLocation(location,client(fake(new Error('unavailable'))))).toBeUndefined(); spy.mockRestore();
  });
});
