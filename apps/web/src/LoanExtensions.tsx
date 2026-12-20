import { useEffect, useRef, useState, type FormEvent } from 'react';
import { CalendarPlus, Check, X } from 'lucide-react';
import { api } from './api';
import { campusToday, extensionDateProblem } from '../../../shared/loan-rules';
import type { Loan, Profile } from './types';
const dateLabel = (value: string) => new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium' }).format(new Date(`${value}T12:00:00`));
export function LoanExtensions({ loan, profile, busy, setBusy, updated }: { loan: Loan; profile: Profile; busy: string | null; setBusy: (id: string | null) => void; updated: (loan: Loan, message: string) => void }) {
  const [availableUntil, setAvailableUntil] = useState(''); const [loading, setLoading] = useState(false); const [error, setError] = useState(''); const [composing, setComposing] = useState(false);
  const requestId = useRef(crypto.randomUUID()); const owner = profile.userId === loan.ownerId; const extension = loan.extension;
  useEffect(() => { let active = true; if (loan.status !== 'BORROWED') return;
    setLoading(true); setAvailableUntil(''); setError('');
    api.book(loan.copyId).then(book => { if (active) setAvailableUntil(book.availableUntil); }).catch(e => { if (active) setError(e instanceof Error ? e.message : 'Could not load this copy’s availability. Refresh requests to retry.'); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [loan]);
  if (loan.status !== 'BORROWED' && !extension) return null;
  const pending = loan.status === 'BORROWED' && extension?.state === 'PENDING';
  const minDate = [campusToday(), new Date(Date.parse(`${loan.dueDate}T00:00:00Z`) + 86400000).toISOString().slice(0, 10)].sort().at(-1)!;
  const canRequest = loan.status === 'BORROWED' && !owner && !pending && availableUntil >= minDate;
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (busy || !availableUntil) return;
    const data = new FormData(event.currentTarget); const requestedDueDate = String(data.get('requestedDueDate')); const reason = String(data.get('reason')).trim();
    const problem = extensionDateProblem(requestedDueDate, loan.dueDate, availableUntil); if (problem) { setError(problem); return; }
    setBusy(loan.loanId); setError('');
    try { const result = await api.extendLoan(loan, 'extension-request', { requestId: requestId.current, expectedVersion: loan.extensionVersion ?? 0, requestedDueDate, reason }, profile.userId); setComposing(false); requestId.current = crypto.randomUUID(); updated(result, 'More time requested. Your current deadline stays in force until the owner approves.'); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not send the extension request.'); } finally { setBusy(null); }
  }
  async function decide(approve: boolean) {
    if (busy || !extension) return; setBusy(loan.loanId); setError('');
    try { const result = await api.extendLoan(loan, approve ? 'extension-approve' : 'extension-decline', { requestId: extension.requestId, expectedVersion: loan.extensionVersion ?? 0 }, profile.userId); updated(result, approve ? `Extension approved. Return by ${dateLabel(result.dueDate)}. Reminders will follow the new date.` : 'Extension declined. The current return date stays unchanged.'); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not update the extension. Refresh requests and try again.'); } finally { setBusy(null); }
  }
  return <section className={`loan-extension ${pending ? 'extension-pending' : ''}`} aria-label="Loan extension">
    <div className="arrangements-heading"><CalendarPlus size={17}/><h4>Need another chapter?</h4>{extension && <span className="arrangement-state">{extension.state === 'PENDING' && loan.status !== 'BORROWED' ? 'Closed after return' : extension.state === 'PENDING' ? 'Awaiting owner' : extension.state === 'APPROVED' ? 'Approved' : 'Declined'}</span>}</div>
    {extension && <><p className="extension-dates">{dateLabel(extension.fromDueDate)}<span aria-hidden="true"> → </span><span className="sr-only"> requested through </span>{dateLabel(extension.requestedDueDate)}</p>{extension.reason && <p className="meeting-note">{extension.reason}</p>}</>}
    {pending ? <><p className="muted">{owner ? 'The borrower is asking for more time. Approving changes the deadline and reschedules return reminders.' : 'The owner is reviewing your request.'} Current deadline: {dateLabel(loan.dueDate)}.</p>{owner && <div className="arrangement-actions"><button className="primary" disabled={!!busy} onClick={() => void decide(true)}><Check size={15}/>Approve extension</button><button className="secondary" disabled={!!busy} onClick={() => void decide(false)}><X size={15}/>Decline extension</button></div>}</> : <p className="muted">{loan.status !== 'BORROWED' ? extension?.state === 'PENDING' ? 'This request closed when the copy was returned. It cannot change the completed loan.' : 'Extension details saved with this borrowing.' : extension?.state === 'APPROVED' ? `Return by ${dateLabel(loan.dueDate)}. Your reminders follow this date.` : extension?.state === 'DECLINED' ? `The owner declined this extension. Return by ${dateLabel(loan.dueDate)}.` : owner ? 'The borrower can ask for more time here. You decide whether to extend the deadline.' : 'Ask the owner for a later return date. Your deadline changes only after approval.'}</p>}
    {canRequest && !composing && <button className="secondary extension-request-button" disabled={!!busy} onClick={() => { setError(''); setComposing(true); }}>Request more time<CalendarPlus size={15}/></button>}
    {loan.status === 'BORROWED' && !owner && !pending && !loading && availableUntil && !canRequest && <p className="muted">This copy is available through {dateLabel(availableUntil)}; there is no later date to request.</p>}
    {loading && !owner && !pending && <p className="muted">Checking the copy’s availability…</p>}
    {composing && canRequest && <form className="stack coordination-form" onSubmit={submit}><label>Requested return date<input autoFocus type="date" name="requestedDueDate" min={minDate} max={availableUntil} defaultValue={minDate} required disabled={!!busy}/><small>Available through {dateLabel(availableUntil)}. Dates follow India time (IST).</small></label><label>Why do you need more time? <small>Optional · only you and the owner can see this request</small><textarea name="reason" rows={2} maxLength={300} disabled={!!busy} placeholder="A few more pages to finish…"/></label><div className="arrangement-actions"><button className="primary" disabled={!!busy}>{busy === loan.loanId ? 'Sending…' : 'Send extension request'}</button><button className="text-button" type="button" disabled={!!busy} onClick={() => setComposing(false)}>Keep current date</button></div></form>}
    {error && <p className="error" role="alert">{error} Refresh requests if the loan has changed.</p>}
  </section>;
}
