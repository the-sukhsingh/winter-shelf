import { useRef, useState, type FormEvent } from 'react';
import { CalendarClock, Check, MapPin, Pencil } from 'lucide-react';
import { api } from './api';
import { campusDateTimeInput, pickupMeetingProblem, type Loan } from '../../../shared/loan-rules';
import type { Profile } from './types';

export const pickupTimeLabel = (at: string) => new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true }).format(new Date(at));
export function PickupCoordination({ loan, profile, busy, setBusy, setError, updated }: { loan: Loan; profile: Profile; busy: string | null; setBusy: (id: string | null) => void; setError: (error: string) => void; updated: (loan: Loan, message: string) => void }) {
  const [editing, setEditing] = useState(false);
  const request = useRef<{ signature: string; id: string } | null>(null);
  const plan = loan.pickupPlan;
  const otherName = loan.ownerId === profile.userId ? loan.borrowerName : loan.ownerName;
  const proposer = plan?.proposedBy === profile.userId;
  const canEdit = loan.status === 'APPROVED';
  if (!canEdit && !plan) return null;
  if (!['APPROVED', 'BORROWED', 'RETURNED'].includes(loan.status)) return null;
  async function propose(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (busy) return; setError('');
    const data = new FormData(event.currentTarget);
    try {
      const local = String(data.get('at'));
      const at = new Date(`${local}:00+05:30`).toISOString();
      const problem = pickupMeetingProblem(at, loan); if (problem) throw new Error(problem);
      const input = { at, location: String(data.get('location')).trim(), note: String(data.get('note')).trim(), expectedVersion: loan.pickupPlanVersion ?? 0 };
      const signature = JSON.stringify(input);
      if (request.current?.signature !== signature) request.current = { signature, id: crypto.randomUUID() };
      setBusy(loan.loanId);
      const result = await api.proposePickup(loan, { ...input, proposalId: request.current.id }, profile.userId);
      updated(result, `Pickup proposal sent. ${otherName} needs to confirm it.`); setEditing(false);
    } catch (error) { setError(error instanceof Error ? error.message : 'Could not propose pickup.'); }
    finally { setBusy(null); }
  }
  async function confirm() {
    if (!plan || busy) return; setBusy(loan.loanId); setError('');
    try { updated(await api.agreePickup(loan, profile.userId), 'Pickup time and location confirmed. Generate the handover code when you meet.'); }
    catch (error) { setError(error instanceof Error ? error.message : 'Could not confirm the pickup arrangements.'); }
    finally { setBusy(null); }
  }
  const proposedDefault = new Date(Math.max(Date.now() + 3600000, Date.parse(`${loan.pickupDate}T09:00:00+05:30`)));
  const defaultAt = plan && Date.parse(plan.at) > Date.now() ? campusDateTimeInput(new Date(plan.at)) : campusDateTimeInput(proposedDefault);
  return <section className={`pickup-arrangements ${plan?.state === 'CONFIRMED' ? 'arrangements-confirmed' : ''}`} aria-label="Pickup arrangements">
    <div className="arrangements-heading"><CalendarClock size={18} aria-hidden="true"/><h4>{plan?.state === 'CONFIRMED' ? 'Pickup arranged' : plan ? 'Pickup proposal' : 'Arrange your pickup'}</h4>{plan && <span className="arrangement-state">{plan.state === 'CONFIRMED' ? 'Confirmed' : 'Awaiting confirmation'}</span>}</div>
    {plan ? <><p className="meeting-time">{pickupTimeLabel(plan.at)}<small>India time (IST)</small></p><p className="meeting-location"><MapPin size={15} aria-hidden="true"/>{plan.location}</p>{plan.note && <p className="meeting-note">{plan.note}</p>}<p className="muted arrangement-context">{plan.state === 'CONFIRMED' ? canEdit ? 'Both readers agreed to this time and place.' : 'Agreed handover details, saved for your records.' : proposer ? `You suggested this pickup. Waiting for ${otherName}.` : `${otherName} suggested this pickup. Confirm it or suggest another time.`}</p></> : <p className="muted">Suggest a time and public meeting place. The other reader confirms, or offers an alternative.</p>}
    {canEdit && !editing && <div className="arrangement-actions">{plan?.state === 'PROPOSED' && !proposer && <button className="primary" disabled={!!busy} onClick={confirm}><Check size={15}/>{busy === loan.loanId ? 'Confirming…' : 'Confirm arrangements'}</button>}<button className={plan ? 'text-button' : 'secondary'} disabled={!!busy} onClick={() => setEditing(true)}><Pencil size={14}/>{!plan ? 'Propose pickup' : plan.state === 'CONFIRMED' ? 'Change arrangements' : proposer ? 'Change proposal' : 'Suggest another time'}</button></div>}
    {canEdit && editing && <form className="stack coordination-form" key={loan.pickupPlanVersion ?? 0} onSubmit={propose}>
      <label>Pickup date and time<input name="at" type="datetime-local" required min={`${loan.pickupDate}T00:00`} max={`${loan.dueDate}T23:59`} defaultValue={defaultAt} disabled={!!busy}/><small>India time (IST), within the agreed borrowing dates.</small></label>
      <label>Public pickup location<input name="location" required minLength={3} maxLength={120} defaultValue={plan?.location ?? loan.pickupLocation} placeholder="e.g. Public library entrance" disabled={!!busy}/><small>Use a public meeting place, not a home address.</small></label>
      <label>Pickup note <small>Optional</small><textarea name="note" maxLength={240} rows={2} defaultValue={plan?.note ?? ''} placeholder="e.g. Meet beside the front desk…" disabled={!!busy}/></label>
      <p className="muted">Sending this proposal replaces the previous arrangements and clears any issued pickup code. {otherName} must confirm the new details.</p>
      <div className="arrangement-actions"><button className="primary" disabled={!!busy}>{busy === loan.loanId ? 'Sending…' : 'Send pickup proposal'}</button><button type="button" className="text-button" disabled={!!busy} onClick={() => setEditing(false)}>Keep current details</button></div>
    </form>}
  </section>;
}
