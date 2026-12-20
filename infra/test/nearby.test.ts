import { describe, it, expect, vi } from 'vitest';
import type { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { distanceKm, geoCell, nearbyBooks, nearbyCells, tenantGeoCell, validCell, type GeoPoint, type NearbyRadius } from '../../shared/nearby-rules.js';
import { nearbyCandidates, nearbySchema } from '../functions/nearby.js';
const point: GeoPoint = { lat: 19.12, lon: 72.84 };
const north = (km: number, from = point) => ({lat:from.lat + km / 6371.0088 * 180 / Math.PI,lon:from.lon});
describe('nearby radius and coarse cells', () => {
  it('measures known distances, including zero and the date line', () => {
    expect(distanceKm(point,point)).toBe(0);
    expect(distanceKm(point,north(5))).toBeCloseTo(5,8);
    expect(distanceKm({lat:0,lon:179.99},{lat:0,lon:-179.99})).toBeLessThan(3);
  });
  it.each([5,10,25] as const)('filters at the %s km boundary, excludes unknown points, and sorts nearest first', radiusKm => {
    const books = [{id:'edge',geoPoint:{...north(radiusKm),basis:'area' as const}},{id:'outside',geoPoint:{...north(radiusKm+0.01),basis:'area' as const}},{id:'close',geoPoint:{...north(1),basis:'city' as const}},{id:'unknown'}];
    expect(nearbyBooks(books,{center:point,radiusKm}).map(book=>book.id)).toEqual(['close','edge']);
  });
  it.each([point,{lat:12.97,lon:77.59},{lat:0.01,lon:179.99},{lat:-0.01,lon:-179.99},{lat:35,lon:74}])('covers every direction at the radius boundary around %j', center => {
    for(const radius of [5,10,25] as NearbyRadius[]) {
      const cells=nearbyCells(center,radius); expect(cells.every(validCell)).toBe(true);
      for(let bearing=0;bearing<360;bearing+=15) {
        const b=bearing*Math.PI/180,a=radius/6371.0088,lat=center.lat*Math.PI/180,lon=center.lon*Math.PI/180;
        const targetLat=Math.asin(Math.sin(lat)*Math.cos(a)+Math.cos(lat)*Math.sin(a)*Math.cos(b));
        const targetLon=lon+Math.atan2(Math.sin(b)*Math.sin(a)*Math.cos(lat),Math.cos(a)-Math.sin(lat)*Math.sin(targetLat));
        const target={lat:targetLat*180/Math.PI,lon:((targetLon*180/Math.PI+540)%360)-180};
        expect(cells).toContain(geoCell(target));
      }
    }
  });
  it('bounds query size and refuses invalid points and unsupported radii', () => {
    expect(()=>nearbyCells({lat:NaN,lon:0},5)).toThrow();
    expect(()=>nearbyCells(point,50 as NearbyRadius)).toThrow();
    expect(()=>nearbyCells({lat:90,lon:0},25)).toThrow(/too many/);
    expect(validCell('720:0')).toBe(false); expect(validCell('0:1440')).toBe(false); expect(validCell('01:2')).toBe(false);
    expect(geoCell({lat:0,lon:180})).toBe(geoCell({lat:0,lon:-180}));
  });
});
describe('nearby query authorization and pagination', () => {
  const cells=['400:1000','400:1001']; const cell=tenantGeoCell('tenant',cells[0]);
  const items=Array.from({length:24},(_,i)=>({copyId:`copy-${i}`,createdAt:'now',campusId:'tenant',geoCell:cell,geoPoint:{lat:10,lon:70,basis:'area'}}));
  const fake=(...pages:unknown[])=>({send:vi.fn().mockImplementation(async()=>pages.shift())});
  const client=(db:ReturnType<typeof fake>)=>db as unknown as DynamoDBDocumentClient;
  it('accepts only bounded coarse cell requests, never a device coordinate payload', () => {
    expect(nearbySchema.safeParse({cells,lat:point.lat,lon:point.lon}).success).toBe(false);
    expect(nearbySchema.safeParse({cells:[cells[0],cells[0]]}).success).toBe(false);
    expect(nearbySchema.safeParse({cells:[]}).success).toBe(false);
  });
  it('queries tenant-specific spatial partitions and continues across cells and empty pages', async () => {
    const db=fake({Items:[]},{Items:[items[0]]});
    expect((await nearbyCandidates(client(db),'books','tenant',{cells})).books).toHaveLength(1);
    expect(db.send.mock.calls.map(call=>call[0].input.ExpressionAttributeValues[':cell'])).toEqual(cells.map(cell=>tenantGeoCell('tenant',cell)));
    expect(db.send.mock.calls[0][0].input.IndexName).toBe('geoCell-createdAt');
  });
  it('paginates a full cell without skipping the next cell', async () => {
    const key={copyId:'copy-23',geoCell:cell,createdAt:'now'};
    const db=fake({Items:items,LastEvaluatedKey:key},{Items:[]},{Items:[items[0]]});
    const first=await nearbyCandidates(client(db),'books','tenant',{cells});
    expect(first.books).toHaveLength(24); expect(first.nextCursor).toBeTruthy();
    const second=await nearbyCandidates(client(db),'books','tenant',{cells,cursor:first.nextCursor});
    expect(second.books).toHaveLength(1);expect(second.nextCursor).toBeUndefined();
    expect(db.send.mock.calls[1][0].input.ExclusiveStartKey).toEqual(key);
  });
  it('rejects another cell set or tenant in a cursor before querying', async () => {
    const db=fake();
    const cursor=Buffer.from(JSON.stringify({cells,index:0,key:{copyId:'copy',createdAt:'now',geoCell:tenantGeoCell('other',cells[0])}})).toString('base64url');
    await expect(nearbyCandidates(client(db),'books','tenant',{cells,cursor})).rejects.toThrow('INVALID_NEARBY_CURSOR');
    await expect(nearbyCandidates(client(db),'books','tenant',{cells:['401:1000'],cursor})).rejects.toThrow('INVALID_NEARBY_CURSOR');
    expect(db.send).not.toHaveBeenCalled();
  });
});
