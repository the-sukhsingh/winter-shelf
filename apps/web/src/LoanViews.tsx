import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { ArrowRight, CalendarDays, Check, Inbox, LoaderCircle, MapPin, RefreshCw, X } from 'lucide-react';
import { api } from './api';
import { campusToday, loanDateProblem, loanDue } from '../../../shared/loan-rules';
import type { Book, Loan, LoanAction, Profile } from './types';
import { PickupCoordination } from './PickupCoordination';
import { ReaderNote } from './BookJourney';
import { HandoverControls } from './HandoverControls';
import { LoanExtensions } from './LoanExtensions';

const errorMessage = (error: unknown) => error instanceof Error ? error.message : 'Something went wrong. Please try again.';
const dateLabel = (value: string) => new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(`${value}T12:00:00`));
export const statusLabel = (status: string) => ({ REQUESTED: 'Awaiting owner', APPROVED: 'Reserved for pickup', DECLINED: 'Declined', CANCELLED: 'Cancelled', BORROWED: 'Borrowed', RETURNED: 'Returned' }[status] ?? status);
function dueLabel(loan: Loan, today: string): string {
  const due = loanDue(loan, today); const days = Math.abs(due.daysUntilDue ?? 0); const unit = days === 1 ? 'day' : 'days';
  return due.dueStatus === 'DUE_TODAY' ? 'Due today' : due.dueStatus === 'OVERDUE' ? `Overdue by ${days} ${unit}` : `Due in ${days} ${unit}`;
}

export function BorrowForm({ book, profile, created, offerId }: { book: Book; profile: Profile; created: (loan: Loan) => void; offerId?: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const loanId = useRef(crypto.randomUUID());
  const earliest = [campusToday(), book.availableFrom].sort().at(-1)!;
  if (earliest > book.availableUntil) return <div className="coming-next"><p>This copy’s availability window has ended.</p></div>;
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault(); const data = new FormData(e.currentTarget); setBusy(true); setError('');
    try {
      const pickupDate = String(data.get('pickupDate')); const dueDate = String(data.get('dueDate'));
      const problem = loanDateProblem(pickupDate, dueDate, book);
      if (problem) throw new Error(problem);
      created(await api.requestBook({ loanId: loanId.current, copyId: book.copyId, pickupDate, dueDate, ...(offerId ? { offerId } : {}) }, profile));
    } catch (err) { setError(errorMessage(err)); } finally { setBusy(false); }
  }
  return <form className="stack borrow-form" onSubmit={submit}>
    <div><h3>{offerId ? 'Your copy is waiting.' : 'Make time for a good book.'}</h3><p className="muted">{offerId ? 'Choose your dates and claim before the deadline. The copy stays held while the owner reviews your request.' : 'Choose your dates. The copy is reserved only after its owner approves.'}</p></div>
    <div className="form-grid"><label>Pickup date<input name="pickupDate" type="date" min={earliest} max={book.availableUntil} defaultValue={earliest} required/></label><label>Return date<input name="dueDate" type="date" min={earliest} max={book.availableUntil} defaultValue={book.availableUntil} required/></label></div>
    {error && <p role="alert" className="error">{error}</p>}
    <button className="primary full" disabled={busy}>{busy ? <><LoaderCircle className="spin" size={16}/>Sending request…</> : <>{offerId ? 'Claim this offer' : 'Request this copy'}<ArrowRight size={16}/></>}</button>
  </form>;
}

export function RequestsPanel({ profile, incoming, changeTab, initialLoan, changed, viewJourney }: { profile: Profile; incoming: boolean; changeTab: (incoming: boolean) => void; initialLoan: Loan | null; changed: () => void; viewJourney: (copyId: string) => Promise<void> }) {
  const [rows, setRows] = useState<Loan[]>([]);
  const [cursor, setCursor] = useState<string>();
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [today, setToday] = useState(campusToday());
  const [filter, setFilter] = useState('all');
  useEffect(() => { const timer = setInterval(() => setToday(campusToday()), 60000); return () => clearInterval(timer); }, []);
  useEffect(() => setFilter('all'), [incoming, initialLoan?.loanId]);
  const generation = useRef(0);
  const load = useCallback(async (next?: string) => {
    const id = ++generation.current; setLoading(true); setError('');
    try {
      const result = await api.loans(profile.userId, incoming, next);
      if (id !== generation.current) return;
      setRows(previous => next ? [...previous, ...result.loans.filter(l => !previous.some(p => p.loanId === l.loanId))] : result.loans);
      setCursor(result.nextCursor);
    } catch (err) { if (id === generation.current) setError(errorMessage(err)); }
    finally { if (id === generation.current) setLoading(false); }
  }, [profile.userId, incoming]);
  useEffect(() => { setRows([]); setCursor(undefined); setNotice(''); void load(); return () => { ++generation.current; }; }, [load]);
  const initialBelongs = initialLoan && (incoming ? initialLoan.ownerId : initialLoan.borrowerId) === profile.userId;
  const displayed = initialBelongs ? [rows.find(l => l.loanId === initialLoan.loanId) ?? initialLoan, ...rows.filter(l => l.loanId !== initialLoan.loanId)] : rows;
  const visible = displayed.filter(loan => filter === 'all' || (filter === 'active' && ['APPROVED', 'BORROWED'].includes(loan.status)) || (filter === 'overdue' && loanDue(loan, today).dueStatus === 'OVERDUE') || (filter === 'returned' && loan.status === 'RETURNED'));
  function updatedLoan(updated: Loan, message: string) {
    setRows(previous => previous.some(l => l.loanId === updated.loanId) ? previous.map(l => l.loanId === updated.loanId ? updated : l) : [updated, ...previous]);
    setNotice(message); changed();
  }
  async function act(loan: Loan, action: LoanAction) {
    if (busy) return;
    setBusy(loan.loanId); setError(''); setNotice('');
    try {
      const updated = await api.actOnLoan(loan.loanId, action, profile.userId);
      updatedLoan(updated, action === 'approve' ? 'Approved. This copy is reserved for pickup.' : action === 'decline' ? 'Request declined.' : action === 'return' ? 'Return confirmed. This copy is available again.' : 'Request cancelled. Any matching reservation has been released.');
    } catch (err) { setError(errorMessage(err)); } finally { setBusy(null); }
  }
  return <section className="requests-panel" aria-labelledby="requests-heading">
    <div className="section-heading"><div><div className="eyebrow">Your borrowing desk</div><h2 id="requests-heading">Keep the story moving.</h2><p>Requests, handovers and returns, all in one place.</p></div><button className="refresh-button" aria-label="Refresh requests" disabled={loading || !!busy} onClick={() => load()}><RefreshCw size={15} className={loading ? 'spin' : ''}/><span>Refresh requests</span></button></div>
    <div className="request-summary" aria-label="Summary of loaded requests"><div><span>Awaiting approval</span><strong>{displayed.filter(loan => loan.status === 'REQUESTED').length}</strong></div><div><span>Reserved or borrowed</span><strong>{displayed.filter(loan => ['APPROVED', 'BORROWED'].includes(loan.status)).length}</strong></div><div><span>Returned</span><strong>{displayed.filter(loan => loan.status === 'RETURNED').length}</strong></div></div>
    <div className="request-tabs" role="group" aria-label="Request views"><button className={!incoming ? 'selected' : ''} aria-pressed={!incoming} disabled={!!busy} onClick={() => changeTab(false)}>My borrowing</button><button className={incoming ? 'selected' : ''} aria-pressed={incoming} disabled={!!busy} onClick={() => changeTab(true)}>Incoming requests</button></div>
    <p className="muted request-explainer">{incoming ? 'Approval reserves this physical copy for one borrower. Other pending requests remain open until you decline them.' : 'Standard requests reserve a copy after approval. A claimed waitlist offer holds it during owner review. You can cancel before pickup.'}</p>
    <label className="loan-filter">Show<select aria-label="Filter requests" value={filter} onChange={e => setFilter(e.target.value)}><option value="all">All requests</option><option value="active">Reserved and borrowed</option><option value="overdue">Overdue</option><option value="returned">Returned</option></select></label>
    {notice && <p role="status" className="success request-notice"><Check size={16}/>{notice}</p>}
    {error && <div className="error error-banner" role="alert">{error}<button className="text-button" disabled={!!busy} onClick={() => load()}>Refresh requests</button></div>}
    {loading && !displayed.length ? <div className="empty"><LoaderCircle className="spin"/><p>Opening your requests…</p></div> : visible.length ? <div className="loan-list">{visible.map(loan => <article className="loan-card" key={loan.loanId}>
      <div className="loan-card-top"><span className={`loan-status status-${loan.status.toLowerCase()}`}>{statusLabel(loan.status)}</span><small>Requested {dateLabel(campusToday(new Date(loan.createdAt)))}</small></div>
      <h3>{loan.titleSnapshot}</h3><p className="loan-party">{incoming ? `Requested by ${loan.borrowerName}` : `Shared by ${loan.ownerName}`}</p>
      <div className="loan-facts"><p><CalendarDays size={15}/>{dateLabel(loan.pickupDate)} – {dateLabel(loan.dueDate)}</p><p><MapPin size={15}/>{loan.pickupPlan?.state === 'CONFIRMED' ? loan.pickupPlan.location : loan.pickupLocation}</p></div>
      {!['CANCELLED', 'DECLINED'].includes(loan.status) && <ol className="loan-progress" aria-label="Borrowing progress">{['Requested', 'Approved', 'Picked up', 'Returned'].map((step, index) => { const current = ['REQUESTED', 'APPROVED', 'BORROWED', 'RETURNED'].indexOf(loan.status); return <li key={step} className={index <= current ? 'complete' : ''} aria-current={index === current ? 'step' : undefined}>{step}</li>; })}</ol>}
      {loan.status === 'BORROWED' && <div className={`due-badge due-${loanDue(loan, today).dueStatus.toLowerCase()}`}>{dueLabel(loan, today)} · Return by {dateLabel(loan.dueDate)}</div>}
      {loan.pickedUpAt && <p className="muted loan-timestamp">Picked up {dateLabel(campusToday(new Date(loan.pickedUpAt)))}</p>}
      {loan.returnedAt && <p className="muted loan-timestamp">Return confirmed {dateLabel(campusToday(new Date(loan.returnedAt)))}</p>}
      {loan.waitlistOfferId && loan.status === 'REQUESTED' && <p className="muted">You claimed a waitlist offer. This copy is held while the owner reviews your dates.</p>}
      {loan.status === 'APPROVED' && <p className="muted">Reserved for pickup. Arrange the handover at the listed public location.</p>}
      <PickupCoordination loan={loan} profile={profile} busy={busy} setBusy={setBusy} setError={setError} updated={updatedLoan}/>
      <LoanExtensions loan={loan} profile={profile} busy={busy} setBusy={setBusy} updated={updatedLoan}/>
      <HandoverControls loan={loan} profile={profile} busy={busy} setBusy={setBusy} setError={setError} updated={updatedLoan} returnBook={() => act(loan, 'return')}/>
      <ReaderNote loan={loan} profile={profile} busy={busy} setBusy={setBusy} updated={updatedLoan} viewJourney={viewJourney}/>
      {['REQUESTED', 'APPROVED'].includes(loan.status) && <div className="loan-actions">
        {incoming && loan.status === 'REQUESTED' && <><button className="primary" disabled={!!busy} onClick={() => act(loan, 'approve')}><Check size={15}/>Approve</button><button className="secondary" disabled={!!busy} onClick={() => act(loan, 'decline')}><X size={15}/>Decline</button></>}
        {(!incoming || loan.status === 'APPROVED') && <button className="secondary" disabled={!!busy} onClick={() => act(loan, 'cancel')}>{busy === loan.loanId ? 'Updating…' : loan.status === 'APPROVED' ? 'Cancel reservation' : 'Cancel request'}</button>}
      </div>}
    </article>)}</div> : <div className="empty"><Inbox size={32}/><h3>{filter !== 'all' ? 'No matching requests loaded.' : incoming ? 'No requests for your books yet.' : 'A new chapter starts with a request.'}</h3><p>{filter !== 'all' ? 'Choose another filter or load more requests below.' : incoming ? 'Requests from local readers will appear here.' : 'Find a book in the catalog and choose your borrowing dates.'}</p></div>}
    {cursor && <div className="load-more"><button className="secondary" disabled={loading || !!busy} onClick={() => load(cursor)}>{loading ? 'Loading…' : 'Load more requests'}</button></div>}
    <p className="muted request-footnote">Counts and filters apply to loaded requests. Dates follow India time (IST). Refresh to see updates from other readers.</p>
  </section>;
}
