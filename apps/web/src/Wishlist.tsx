import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { ArrowUpRight, Bell, BookHeart, Check, Plus, RefreshCw, Search, X } from 'lucide-react';
import { discoveryApi } from './api';
import type { Profile } from './types';
import type { MatchNotification, Wish } from '../../../shared/wishlist-rules';

import { locationLabel, type BrowseLocation } from '../../../shared/location-rules';
export type DiscoveryView = 'board' | 'mine' | 'inbox';
const errorText = (error: unknown) => error instanceof Error ? error.message : 'Could not load the wish board. Try again.';
export function Wishlist({ profile, scope, view, changeView, listCopy, openBook, changed }: { profile: Profile; scope?: BrowseLocation; view: DiscoveryView; changeView: (view: DiscoveryView) => void; listCopy: (wish: Wish) => void; openBook: (copyId: string) => Promise<void>; changed: () => void }) {
  const [wishes, setWishes] = useState<Wish[]>([]);
  const [notifications, setNotifications] = useState<MatchNotification[]>([]);
  const [cursor, setCursor] = useState<string>();
  const [loading, setLoading] = useState(false); const [busy, setBusy] = useState(false);
  const [error, setError] = useState(''); const [notice, setNotice] = useState('');
  const [composing, setComposing] = useState(false); const [search, setSearch] = useState('');
  const generation = useRef(0);
  const load = useCallback(async (next?: string) => {
    const current = ++generation.current; setLoading(true); setError('');
    try {
      if (view === 'inbox') {
        if (!next) await discoveryApi.wishes(profile, true); // refresh existing-title matches
        const result = await discoveryApi.notifications(profile, next);
        if (current !== generation.current) return;
        setNotifications(previous => next ? [...previous, ...result.notifications.filter(row => !previous.some(item => item.notificationId === row.notificationId))] : result.notifications); setCursor(result.nextCursor);
      } else {
        const result = await discoveryApi.wishes(profile, view === 'mine', next, scope);
        if (current !== generation.current) return;
        setWishes(previous => next ? [...previous, ...result.wishes.filter(row => !previous.some(item => item.wishId === row.wishId))] : result.wishes); setCursor(result.nextCursor);
      }
      changed();
    } catch (error) { if (current === generation.current) setError(errorText(error)); }
    finally { if (current === generation.current) setLoading(false); }
  }, [profile, scope, view, changed]);
  useEffect(() => { setWishes([]); setNotifications([]); setCursor(undefined); setSearch(''); void load(); return () => { ++generation.current; }; }, [load]);
  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); const data = new FormData(event.currentTarget); setBusy(true); setError('');
    try { await discoveryApi.create({ title: String(data.get('title')).trim(), author: String(data.get('author')).trim() || undefined, note: String(data.get('note')).trim() }, profile); setComposing(false); setNotice('Wish posted. Matching copies will appear in Book matches.'); if (view === 'mine') await load(); else changeView('mine'); changed(); }
    catch (error) { setError(errorText(error)); } finally { setBusy(false); }
  }
  async function setOpen(wish: Wish, open: boolean) {
    setBusy(true); setError('');
    try { const updated = await discoveryApi.setOpen(wish, open); setWishes(rows => rows.map(row => row.wishId === wish.wishId ? updated : row)); setNotice(open ? 'Wish reopened. We’ll check for matching copies.' : 'Wish closed. It will stop receiving new matches.'); changed(); }
    catch (error) { setError(errorText(error)); } finally { setBusy(false); }
  }
  async function viewMatch(item: MatchNotification) {
    setBusy(true); setError('');
    try { await openBook(item.copyId); await discoveryApi.markRead(item.notificationId); setNotifications(rows => rows.map(row => row.notificationId === item.notificationId ? { ...row, readAt: new Date().toISOString() } : row)); changed(); }
    catch (error) { setError(errorText(error)); } finally { setBusy(false); }
  }
  const visible = wishes.filter(wish => `${wish.title} ${wish.author ?? ''}`.toLowerCase().includes(search.toLowerCase().trim()));
  return <section className="requests-panel wish-workspace" aria-labelledby="wish-heading" aria-busy={loading}>
    <div className="section-heading"><div><div className="eyebrow">The local wish board</div><h2 id="wish-heading">Somebody has your next read.</h2><p>Ask for a book. Share a copy. Make a reader’s day.</p></div><button className="primary" onClick={() => setComposing(!composing)} disabled={busy}><Plus size={17}/>{composing ? 'Hide form' : 'Post a book wish'}</button></div>
    <div className="wish-intro"><BookHeart size={23} aria-hidden="true"/><p>Looking for something specific? Post its title and optional author. Your name and note appear on this local board. Matches arrive here in the app when a suitable copy is available.</p></div>
    <div className="request-tabs wish-tabs" role="group" aria-label="Wishlist views">{([['board', 'Local wishes'], ['mine', 'My wishlist'], ['inbox', 'Book matches']] as const).map(([tab,label]) => <button key={tab} className={view === tab ? 'selected' : ''} aria-pressed={view === tab} disabled={busy} onClick={() => { setComposing(false); changeView(tab); }}>{label}</button>)}</div>
    {notice && <p className="success request-notice" role="status"><Check size={16}/>{notice}</p>}
    {error && <div role="alert" className="error error-banner">{error}<button className="text-button" disabled={busy || loading} onClick={() => load()}>Try again</button></div>}
    {composing && <form className="wish-composer stack" onSubmit={create}><div className="composer-heading"><h3>What would you love to read?</h3><button type="button" className="icon-button" aria-label="Close wish form" disabled={busy} onClick={() => setComposing(false)}><X size={18}/></button></div><div className="form-grid"><label>Book title<input name="title" required maxLength={160} placeholder="e.g. The Snow Queen"/></label><label>Author <small>Optional</small><input name="author" maxLength={120} placeholder="e.g. Hans Christian Andersen"/></label></div><label>A note for local readers <small>Optional · no private contact details</small><textarea name="note" rows={2} maxLength={240} placeholder="e.g. Looking for a copy to read over winter break…"/></label><div className="composer-footer"><p className="muted">Matches ignore punctuation and capitalization. Include the author to narrow them down.</p><button className="primary" disabled={busy}>{busy ? 'Posting…' : 'Post wish'}<Plus size={16}/></button></div></form>}
    <div className="wish-toolbar">{view !== 'inbox' ? <div className="search-field"><Search size={17} aria-hidden="true"/><input type="search" aria-label="Search loaded wishes" value={search} onChange={event => setSearch(event.target.value)} placeholder="Search the titles readers are looking for…"/></div> : <p className="muted">A match is a chance to request a copy, not a reservation.</p>}<button className="refresh-button" aria-label="Refresh wishes and matches" disabled={loading || busy} onClick={() => load()}><RefreshCw size={16} className={loading ? 'spin' : ''}/><span>Refresh</span></button></div>
    {loading && !wishes.length && !notifications.length ? <div className="empty"><RefreshCw className="spin"/><p>Checking the local shelves…</p></div> : view === 'inbox' ? notifications.length ? <div className="match-list">{notifications.map(item => <article className={`match-card ${!item.readAt && item.available && item.wishOpen ? 'unread' : ''}`} key={item.notificationId}><span className="match-icon"><Bell size={21}/></span><div><div className="match-state">{!item.wishOpen ? 'Wish closed' : item.available ? 'A copy matches your wish' : 'Copy currently unavailable'}{!item.readAt && item.available && item.wishOpen && <span className="new-match">New</span>}</div><h3>{item.title}</h3><p>{item.author} · Shared by {item.ownerName}</p><small>{new Intl.DateTimeFormat('en-IN', { day:'numeric', month:'short', timeZone:'Asia/Kolkata' }).format(new Date(item.createdAt))}</small></div><button className="secondary" disabled={busy || !item.available || !item.wishOpen} onClick={() => viewMatch(item)}>View copy<ArrowUpRight size={16}/></button></article>)}</div> : <div className="empty"><Bell size={30}/><h3>A little patience. A new possibility.</h3><p>Post a wish and matching available copies will appear here. Refresh to check for updates.</p><button className="primary" onClick={() => setComposing(true)}>Post a book wish</button></div> : visible.length ? <div className="wish-grid">{visible.map(wish => <article className="wish-card" key={wish.wishId}><div className="wish-card-heading"><span className={`loan-status ${wish.status === 'OPEN' ? 'status-approved' : 'status-cancelled'}`}>{wish.status === 'OPEN' ? 'Looking for a copy' : 'Wish closed'}</span><BookHeart size={19} aria-hidden="true"/></div><h3>{wish.title}</h3><p className="muted">{locationLabel(wish.location)}</p><p className="wish-author">{wish.author || 'Any author / edition'}</p>{wish.note && <p className="wish-note">{wish.note}</p>}<div className="wish-reader"><span className="owner-avatar">{wish.displayName[0]}</span><span>{wish.userId === profile.userId ? 'You' : wish.displayName}</span></div>{wish.userId === profile.userId ? <div className="wish-actions"><button className="text-button" disabled={busy} onClick={() => setOpen(wish, wish.status !== 'OPEN')}>{wish.status === 'OPEN' ? 'Close wish' : 'Reopen wish'}</button><button className="text-button" onClick={() => changeView('inbox')}>See matches<ArrowUpRight size={14}/></button></div> : <button className="secondary full" disabled={busy} onClick={() => listCopy(wish)}>I have this book<Plus size={16}/></button>}</article>)}</div> : <div className="empty"><BookHeart size={32}/><h3>{search ? 'No matching wishes loaded.' : view === 'mine' ? 'Make room for a little anticipation.' : 'What is your city reading next?'}</h3><p>{search ? 'Try another title or load more wishes.' : 'Post a book you’d like to borrow. Someone nearby may have a copy.'}</p><button className="primary" onClick={() => setComposing(true)}>Post a book wish<Plus size={16}/></button></div>}
    {cursor && <div className="load-more"><button className="secondary" disabled={loading || busy} onClick={() => load(cursor)}>{loading ? 'Loading…' : 'Load more'}</button></div>}
    <p className="muted request-footnote">Search applies to loaded wishes. Matches use title and optional author, exclude your own copies, and may take a moment to arrive. Refresh My wishlist to recheck existing copies. Only the owner can approve borrowing.</p>
  </section>;
}
