import { afterEach, describe, expect, it, vi } from 'vitest';
vi.mock('aws-amplify/auth', () => ({fetchAuthSession:vi.fn(async()=>({tokens:{accessToken:{toString:()=> 'test-token'}}}))}));
vi.stubEnv('VITE_API_URL','https://api.example.test');
vi.stubEnv('VITE_USER_POOL_ID','ap-south-1_example');
vi.stubEnv('VITE_USER_POOL_CLIENT_ID','exampleclient');
const {api}=await import('./api');
const search={center:{lat:19.123456,lon:72.846789},radiusKm:5 as const};
const close={copyId:'close',geoPoint:{lat:19.13,lon:72.85,basis:'area'}};
const far={copyId:'far',geoPoint:{lat:20,lon:73,basis:'city'}};
afterEach(()=>vi.unstubAllGlobals());
describe('nearby API coordinate privacy',()=>{
  it('sends only coarse cells, filters distance locally, and never puts the center in a URL or request',async()=>{
    const fetcher=vi.fn().mockResolvedValue({ok:true,json:async()=>({books:[far,close]})});vi.stubGlobal('fetch',fetcher);
    const result=await api.books('reader',false,undefined,undefined,search);
    expect(result.books.map(book=>book.copyId)).toEqual(['close']);
    const [url,options]=fetcher.mock.calls[0]; expect(url).toBe('https://api.example.test/books/nearby');
    expect(Object.keys(JSON.parse(options.body))).toEqual(['cells']);
    expect(options.body).not.toContain(String(search.center.lat));expect(options.body).not.toContain(String(search.center.lon));
    expect(result.books[0].distanceKm).toBeGreaterThan(0);
  });
  it('continues past a page containing only out-of-radius candidates',async()=>{
    const fetcher=vi.fn().mockResolvedValueOnce({ok:true,json:async()=>({books:[far],nextCursor:'next'})}).mockResolvedValueOnce({ok:true,json:async()=>({books:[close]})});vi.stubGlobal('fetch',fetcher);
    expect((await api.books('reader',false,undefined,undefined,search)).books).toHaveLength(1);
    expect(JSON.parse(fetcher.mock.calls[1][1].body).cursor).toBe('next');
  });
  it('bounds automatic candidate loading and keeps a continuation cursor',async()=>{
    const fetcher=vi.fn().mockResolvedValue({ok:true,json:async()=>({books:[far],nextCursor:'more'})});vi.stubGlobal('fetch',fetcher);
    const result=await api.books('reader',false,undefined,undefined,search);
    expect(fetcher).toHaveBeenCalledTimes(5);expect(result.books).toHaveLength(0);expect(result.nextCursor).toBe('more');
  });
});
