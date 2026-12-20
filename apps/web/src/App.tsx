import { CopyWaitlist, MyWaitlist } from './Waitlist';

import { NotificationCenter } from './NotificationCenter';

import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';

import { BookOpen, Search, Plus, ArrowUpRight, ArrowRight, X, LogOut, MapPin, CalendarDays, Library, Snowflake, Upload, Check, RefreshCw, ChevronDown, LoaderCircle, Bell } from 'lucide-react';

import { signIn, signUp, confirmSignUp, signOut, getCurrentUser, resetPassword, confirmResetPassword, resendSignUpCode } from 'aws-amplify/auth';

import { api, discoveryApi, alertsApi, cloudMode, configError } from './api';

import { categories, type Book, type BookInput, type Profile, type Loan } from './types';

import { BookJourney } from './BookJourney';

import { Wishlist, type DiscoveryView } from './Wishlist';

import type { Wish } from '../../../shared/wishlist-rules';

import { BorrowForm, RequestsPanel } from './LoanViews';



import { NearbyFilter } from './NearbyFilter';
import { nearbyBooks, type NearbySearch } from '../../../shared/nearby-rules';
import { LocationBrowser, LocationFields, formLocation } from './LocationFields';

import { locationLabel, type BrowseLocation } from '../../../shared/location-rules';

const message = (error: unknown) => error instanceof Error ? error.message : 'Something went wrong. Please try again.';

const formatDate = (date: string) => new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(`${date}T12:00:00`));



function Modal({ title, children, close }: { title: string; children: ReactNode; close: () => void }) {

  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => { ref.current?.showModal(); return () => ref.current?.close(); }, []);

  return <dialog ref={ref} onCancel={e => { e.preventDefault(); close(); }} onClick={e => { if (e.target === e.currentTarget) close(); }} aria-labelledby="dialog-title">

    <div className="dialog-heading"><h2 id="dialog-title">{title}</h2><button className="icon-button" aria-label="Close dialog" onClick={close}><X size={20}/></button></div>{children}

  </dialog>;

}



function Auth({ onSignedIn, close }: { onSignedIn: (id: string) => void; close: () => void }) {

  const [mode, setMode] = useState<'signin' | 'signup' | 'confirm' | 'reset' | 'reset-confirm'>('signin');

  const [email, setEmail] = useState('');

  const [password, setPassword] = useState('');

  const [code, setCode] = useState('');

  const [busy, setBusy] = useState(false);

  const [error, setError] = useState('');

  const [notice, setNotice] = useState('');

  async function submit(e: FormEvent) {

    e.preventDefault(); setBusy(true); setError(''); setNotice('');

    try {

      const username = email.trim().toLowerCase();

      if (mode === 'signup') {

        await signUp({ username, password, options: { userAttributes: { email: username } } }); setMode('confirm');

      } else if (mode === 'confirm') {

        await confirmSignUp({ username, confirmationCode: code.trim() }); setMode('signin'); setNotice('Email verified. You can sign in now.');

      } else if (mode === 'reset') {

        await resetPassword({ username }); setMode('reset-confirm');

      } else if (mode === 'reset-confirm') {

        await confirmResetPassword({ username, confirmationCode: code.trim(), newPassword: password }); setMode('signin'); setNotice('Password updated. Sign in with your new password.');

      } else {

        const result = await signIn({ username, password });

        if (result.isSignedIn) onSignedIn((await getCurrentUser()).userId);

        else if (result.nextStep.signInStep === 'CONFIRM_SIGN_UP') setMode('confirm');

        else setError('An additional sign-in step is required. Contact your support team.');

      }

    } catch (err) { setError(message(err)); } finally { setBusy(false); }

  }

  const title = { signin: 'Welcome to the shelf', signup: 'Make yourself at home', confirm: 'Check your inbox', reset: 'Reset your password', 'reset-confirm': 'Choose a new password' }[mode];

  return <Modal title={cloudMode ? title : 'Try the local shelf'} close={close}>

    {!cloudMode ? <div className="demo-auth"><p>This local demo saves listings in this browser. Choose a sample identity to try profiles and sharing. These are not AWS accounts.</p>{['Aarav', 'Ananya'].map(name => <button key={name} className="primary full" onClick={() => onSignedIn(`demo-${name.toLowerCase()}`)}>Continue as {name}<ArrowRight size={17}/></button>)}</div> : <form onSubmit={submit} className="stack">

      <p className="muted">{mode === 'confirm' || mode === 'reset-confirm' ? 'Enter the verification code sent to your email.' : 'A shared local shelf, one good story at a time.'}</p>

      <label>Email<input autoFocus type="email" autoComplete="email" required value={email} onChange={e => setEmail(e.target.value)} /></label>

      {mode !== 'confirm' && mode !== 'reset' && <label>{mode === 'reset-confirm' ? 'New password' : 'Password'}<input type="password" required minLength={10} autoComplete={mode === 'signin' ? 'current-password' : 'new-password'} value={password} onChange={e => setPassword(e.target.value)}/>{mode !== 'signin' && <small>At least 10 characters, including uppercase, lowercase, and a number.</small>}</label>}

      {(mode === 'confirm' || mode === 'reset-confirm') && <label>Verification code<input required inputMode="numeric" autoComplete="one-time-code" value={code} onChange={e => setCode(e.target.value)}/></label>}

      {error && <p role="alert" className="error">{error}</p>}{notice && <p role="status" className="success">{notice}</p>}

      <button className="primary full" disabled={busy}>{busy ? 'Please wait…' : mode === 'signin' ? 'Sign in' : mode === 'signup' ? 'Create account' : mode === 'reset' ? 'Send reset code' : 'Confirm' }<ArrowRight size={16}/></button>

      <div className="auth-links"><button type="button" className="text-button" disabled={busy} onClick={() => { setMode(mode === 'signup' ? 'signin' : 'signup'); setError(''); setNotice(''); }}>{mode === 'signup' ? 'Already have an account? Sign in' : 'New here? Create an account'}</button>

      {mode === 'signin' && <button type="button" className="text-button" onClick={() => { setMode('reset'); setError(''); }}>Forgot password?</button>}

      {mode === 'confirm' && <button type="button" className="text-button" disabled={busy} onClick={async () => { setBusy(true); try { await resendSignUpCode({ username: email.trim().toLowerCase() }); setNotice('A new code is on its way.'); } catch (e) { setError(message(e)); } finally { setBusy(false); } }}>Resend code</button>}</div>

    </form>}

  </Modal>;

}



function Cover({ book, large = false }: { book: Book; large?: boolean }) {

  const [failed, setFailed] = useState(false);

  useEffect(() => setFailed(false), [book.photoUrl]);

  return <div className={`book-cover ${large ? 'large' : ''} cover-${categories.indexOf(book.category as typeof categories[number]) % 5}`}>

    {book.photoUrl && !failed ? <img src={book.photoUrl} width={180} height={250} loading={large ? "eager" : "lazy"} alt={`Cover of ${book.title}`} onError={() => setFailed(true)}/> : <><span className="cover-edition">Winter Shelf collection</span><div className="cover-rule"/><strong className={book.title.length > 30 ? 'long-title' : ''}>{book.title}</strong><span className="cover-author">{book.author}</span><BookOpen className="cover-mark" size={28}/></>}

  </div>;

}



function ListingForm({ profile, onCreated, close, suggestion }: { profile: Profile; onCreated: () => void; close: () => void; suggestion?: Wish | null }) {

  const [busy, setBusy] = useState(false);

  const [error, setError] = useState('');

  const [file, setFile] = useState<File>();

  const [preview, setPreview] = useState('');

  const copyId = useRef(crypto.randomUUID());

  const photoKey = useRef<{ file: File; key: string } | null>(null);

  useEffect(() => {

    if (!file) { setPreview(''); return; }

    const url = URL.createObjectURL(file); setPreview(url); return () => URL.revokeObjectURL(url);

  }, [file]);

  async function submit(e: FormEvent<HTMLFormElement>) {

    e.preventDefault(); const form = new FormData(e.currentTarget); setBusy(true); setError('');

    try {

      const input = Object.fromEntries(['title', 'author', 'category', 'condition', 'pickupLocation', 'availableFrom', 'availableUntil'].map(key => [key, String(form.get(key) ?? '').trim()])) as Omit<BookInput, 'copyId' | 'location'>;

      if (input.availableUntil < input.availableFrom) throw new Error('Return-by date must be on or after availability starts.');

      if (file) {

        if (photoKey.current?.file !== file) photoKey.current = { file, key: await api.upload(file) };

        input.photoKey = photoKey.current.key;

      }

      await api.createBook({ ...input, location: formLocation(form), copyId: copyId.current }, profile); onCreated();

    } catch (err) { setError(message(err)); } finally { setBusy(false); }

  }

  return <Modal title="Give a book its next chapter" close={() => { if (!busy) close(); }}><form className="stack" onSubmit={submit}>

    <p className="muted">One listing is one physical copy. You decide who borrows it.</p>

    <label className="photo-input">{preview ? <img src={preview} alt="Selected book photo"/> : <Upload size={22}/>}<span>{file ? file.name : 'Add a cover photo'}<small>Optional · JPEG, PNG, WebP · up to 5 MB</small></span><input aria-label="Book cover photo" type="file" accept="image/jpeg,image/png,image/webp" disabled={busy} onChange={e => {

      const selected = e.target.files?.[0];

      if (selected && (!['image/jpeg', 'image/png', 'image/webp'].includes(selected.type) || selected.size > 5 * 1024 * 1024 || !selected.size)) { setError('Choose a JPEG, PNG, or WebP under 5 MB.'); e.target.value = ''; return; }

      setFile(selected); setError('');

    }}/></label>

    <label>Book title<input name="title" defaultValue={suggestion?.title} required maxLength={160} placeholder="e.g. The Hobbit"/></label>

    <div className="form-grid"><label>Author<input name="author" defaultValue={suggestion?.author} required maxLength={120} placeholder="Author’s name"/></label><label>Category<select name="category">{categories.map(c => <option key={c}>{c}</option>)}</select></label></div>

    <label>Condition<textarea name="condition" required maxLength={400} rows={2} placeholder="Any notes, highlights, or wear to mention?"/></label>

    <LocationFields location={profile.location}/>

    <label>Public pickup spot<input name="pickupLocation" required maxLength={120} placeholder="e.g. Public library entrance"/><small>Choose a public meeting place rather than a home address.</small></label>

    <div className="form-grid"><label>Available from<input name="availableFrom" type="date" required/></label><label>Return by<input name="availableUntil" type="date" required/></label></div>

    {error && <p className="error" role="alert">{error}</p>}

    <button disabled={busy} className="primary full">{busy ? <><LoaderCircle size={17} className="spin"/>Publishing…</> : <>Add to the shelf<Plus size={17}/></>}</button>

  </form></Modal>;

}



function ProfileForm({ userId, saved, close, profile }: { profile?: Profile | null; userId: string; saved: (profile: Profile) => void; close: () => void }) {

  const [busy, setBusy] = useState(false); const [error, setError] = useState('');

  return <Modal title="What should we call you?" close={close}><form className="stack" onSubmit={async e => {

    e.preventDefault(); const data = new FormData(e.currentTarget); setBusy(true); setError('');

    try { saved(await api.saveProfile(userId, String(data.get('displayName')).trim(), formLocation(data))); } catch (err) { setError(message(err)); } finally { setBusy(false); }

  }}><p className="muted">Your name appears on listings. Choose your home city and area for local wishes and book matches. Existing listings keep their own locations.</p><label>Display name<input autoFocus name="displayName" defaultValue={profile?.displayName} required maxLength={60} pattern=".*\S.*" placeholder="Your first name"/></label><LocationFields location={profile?.location}/>{error && <p className="error" role="alert">{error}</p>}<button className="primary full" disabled={busy}>{busy ? 'Saving…' : 'Join the shelf'}<ArrowRight size={16}/></button></form></Modal>;

}



function BookLocationEditor({ book, userId, saved }: { book: Book; userId: string; saved: (book: Book) => void }) {

  const [busy, setBusy] = useState(false); const [error, setError] = useState('');

  return <form className="stack" onSubmit={async event => {event.preventDefault(); const data = new FormData(event.currentTarget); setBusy(true); setError(''); try {saved(await api.updateBookLocation(book.copyId, formLocation(data), userId));} catch(error) {setError(message(error));} finally {setBusy(false);} }}><p className="muted">Set this copy’s location so nearby readers can find it. Changes are available while the copy has no reservation or waitlist hold.</p><LocationFields location={book.location}/>{error && <p className="error" role="alert">{error}</p>}<button className="secondary" disabled={busy}>{busy ? 'Saving…' : 'Save copy location'}</button></form>;

}



export default function App() {

  const [userId, setUserId] = useState<string | null>(null);

  const [profile, setProfile] = useState<Profile | null>(null);

  const [profileLoading, setProfileLoading] = useState(cloudMode);

  const [profileLoaded, setProfileLoaded] = useState(false);

  const [scope, setScope] = useState<BrowseLocation | undefined>(() => { const p = new URLSearchParams(location.search); return p.get('state') ? {state:p.get('state')!, city:p.get('city') || undefined, area:p.get('area') || undefined} : undefined; });

  const [nearby, setNearby] = useState<NearbySearch>();
  const [nearbyReset, setNearbyReset] = useState(0);
  const [books, setBooks] = useState<Book[]>([]);

  const [cursor, setCursor] = useState<string>();

  const [query, setQuery] = useState(() => new URLSearchParams(location.search).get('q') ?? '');

  const [category, setCategory] = useState(() => { const value = new URLSearchParams(location.search).get('category'); return value && categories.includes(value as typeof categories[number]) ? value : 'All books'; });

  const [availableOnly, setAvailableOnly] = useState(() => new URLSearchParams(location.search).get('available') === '1');

  const [sort, setSort] = useState(() => new URLSearchParams(location.search).get('sort') === 'title' ? 'title' : 'recent');

  const [mine, setMine] = useState(false);

  const [loanView, setLoanView] = useState<'borrowing' | 'incoming' | null>(null);

  const [discoveryView, setDiscoveryView] = useState<DiscoveryView | null>(() => { const view = new URLSearchParams(location.search).get('wishes'); return ['board', 'mine', 'inbox'].includes(view ?? '') ? view as DiscoveryView : null; });

  const [wishListing, setWishListing] = useState<Wish | null>(null);

  const [showNotifications, setShowNotifications] = useState(false);

  const [unreadMatches, setUnreadMatches] = useState('');

  const refreshMatches = useCallback(() => {

    if (!profile) { setUnreadMatches(''); return; }

    void Promise.all([discoveryApi.notifications(profile), alertsApi.list(profile)]).then(([matches, activity]) => { const count = matches.notifications.filter(item => !item.readAt && item.available && item.wishOpen).length + activity.alerts.filter(item => !item.readAt && item.current).length; setUnreadMatches(count ? `${count}${matches.nextCursor || activity.nextCursor ? '+' : ''}` : ''); }).catch(() => {});

  }, [profile]);

  useEffect(() => { refreshMatches(); if (!profile) return; const timer = setInterval(refreshMatches, 60000); return () => clearInterval(timer); }, [profile, refreshMatches]);

  const [recentLoan, setRecentLoan] = useState<Loan | null>(null);

  const [loading, setLoading] = useState(false);

  const [ready, setReady] = useState(!cloudMode);

  const [error, setError] = useState('');

  const [notice, setNotice] = useState('');

  const [modal, setModal] = useState<'auth' | 'profile' | 'listing' | 'waitlist' | null>(null);

  const [journeyFocus, setJourneyFocus] = useState(false);

  const [selected, setSelected] = useState<Book | null>(null);

  useEffect(() => { if (!selected) setJourneyFocus(false); }, [selected]);

  const loadId = useRef(0);
  const bookRequest = useRef<AbortController | null>(null);
  useEffect(() => () => {bookRequest.current?.abort();}, []);

  const load = useCallback(async (id: string | null, onlyMine: boolean, next?: string) => {

    const generation = ++loadId.current; bookRequest.current?.abort(); const controller = new AbortController(); bookRequest.current = controller; setLoading(true); setError('');

    try {

      if ((!onlyMine && !scope && !nearby) || (cloudMode && !id)) { setBooks([]); setCursor(undefined); return; }

      const result = await api.books(id ?? '', onlyMine, next, scope, nearby, controller.signal);

      if (generation !== loadId.current) return;

      setBooks(previous => [...new Map((next ? [...previous, ...result.books] : result.books).map(book => [book.copyId, book])).values()]); setCursor(result.nextCursor);

    } catch (err) { if (generation === loadId.current) setError(message(err)); }

    finally { if (generation === loadId.current) setLoading(false); }

  }, [scope, nearby]);

  const acceptUser = useCallback(async (id: string) => {

    setModal(null); setUserId(id); setProfile(null); setProfileLoading(true); setProfileLoaded(false);

    try { const result = await api.profile(id); setProfile(result); setProfileLoaded(true); if (result?.location) setScope(previous => previous ?? {state:result.location!.state, city:result.location!.city}); if (!result?.location) setModal('profile'); }

    catch (err) { setError(message(err)); }

    finally { setProfileLoading(false); }

  }, []);

  useEffect(() => {

    if (cloudMode) getCurrentUser().then(user => acceptUser(user.userId)).catch(() => {}).finally(() => { setReady(true); setProfileLoading(false); });

  }, [acceptUser]);

  useEffect(() => { setBooks([]); setCursor(undefined); if (ready) void load(userId, mine); }, [userId, mine, ready, load]);

  useEffect(() => {

    if (!notice) return; const timer = setTimeout(() => setNotice(''), 5000); return () => clearTimeout(timer);

  }, [notice]);

  const catalogBooks = nearby && !mine ? nearbyBooks(books,nearby) : books;
  const filtered = catalogBooks.filter(b => (category === 'All books' || b.category === category) && (!availableOnly || (b.status === 'AVAILABLE' && !b.waitlistHeld)) && `${b.title} ${b.author}`.toLowerCase().includes(query.toLowerCase().trim())).sort((a, b) => sort === 'title' ? a.title.localeCompare(b.title) : sort === 'distance' && nearby && !mine ? (a.distanceKm ?? Infinity) - (b.distanceKm ?? Infinity) : b.createdAt.localeCompare(a.createdAt));

  const featured = catalogBooks.find(book => book.status === 'AVAILABLE' && !book.waitlistHeld && book.ownerId !== userId && book.category === 'Fantasy') ?? catalogBooks.find(book => book.status === 'AVAILABLE' && !book.waitlistHeld && book.ownerId !== userId);

  async function openBook(book: Book) {

    setError(''); try { setSelected(await api.book(book.copyId)); } catch (err) { setError(message(err)); }

  }

  useEffect(() => {

    const url = new URL(location.href);

    for (const [key, value] of Object.entries({ state:scope?.state ?? '', city:scope?.city ?? '', area:scope?.area ?? '', q: query.trim(), category: category === 'All books' ? '' : category, available: availableOnly ? '1' : '', sort: sort === 'title' ? 'title' : '', wishes: discoveryView ?? '' })) {

      if (value) url.searchParams.set(key, value); else url.searchParams.delete(key);

    }

    history.replaceState(null, '', url);

  }, [query, category, availableOnly, sort, discoveryView, scope]);

  async function logout() {

    try { if (cloudMode) await signOut(); ++loadId.current; bookRequest.current?.abort(); setNearby(undefined); setNearbyReset(n=>n+1); setSort(previous=>previous==='distance'?'recent':previous); setUserId(null); setProfile(null); setProfileLoaded(false); setProfileLoading(false); setMine(false); setLoanView(null); setDiscoveryView(null); setShowNotifications(false); setWishListing(null); setUnreadMatches(''); setRecentLoan(null); setSelected(null); setNotice('You’ve signed out. See you on the shelf.'); }

    catch (err) { setError(message(err)); }

  }

  function listBook() {

    if (!ready || profileLoading) return;

    if (userId && !profileLoaded) { setError('Your profile could not be loaded. Refresh and try again.'); return; }

    setWishListing(null); setModal(!userId ? 'auth' : !profile?.location ? 'profile' : 'listing');

  }

  if (configError) return <main className="config-error"><h1>Finish connecting Winter Shelf</h1><p>Set all three environment variables: VITE_API_URL, VITE_USER_POOL_ID, and VITE_USER_POOL_CLIENT_ID. Restart the dev server after updating them.</p></main>;

  return <>

    <a className="skip-link" href="#main-content">Skip to content</a>

    <div className="season-bar"><Snowflake size={13}/><span>A good book makes the break a little warmer.</span><span className="season-label">A local book exchange</span></div>

    <header className="site-header"><a href="#" className="brand" aria-label="Winter Shelf home" onClick={() => { setMine(false); setLoanView(null); setDiscoveryView(null); setShowNotifications(false); setCategory('All books'); setQuery(''); }}><span className="brand-icon"><BookOpen size={23}/></span><span>Winter Shelf<span className="brand-dot">.</span></span></a>

      <nav aria-label="Main navigation"><button className={!showNotifications && !!showNotifications && mine && !loanView && !discoveryView ? 'nav-link active' : 'nav-link'} onClick={() => { setMine(false); setLoanView(null); setDiscoveryView(null); setShowNotifications(false); }}>Explore books</button><button disabled={!ready || profileLoading} className={!showNotifications && mine && !loanView && !discoveryView ? 'nav-link active' : 'nav-link'} onClick={() => { if (userId) { setMine(true); setLoanView(null); setDiscoveryView(null); setShowNotifications(false); } else setModal('auth'); }}>My shelf</button><button disabled={!ready || profileLoading || (!!userId && !profileLoaded)} className={loanView && !discoveryView ? 'nav-link active' : 'nav-link'} onClick={() => { if (!userId) setModal('auth'); else if (!profile) setModal('profile'); else { setDiscoveryView(null); setShowNotifications(false); setLoanView('borrowing'); } }}>Requests</button><button className={discoveryView ? "nav-link active" : "nav-link"} disabled={!ready || profileLoading || (!!userId && !profileLoaded)} onClick={() => { if (!userId) setModal("auth"); else if (!profile) setModal("profile"); else { setLoanView(null); setShowNotifications(false); setDiscoveryView("board"); } }}>Wishes</button></nav>

      <div className="header-actions">{userId ? <><button className="icon-button match-bell" aria-label={unreadMatches ? `Notifications, ${unreadMatches} unread` : "Notifications"} disabled={!profile || profileLoading} onClick={() => { setLoanView(null); setDiscoveryView(null); setShowNotifications(true); }}><Bell size={18}/>{unreadMatches && <span className="notification-count">{unreadMatches}</span>}</button><button className="text-button" onClick={() => setModal('profile')} aria-label="Edit profile and location">Hi, {profile?.displayName ?? 'reader'}</button><button className="icon-button" onClick={logout} aria-label="Sign out"><LogOut size={18}/></button></> : <button className="text-button signin" disabled={!ready} onClick={() => setModal('auth')}>Sign in <ArrowUpRight size={15}/></button>}<button className="primary small" disabled={!ready || profileLoading} onClick={listBook}><Plus size={16}/><span>List a book</span></button></div>

    </header>

    <main id="main-content" tabIndex={-1}>

      {!cloudMode && <div className="demo-banner"><span className="status-dot"/><strong>Local demo</strong><span>Sample books · saved in this browser · no AWS connection</span></div>}

      <LocationBrowser key={JSON.stringify(scope)} scope={scope} nearbyActive={!!nearby && !mine && !loanView && !discoveryView && !showNotifications} apply={value => {setNearby(undefined);setNearbyReset(n=>n+1);setScope(value);setSort(previous=>previous==='distance'?'recent':previous);}}/>
      {!mine && !loanView && !discoveryView && !showNotifications && <NearbyFilter key={nearbyReset} value={nearby} canSearch={!!userId || !cloudMode} signIn={()=>setModal('auth')} change={value=>{setNearby(value);setSort(value?'distance':'recent');}}/>}

      {showNotifications && profile && <NotificationCenter openCopy={async id => { setSelected(await api.book(id)); }} openWaitlist={() => setModal('waitlist')} profile={profile} changed={refreshMatches} openMatches={() => { setShowNotifications(false); setDiscoveryView('inbox'); }} openRequest={async id => { const loan = await alertsApi.loan(id, profile); setRecentLoan(loan); setShowNotifications(false); setDiscoveryView(null); setLoanView(loan.ownerId === profile.userId ? 'incoming' : 'borrowing'); }}/>}

      {!showNotifications && discoveryView && !profile && <section className="requests-panel"><div className="empty"><BookOpen size={32}/><h2>Your local wish board is waiting.</h2><p>{profileLoading ? 'Opening your profile…' : 'Sign in and complete your profile to post wishes and discover matching copies.'}</p><button className="primary" disabled={profileLoading || !ready || (!!userId && !profileLoaded)} onClick={() => setModal(userId ? 'profile' : 'auth')}>{userId ? 'Complete your profile' : 'Sign in to explore'}</button></div></section>}

      {!showNotifications && discoveryView && profile && <Wishlist scope={scope} profile={profile} view={discoveryView} changeView={setDiscoveryView} changed={refreshMatches} listCopy={wish => { setWishListing(wish); setModal('listing'); }} openBook={async copyId => { setSelected(await api.book(copyId)); }}/>}

      {!showNotifications && !discoveryView && loanView && profile && <RequestsPanel viewJourney={async copyId => { const copy = await api.book(copyId); setJourneyFocus(true); setSelected(copy); }} profile={profile} incoming={loanView === 'incoming'} changeTab={incoming => setLoanView(incoming ? 'incoming' : 'borrowing')} initialLoan={recentLoan} changed={() => { void load(userId, mine); refreshMatches(); }}/ >}

      {!showNotifications && !loanView && !discoveryView && <>

      {!mine && <section className="hero">

        <div className="hero-copy"><span className="season-tag"><Snowflake size={15} aria-hidden="true"/>The winter reading room</span><h1>Good books.<br/>Better shared.</h1><p>Your next read might be on a shelf across your city. Borrow a copy, meet its reader, and give a story somewhere new to go.</p><div className="hero-buttons"><a className="primary hero-cta" href="#shelf">Explore the shelf<ArrowRight size={18} aria-hidden="true"/></a><button className="text-button" onClick={listBook}>Share a book<Plus size={17} aria-hidden="true"/></button></div><div className="hero-note"><span className="note-line"/>Fewer new purchases. More well-loved pages.</div></div>

        <div className="reading-room"><div className="room-window" aria-hidden="true"><i/><i/><i/><i/><i/><i/></div><div className="room-caption"><BookOpen size={18} aria-hidden="true"/><span>A shelf worth staying in for</span></div>{featured ? <button className="featured-book" onClick={() => void openBook(featured)} aria-label={`Discover ${featured.title}`}><Cover book={featured} large/><span className="featured-info"><span>From the local collection</span><strong>{featured.title}</strong><span>Shared by {featured.ownerName}</span><span className="featured-link">Take a closer look<ArrowUpRight size={17} aria-hidden="true"/></span></span></button> : <div className="room-still-life" aria-hidden="true"><div className="still-book"><BookOpen size={36}/><span>A season<br/>for stories.</span><small>Winter Shelf</small></div><div className="book-stack"><i/><i/><i/></div></div>}<span className="room-footnote"><span className="status-dot"/>Borrow nearby. Read somewhere cosy.</span></div>

      </section>}

      {!mine && <section className="how-strip" aria-label="How borrowing works"><span><span className="step-number">1</span><span><strong>Find a book</strong>Request a copy for the dates you need.</span></span><span><span className="step-number">2</span><span><strong>Make the exchange</strong>Get approval. Meet up with your pickup code.</span></span><span><span className="step-number">3</span><span><strong>Pass the story on</strong>Return it, ready for the next reader.</span></span></section>}

      <section className="catalog" id="shelf"><div className="section-heading"><div><div className="eyebrow">{mine ? 'Your collection' : 'The shared collection'}</div><h2>{mine ? 'On your shelf' : 'Find your next chapter'}</h2><p>{mine ? 'The copies you’ve shared, and where their stories go next.' : 'A small discovery. A whole new world to get lost in.'}</p></div><div className="waitlist-heading-actions">{profile && <button className="secondary" onClick={() => setModal('waitlist')}>My waitlist</button>}<button className="refresh-button" aria-label="Refresh shelf" disabled={loading} onClick={() => load(userId, mine)}><RefreshCw size={15} className={loading ? 'spin' : ''}/><span>Refresh shelf</span></button></div></div>

      <div className="filter-bar"><div className="search-field"><Search size={19} aria-hidden="true"/><input type="search" aria-label="Search loaded books by title or author" placeholder="A title, an author, a new adventure…" value={query} onChange={e => setQuery(e.target.value)}/>{query && <button className="icon-button" aria-label="Clear search" onClick={() => setQuery('')}><X size={16}/></button>}</div><label className="availability-toggle"><input type="checkbox" checked={availableOnly} onChange={e => setAvailableOnly(e.target.checked)}/><span>Available now</span></label><label className="sort-select"><span className="sr-only">Sort books</span><select aria-label="Sort books" value={sort === 'distance' && (!nearby || mine) ? 'recent' : sort} onChange={e => setSort(e.target.value)}>{nearby && !mine && <option value="distance">Nearest first (loaded books)</option>}<option value="recent">Recently shared</option><option value="title">Title: A to Z</option></select><ChevronDown size={16} aria-hidden="true"/></label></div>

      <div className="collection-navigation"><div className="category-tabs" role="group" aria-label="Book categories">{['All books', ...categories].map(item => <button key={item} aria-pressed={category === item} onClick={() => setCategory(item)}>{item}</button>)}</div><span className="result-count" role="status">{cloudMode && !userId ? 'Your local collection' : `${filtered.length} ${filtered.length === 1 ? 'book' : 'books'}${cursor ? ' loaded' : ''}`}</span></div>

      {nearby && !mine && <p className="muted search-note">Distances and nearest sorting apply to loaded nearby books.{cursor ? ' Load more to check the remaining nearby shelves.' : ''}</p>}
      {cursor && (query || category !== 'All books' || availableOnly) && <p className="muted search-note">Filters apply to loaded books. Load more below to search further.</p>}

      {error && <div className="error error-banner" role="alert">{error}<button className="text-button" onClick={() => userId && !profileLoaded ? acceptUser(userId) : load(userId, mine)}>Try again</button></div>}

      {!ready || (loading && !books.length) ? <div className="empty"><LoaderCircle className="spin"/><p>Opening the shelf…</p></div> : cloudMode && !userId ? <div className="empty"><Library size={34}/><h3>Your local shelf is waiting.</h3><p>Sign in to discover books shared by your community.</p><button className="primary" onClick={() => setModal('auth')}>Sign in to explore<ArrowRight size={16}/></button></div> : filtered.length ? <div className="book-grid">{filtered.map(book => <button className="book-card" key={book.copyId} onClick={async () => {

        setError(''); try { setSelected(await api.book(book.copyId)); } catch (err) { setError(message(err)); }

      }}><div className="cover-wrap"><Cover book={book}/><span className={`available ${book.status === 'RESERVED' ? 'reserved' : ''}`}><span/>{book.status === 'AVAILABLE' ? book.waitlistHeld ? 'Waitlist hold' : 'Available' : book.status === 'RESERVED' ? 'Reserved' : 'Borrowed'}</span><span className="card-arrow"><ArrowUpRight size={18}/></span></div><div className="book-meta"><span className="book-category">{book.category}</span><h3>{book.title}</h3><p>{book.author}</p><div className="card-location"><MapPin size={13} aria-hidden="true"/><span>{locationLabel(book.location)}</span></div>{nearby && !mine && book.distanceKm !== undefined && <p className="book-distance">About {book.distanceKm < 0.1 ? '0.1' : book.distanceKm.toFixed(1)} km away · {book.geoPoint?.basis === 'area' ? 'area center' : 'city center'}</p>}<div className="book-owner"><span className="owner-avatar">{book.ownerName[0]}</span><span>{book.ownerName}</span></div></div></button>)}</div> : <div className="empty"><BookOpen size={34}/><h3>{nearby && !mine ? cursor ? 'More nearby shelves to check.' : 'No matching books nearby yet.' : !scope && !mine ? 'Find a shelf near you.' : cursor ? 'More shelves to check.' : query || category !== 'All books' || availableOnly ? 'No matches on this shelf yet.' : mine ? 'Your shelf starts with one book.' : 'Be the first to share a story.'}</h3><p>{nearby && !mine ? cursor ? 'Load more to check the remaining nearby shelves.' : 'Try a larger distance or clear Near me to browse by city. Books need a resolved area or city center to appear here.' : !scope && !mine ? 'Choose a state above, then narrow to your city or area.' : cursor ? 'Load more books to keep looking in this location.' : query || category !== 'All books' || availableOnly ? 'Try a different search or clear your filters to see more books.' : 'Have something you loved reading? Give it a new reader.'}</p>{(query || category !== 'All books' || availableOnly) && <button className="secondary" onClick={() => { setQuery(''); setCategory('All books'); setAvailableOnly(false); }}>Clear filters</button>}{!query && category === 'All books' && !availableOnly && <button className="primary" onClick={listBook}><Plus size={16}/>List a book</button>}</div>}

      {cursor && <div className="load-more"><button className="secondary" disabled={loading} onClick={() => load(userId, mine, cursor)}>{loading ? 'Loading…' : nearby && !mine ? 'Load more nearby books' : 'Load more books'}</button></div>}

      </section>

      <section className="share-banner"><div><span className="share-bookmark" aria-hidden="true"><BookOpen size={28}/></span><h2>Some stories deserve<br/>another reader.</h2><p>That book you loved? Someone nearby<br/>is looking for their next favourite.</p></div><button className="primary" onClick={listBook}>Give a book its next chapter<Plus size={18}/></button></section>

      </>}

    </main>

    <footer><a className="brand" href="#"><BookOpen size={20}/>Winter Shelf.</a><span>Made for slower days and shared stories.</span><span>Local collection · Winter 2026</span></footer>

    {notice && <div className="toast" role="status"><Check size={18}/>{notice}</div>}

    {modal === 'auth' && <Auth close={() => setModal(null)} onSignedIn={id => void acceptUser(id)}/>}

    {modal === 'profile' && userId && <ProfileForm profile={profile} userId={userId} close={() => setModal(null)} saved={p => { setProfile(p); setProfileLoaded(true); setScope(p.location ? {state:p.location.state, city:p.location.city} : undefined); setModal(null); setNotice(`Welcome to the shelf, ${p.displayName}.`); }}/>}

    {modal === 'waitlist' && profile && <Modal title="Your book waitlist" close={() => setModal(null)}><MyWaitlist profile={profile} changed={refreshMatches} openCopy={async id => { const copy = await api.book(id); setModal(null); setSelected(copy); }}/></Modal>}

    {modal === 'listing' && profile && <ListingForm profile={profile} suggestion={wishListing} close={() => setModal(null)} onCreated={() => { setModal(null); setQuery(''); setCategory('All books'); void load(userId, mine); setNotice('Your book is on the shelf. A new chapter awaits.'); }}/ >}

    {selected && <Modal title="A closer look" close={() => setSelected(null)}><div className="detail"><Cover book={selected} large/><div><span className="book-category">{selected.category}</span><h2>{selected.title}</h2><p className="muted">by {selected.author}</p><div className="detail-owner"><span className="owner-avatar">{selected.ownerName[0]}</span>Shared by {selected.ownerName}</div><p className="detail-fact"><MapPin size={17}/>{locationLabel(selected.location)}</p><h3>About this copy</h3><p>{selected.condition}</p><p className="detail-fact"><MapPin size={17}/>{selected.pickupLocation}</p><p className="detail-fact"><CalendarDays size={17}/>{formatDate(selected.availableFrom)} – {formatDate(selected.availableUntil)}</p></div></div>

      {selected.ownerId === userId ? <div className="owner-copy"><p className="muted">This is your copy. Manage its borrowing requests from your inbox.</p><button className="primary full" onClick={() => { setSelected(null); setDiscoveryView(null); setShowNotifications(false); setLoanView('incoming'); }}>View incoming requests<ArrowRight size={16}/></button></div> : selected.status !== 'AVAILABLE' || selected.waitlistHeld ? <div className="coming-next"><BookOpen size={18}/><p>{selected.waitlistHeld ? 'This copy is held for its waitlist. Check your offer or join the queue below.' : `This copy is ${selected.status === 'RESERVED' ? 'reserved for another reader' : 'currently borrowed'}. Join the queue below for a timed offer.`}</p></div> : profileLoading || (!!userId && !profileLoaded) ? <p className="muted">Your profile is loading. Refresh the page if it does not appear.</p> : !profile ? <button className="primary full" onClick={() => { setSelected(null); setModal(userId ? 'profile' : 'auth'); }}>{userId ? 'Complete your profile to request' : 'Sign in to request this copy'}<ArrowRight size={16}/></button> : <BorrowForm book={selected} profile={profile} created={loan => { setRecentLoan(loan); setSelected(null); setDiscoveryView(null); setShowNotifications(false); setLoanView('borrowing'); setNotice('Request sent. The owner will review your dates.'); }}/ >}

      {profile && <CopyWaitlist claimed={loan => { setRecentLoan(loan); setSelected(null); setDiscoveryView(null); setShowNotifications(false); setLoanView('borrowing'); setNotice('Offer claimed. The copy is held while the owner reviews your dates.'); }} book={selected} profile={profile} changed={refreshMatches} viewMine={() => { setSelected(null); setModal('waitlist'); }} refreshBook={async () => { setSelected(await api.book(selected.copyId)); }}/>}

      {selected.ownerId === userId && <BookLocationEditor key={selected.copyId} book={selected} userId={userId!} saved={book => {setSelected(book); void load(userId, mine);}}/>}

      <BookJourney key={selected.copyId} copyId={selected.copyId} focusOnLoad={journeyFocus}/>

    </Modal>}

  </>;

}

