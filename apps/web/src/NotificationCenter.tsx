import { NotificationPreferences } from './NotificationPreferences';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowUpRight, Bell, CalendarClock, Check, RefreshCw } from 'lucide-react';
import { alertsApi, cloudMode } from './api';
import { alertLabels, type LoanAlert } from '../../../shared/notification-rules';
import type { Profile } from './types';
const time = (date: string) => new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' }).format(new Date(date));
export function NotificationCenter({ profile, changed, openRequest, openMatches, openCopy, openWaitlist }: { profile: Profile; changed: () => void; openRequest: (id: string) => Promise<void>; openMatches: () => void; openCopy: (id: string) => Promise<void>; openWaitlist: () => void }) {
  const [rows, setRows] = useState<LoanAlert[]>([]); const [cursor, setCursor] = useState<string>();
  const [loading, setLoading] = useState(false); const [busy, setBusy] = useState<string>(); const [error, setError] = useState(''); const [unread, setUnread] = useState(false);
  const generation = useRef(0);
  const load = useCallback(async (next?: string) => {
    const id = ++generation.current; setLoading(true); setError('');
    try { const result = await alertsApi.list(profile, next); if (id !== generation.current) return;
      setRows(previous => next ? [...previous, ...result.alerts.filter(row => !previous.some(item => item.notificationId === row.notificationId))] : result.alerts); setCursor(result.nextCursor); changed();
    } catch (e) { if (id === generation.current) setError(e instanceof Error ? e.message : 'Could not load notifications.'); }
    finally { if (id === generation.current) setLoading(false); }
  }, [profile, changed]);
  useEffect(() => { void load(); const timer = setInterval(() => { if (!document.hidden) void load(); }, 60000); return () => { clearInterval(timer); ++generation.current; }; }, [load]);
  async function act(item: LoanAlert, open = false) {
    setBusy(item.notificationId); setError('');
    try { await alertsApi.markRead(item.notificationId); setRows(previous => previous.map(row => row.notificationId === item.notificationId ? { ...row, readAt: row.readAt ?? new Date().toISOString() } : row)); changed(); if (open) { if (item.kind.startsWith('WAITLIST_')) await openCopy(item.copyId); else if (item.loanId) await openRequest(item.loanId); } }
    catch (e) { setError(e instanceof Error ? e.message : 'Please try again.'); } finally { setBusy(undefined); }
  }
  const visible = unread ? rows.filter(row => !row.readAt && row.current) : rows;
  return <section className="requests-panel notification-center" aria-labelledby="alerts-heading" aria-busy={loading}>
    <div className="section-heading"><div><div className="eyebrow">Your reading plans, together</div><h2 id="alerts-heading">A little nudge, right on time.</h2><p>Pickup updates, waitlist offers and return reminders, all in one place.</p></div><div className="waitlist-heading-actions"><button className="secondary" onClick={openWaitlist}>My waitlist</button><button className="secondary" onClick={openMatches}>Book matches<ArrowUpRight size={16}/></button></div></div>
    <NotificationPreferences profile={profile}/>
    <div className="wish-intro"><CalendarClock size={24}/><p>Unclaimed waitlist offers get a reminder about an hour before expiry. Pickup reminders arrive about an hour before a confirmed meeting. Return reminders arrive at 9 am IST the day before, on the due date, and once when overdue. A late arrangement gets the relevant reminder shortly after it is saved.{!cloudMode && ' In this local demo, reminders are checked when you open the app.'}</p></div>
    <div className="wish-toolbar"><div className="request-tabs" role="group" aria-label="Notification filter"><button className={!unread ? 'selected' : ''} aria-pressed={!unread} onClick={() => setUnread(false)}>All updates</button><button className={unread ? 'selected' : ''} aria-pressed={unread} onClick={() => setUnread(true)}>Unread & current</button></div><button className="icon-button" aria-label="Refresh notifications" disabled={loading || !!busy} onClick={() => void load()}><RefreshCw size={17} className={loading ? 'spin' : ''}/></button></div>
    {error && <p className="error" role="alert">{error}</p>}
    <div className="match-list">{visible.map(item => <article key={item.notificationId} className={`match-card alert-card ${!item.readAt && item.current ? 'unread' : ''}`}>
      <span className="match-icon"><Bell size={20}/></span><div><div className="match-state"><span>{alertLabels[item.kind]}</span>{!item.current ? <span>Earlier update</span> : !item.readAt && <span className="new-match">Unread</span>}</div><h3>{item.title}</h3>
      <p>{item.actorName && `${item.actorName} · `}{item.kind === 'WAITLIST_OFFER_EXPIRING' ? 'Your exclusive offer is ending soon. Claim this copy before the deadline or pass it to the next reader.' : item.kind === 'WAITLIST_OFFER' ? 'Your turn to borrow this copy. Claim before the deadline; the owner will review your dates.' : item.kind === 'WAITLIST_AVAILABLE' ? item.copyAvailable ? 'A copy you are waiting for is available. Choose dates and send a borrowing request to its owner.' : 'This copy’s availability has changed. Open it to check its current status.' : item.kind === 'EXTENSION_REQUESTED' ? `Review a request to return this copy on ${item.requestedDueDate}. The current deadline stays in force until approval.` : item.kind === 'EXTENSION_APPROVED' ? `Your new return deadline is ${item.dueDate}. Reminders follow this date.` : item.kind === 'EXTENSION_DECLINED' ? `The owner declined the extension. Return by ${item.dueDate}.` : item.kind === 'PICKUP_REMINDER' ? 'Your confirmed pickup is coming up. Check the time and place below.' : item.kind === 'PICKUP_PROPOSED' ? 'A new time and place is ready for your review.' : item.kind === 'PICKUP_CONFIRMED' ? 'Your pickup arrangements are confirmed.' : item.kind === 'RETURN_CONFIRMED' ? 'The owner received your copy. You can now leave a reader note.' : item.kind === 'REQUEST_RECEIVED' ? 'Review this reader’s borrowing request.' : item.kind === 'REQUEST_DECLINED' ? 'The owner declined this request.' : item.kind === 'RESERVATION_CANCELLED' ? 'This reservation has been cancelled.' : item.kind === 'PICKUP_COMPLETED' ? 'Enjoy your next read. Keep the return date in mind.' : item.kind === 'REQUEST_APPROVED' ? 'Arrange a public pickup with the owner.' : `Return by ${item.dueDate}. Open the request to check the details.`}</p>
      {item.offerExpiresAt && <p>Claim by {time(item.offerExpiresAt)} IST</p>}{item.meetingAt && <p>{time(item.meetingAt)} IST · {item.meetingLocation}</p>}<small>{time(item.createdAt)} IST</small></div>
      <div className="alert-actions">{(item.requestAvailable || item.kind.startsWith('WAITLIST_')) && <button className="secondary" disabled={!!busy} onClick={() => void act(item, true)}>{item.kind.startsWith('WAITLIST_') ? 'View copy' : 'View request'}<ArrowUpRight size={15}/></button>}{!item.readAt && <button className="text-button" disabled={!!busy} onClick={() => void act(item)}><Check size={14}/>Mark read</button>}</div>
    </article>)}</div>
    {!loading && !visible.length && <div className="empty"><Bell size={30}/><h3>{unread ? 'You’re all caught up.' : 'Your next chapter starts here.'}</h3><p>{unread ? 'There are no unread current updates on this page.' : 'Borrow a book to see request updates, pickup plans, and return reminders here.'}</p></div>}
    {cursor && <button className="secondary load-more" disabled={loading || !!busy} onClick={() => void load(cursor)}>{loading ? 'Loading…' : 'Load older updates'}</button>}
    <p className="muted alert-footnote">Updates refresh every minute while this page is open. The bell counts current unread updates and book matches from their latest pages.</p>
  </section>;
}
