import { useEffect, useState, type FormEvent } from 'react';
import { ArrowRight, Check, KeyRound, LoaderCircle } from 'lucide-react';
import { api } from './api';
import type { Loan, Profile } from './types';
import { pickupDateProblem, PICKUP_CODE_COOLDOWN_MS } from '../../../shared/loan-rules';

export function HandoverControls({ loan, profile, busy, setBusy, setError, updated, returnBook }: {
  loan: Loan; profile: Profile; busy: string | null; setBusy: (id: string | null) => void;
  setError: (message: string) => void; updated: (loan: Loan, message: string) => void; returnBook: () => void;
}) {
  const [issued, setIssued] = useState<{ code: string; expiresAt: string; shownAt: number } | null>(null);
  const [enteredCode, setEnteredCode] = useState('');
  const [now, setNow] = useState(Date.now());
  useEffect(() => { if (!issued) return; const timer = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(timer); }, [issued]);
  useEffect(() => { setIssued(null); setEnteredCode(''); }, [loan.pickupPlanVersion]);
  const owner = loan.ownerId === profile.userId;
  const remaining = issued ? Math.max(0, Math.ceil((Date.parse(issued.expiresAt) - now) / 1000)) : 0;
  const cooldown = !!issued && now - issued.shownAt < PICKUP_CODE_COOLDOWN_MS;
  async function generate() {
    if (busy) return; setBusy(loan.loanId); setError('');
    try {
      const result = await api.pickupCode(loan.loanId, profile.userId);
      const shownAt = Date.now(); setNow(shownAt); setIssued({ code: result.code, expiresAt: result.expiresAt, shownAt });
      updated(result.loan, 'Pickup code ready. Share it with the owner only at handover.');
    } catch (error) { setError(error instanceof Error ? error.message : 'Could not generate the code.'); } finally { setBusy(null); }
  }
  async function pickup(e: FormEvent) {
    e.preventDefault(); if (busy) return; setBusy(loan.loanId); setError('');
    try { updated(await api.confirmPickup(loan.loanId, enteredCode, profile.userId), 'Pickup confirmed. The copy is now borrowed.'); setEnteredCode(''); }
    catch (error) { setError(error instanceof Error ? error.message : 'Could not confirm pickup.'); } finally { setBusy(null); }
  }
  if (loan.status === 'BORROWED') return owner ? <form className="handover-box stack" onSubmit={e => { e.preventDefault(); returnBook(); }}>
    <h4>Confirm the return</h4><p className="muted">Mark this copy available again only after it is back in your hands.</p>
    <label className="return-check"><input type="checkbox" required disabled={!!busy}/>I have received this book back.</label>
    <button className="primary" disabled={!!busy}><Check size={15}/>{busy === loan.loanId ? 'Confirming…' : 'Confirm return'}</button>
  </form> : <p className="muted handover-box">Return this copy to {loan.ownerName} by the agreed date. Its owner will confirm receipt.</p>;
  if (loan.status !== 'APPROVED') return null;
  const problem = pickupDateProblem(loan);
  if (problem) return <p className="muted handover-box">{problem}</p>;
  return owner ? <form className="handover-box stack" onSubmit={pickup}>
    <h4>Confirm pickup</h4><p className="muted">Ask the borrower for their current code. Confirm only when you hand over this copy.</p>
    <label>Borrower’s pickup code<input type="text" inputMode="numeric" autoComplete="off" pattern="[0-9]{6}" maxLength={6} required placeholder="Six-digit code" value={enteredCode} onChange={e => setEnteredCode(e.target.value.replace(/\D/g, ''))}/></label>
    <button className="primary" disabled={!!busy}>{busy === loan.loanId ? <LoaderCircle size={15} className="spin"/> : <Check size={15}/>}Confirm pickup</button>
  </form> : <div className="handover-box stack">
    <h4>Your pickup code</h4><p className="muted">Generate a code when you meet the owner. It lasts ten minutes and can confirm this handover once.</p>
    {issued && remaining > 0 ? <div className="pickup-code"><output aria-label="Pickup code">{issued.code}</output><small>Expires in {Math.floor(remaining / 60)}:{String(remaining % 60).padStart(2, '0')}</small></div> : issued ? <p role="status" className="muted">This code expired. Generate a new one when you meet the owner.</p> : null}
    <button className="primary" disabled={!!busy || cooldown} onClick={generate}><KeyRound size={15}/>{busy === loan.loanId ? 'Generating…' : cooldown ? 'Code ready — share at pickup' : issued ? 'Generate new code' : 'Generate pickup code'}{!cooldown && <ArrowRight size={15}/>}</button>
    {issued && <small className="muted">A new code replaces the previous one. Reloading hides this code.</small>}
  </div>;
}
