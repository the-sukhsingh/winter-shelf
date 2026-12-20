import { useCallback, useEffect, useRef, useState } from 'react';
import { BellPlus, RefreshCw, ArrowUpRight } from 'lucide-react';
import { BorrowForm } from './LoanViews';
import { waitlistApi } from './api';
import type { Book, Profile, Loan } from './types';
import type { WaitlistListing, WaitlistState } from '../../../shared/waitlist-rules';
const deadline = (value: string) => new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value));
const errorText = (e: unknown) => e instanceof Error ? e.message : 'Could not update your waitlist. Try again.';
export function CopyWaitlist({ book, profile, changed, viewMine, refreshBook, claimed }: { book: Book; profile: Profile; changed: () => void; viewMine: () => void; refreshBook: () => Promise<void>; claimed: (loan: Loan) => void }) {
  const [state, setState] = useState<WaitlistState>(); const [busy, setBusy] = useState(false); const [loading, setLoading] = useState(false); const [error, setError] = useState('');
  const joinId = useRef(crypto.randomUUID()); const generation = useRef(0);
  const load = useCallback(async () => { const id = ++generation.current; setLoading(true); setError(''); try { const result = await waitlistApi.state(book.copyId, profile); if (id === generation.current) setState(result); } catch (e) { if (id === generation.current) setError(errorText(e)); } finally { if (id === generation.current) setLoading(false); } }, [book.copyId, book.status, profile]);
  useEffect(() => { void load(); return () => { ++generation.current; }; }, [load]);
  async function toggle() {
    if (busy || !state) return; setBusy(true); setError('');
    try { if (state.entry) { await waitlistApi.leave(state.entry, profile); joinId.current = crypto.randomUUID(); await load(); } else setState(await waitlistApi.join(book.copyId, joinId.current, profile)); changed(); }
    catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  }
  useEffect(() => { if (!state?.held) return; const timer = setInterval(() => void load(), 60000); return () => clearInterval(timer); }, [state?.held, load]);
  const offer = state?.offer;
  if (book.ownerId === profile.userId) return null;
  if (book.status === 'AVAILABLE' && !book.waitlistHeld && !state?.held && !state?.entry && !error && !loading) return null;
  return <section className="copy-waitlist" aria-label="Copy waitlist" aria-busy={loading}>
    <div className="arrangements-heading"><BellPlus size={18}/><h3>{state?.entry ? 'You’re on this copy’s waitlist' : 'Let the next chapter come to you'}</h3><button className="icon-button" aria-label="Refresh waitlist" disabled={loading || busy} onClick={() => void load()}><RefreshCw size={16}/></button></div>
    {state?.entry ? <><p className="waitlist-position">Position {state.entry.position} of {state.entry.total}<span> · joined in order</span></p><p>{offer?.state === 'CLAIMED' ? 'You claimed this copy. The owner is reviewing your borrowing request.' : offer?.state === 'EXPIRED' ? 'This offer expired. Refresh to see your current place.' : offer?.state === 'OFFERED' ? 'It’s your turn. Claim with your borrowing dates before the deadline.' : 'We’ll notify you when your 24-hour turn to claim this copy begins.'}</p></> : <p>{loading ? 'Checking the waitlist…' : state?.reason ?? `Join ${state?.total ?? 0} ${state?.total === 1 ? 'reader' : 'readers'} waiting for this physical copy.`}</p>}
    <p className="muted">The first reader gets up to 24 hours to claim, bounded by the copy’s availability end date. Unclaimed offers move to the next reader. Claiming holds the copy while the owner reviews your dates.</p>
    {offer && <p className="offer-deadline">{offer.state === 'CLAIMED' ? 'Claim sent · awaiting owner' : `Claim by ${deadline(offer.expiresAt)} IST`}</p>}
    {offer?.state === 'OFFERED' && <BorrowForm key={offer.offerId} book={book} profile={profile} offerId={offer.offerId} created={claimed}/>}
    <div className="arrangement-actions">{offer?.state !== 'CLAIMED' && (state?.entry || state?.canJoin) && <button className={state.entry ? 'secondary' : 'primary'} disabled={busy || loading} onClick={() => void toggle()}>{busy ? 'Updating…' : state.entry ? 'Leave waitlist' : 'Join waitlist'}<BellPlus size={16}/></button>}{((!state?.held && book.waitlistHeld) || (state?.entry?.available && book.status !== 'AVAILABLE')) && <button className="primary" disabled={busy} onClick={async () => { setBusy(true); try { await refreshBook(); } catch (e) { setError(errorText(e)); } finally { setBusy(false); } }}>Refresh copy<ArrowUpRight size={15}/></button>}<button className="text-button" disabled={busy} onClick={viewMine}>My waitlist</button></div>
    {error && <p className="error" role="alert">{error}</p>}
  </section>;
}
export function MyWaitlist({ profile, openCopy, changed }: { profile: Profile; openCopy: (id: string) => Promise<void>; changed: () => void }) {
  const [rows, setRows] = useState<WaitlistListing[]>([]); const [cursor, setCursor] = useState<string>(); const [loading, setLoading] = useState(false); const [busy, setBusy] = useState(false); const [error, setError] = useState(''); const generation = useRef(0);
  const load = useCallback(async (next?: string) => { const id = ++generation.current; setLoading(true); setError(''); try { const result = await waitlistApi.mine(profile, next); if (id !== generation.current) return; setRows(previous => next ? [...previous, ...result.entries.filter(row => !previous.some(old => old.copyId === row.copyId))] : result.entries); setCursor(result.nextCursor); } catch (e) { if (id === generation.current) setError(errorText(e)); } finally { if (id === generation.current) setLoading(false); } }, [profile]);
  useEffect(() => { void load(); const timer = setInterval(() => void load(), 60000); return () => { clearInterval(timer); ++generation.current; }; }, [load]);
  async function leave(item: WaitlistListing) { setBusy(true); setError(''); try { await waitlistApi.leave(item, profile); setRows(previous => previous.filter(row => row.copyId !== item.copyId)); changed(); } catch (e) { setError(errorText(e)); } finally { setBusy(false); } }
  return <div className="my-waitlist" aria-busy={loading}><p className="muted">Your places in join order. The first reader receives a timed offer. Claim before its deadline to hold the copy while the owner reviews your dates.</p><button className="text-button waitlist-refresh" disabled={loading || busy} onClick={() => void load()}><RefreshCw size={15}/>Refresh my waitlist</button>
    {error && <p className="error" role="alert">{error}</p>}
    {rows.map(item => <article className="waitlist-entry" key={item.copyId}><span className={`loan-status ${item.available ? 'status-approved' : ''}`}>{item.offer?.state === 'OFFERED' ? 'Your timed offer' : item.offer?.state === 'CLAIMED' ? 'Claim awaiting owner' : item.offer?.state === 'EXPIRED' ? 'Offer expired' : item.held ? 'Waiting for your turn' : item.available ? 'Available again' : item.status === 'UNLISTED' ? 'No longer listed' : item.status === 'AVAILABLE' ? 'Availability ended' : item.status === 'RESERVED' ? 'Reserved' : 'Borrowed'}</span><h3>{item.title}</h3><p>Position {item.position} of {item.total}</p>{item.offer && <p className="offer-deadline">{item.offer.state === 'CLAIMED' ? 'Held during owner review' : `Claim by ${deadline(item.offer.expiresAt)} IST`}</p>}<div className="arrangement-actions">{item.status !== 'UNLISTED' && <button className="secondary" disabled={busy} onClick={async () => { setBusy(true); try { await openCopy(item.copyId); } catch (e) { setError(errorText(e)); setBusy(false); } }}>{item.offer?.state === 'OFFERED' ? 'View offer' : 'View copy'}<ArrowUpRight size={15}/></button>}{item.offer?.state !== 'CLAIMED' && <button className="text-button" disabled={busy} onClick={() => void leave(item)}>Leave waitlist</button>}</div></article>)}
    {!rows.length && <div className="empty"><BellPlus size={28}/><h3>{loading ? 'Opening your waitlist…' : 'Keep a place for your next read.'}</h3><p>{loading ? '' : 'Open an unavailable copy and choose Join waitlist. Your joined copies will appear here.'}</p></div>}
    {cursor && <button className="secondary" disabled={loading || busy} onClick={() => void load(cursor)}>Load more copies</button>}
  </div>;
}
