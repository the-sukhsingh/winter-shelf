import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { ArrowUpRight, BookOpen, Check, MessageSquare, RefreshCw } from 'lucide-react';
import { api } from './api';
import type { JourneyEntry } from '../../../shared/journey-rules';
import type { Loan, Profile } from './types';
const dateLabel = (value: string) => new Intl.DateTimeFormat('en-IN', { timeZone:'Asia/Kolkata', day:'numeric',month:'short',year:'numeric' }).format(new Date(value));
const errorMessage = (error: unknown) => error instanceof Error ? error.message : 'Could not load this copy’s journey. Try again.';

export function BookJourney({ copyId, focusOnLoad = false }: { copyId: string; focusOnLoad?: boolean }) {
  const [rows,setRows] = useState<JourneyEntry[]>([]); const [cursor,setCursor] = useState<string>();
  const [loading,setLoading] = useState(false); const [loaded,setLoaded] = useState(false); const [error,setError] = useState(''); const generation = useRef(0);
  const section = useRef<HTMLElement>(null); const focused = useRef(false);
  const load = useCallback(async (next?: string) => {
    const current = ++generation.current; setLoading(true); setError('');
    try { const result = await api.bookJourney(copyId,next); if(current !== generation.current) return; setRows(previous => next ? [...previous,...result.entries.filter(item => !previous.some(row => row.entryId === item.entryId))] : result.entries); setCursor(result.nextCursor); }
    catch(error) { if(current === generation.current) setError(errorMessage(error)); }
    finally { if(current === generation.current) { setLoading(false); setLoaded(true); } }
  },[copyId]);
  useEffect(()=>{setRows([]);setCursor(undefined);void load();return()=>{++generation.current;};},[load]);
  useEffect(()=>{if(focusOnLoad && loaded && !focused.current){focused.current=true;section.current?.scrollIntoView({block:'start'});section.current?.focus({preventScroll:true});}},[focusOnLoad,loaded]);
  return <section ref={section} tabIndex={focusOnLoad?-1:undefined} className="book-journey" aria-label="This copy’s journey" aria-busy={loading}><div className="journey-heading"><div><span className="eyebrow">A story passed along</span><h3>This copy’s journey</h3></div><button className="icon-button" aria-label="Refresh book journey" disabled={loading} onClick={()=>load()}><RefreshCw size={17} className={loading?'spin':''}/></button></div><p className="muted">Completed exchanges and notes for the next reader. Names appear only when a reader chooses to share them.</p>
    {error && <div className="error error-banner" role="alert">{error}<button className="text-button" disabled={loading} onClick={()=>load()}>Try again</button></div>}
    {loading && !rows.length ? <p className="muted journey-loading" role="status">Opening this copy’s story…</p> : rows.length ? <><p className="journey-count">{rows.length} completed {rows.length===1?'exchange':'exchanges'}{cursor?' loaded':''}</p><ol className="journey-timeline">{rows.map(entry=><li key={entry.entryId}><span className="journey-marker"><BookOpen size={15} aria-hidden="true"/></span><div className="journey-event-heading"><strong>Returned to the shelf</strong><time dateTime={entry.returnedAt}>{dateLabel(entry.returnedAt)}</time></div>{entry.note ? <div className="journey-reader-note"><MessageSquare size={16} aria-hidden="true"/><p>{entry.note.text}</p><span>— {entry.note.readerName ?? 'A local reader'}</span></div> : <p className="journey-no-note">Ready for another reader.</p>}</li>)}</ol></> : !error && <div className="journey-empty"><BookOpen size={26} aria-hidden="true"/><h4>The first chapter is still to come.</h4><p>Confirmed returns will appear here. Readers can add a note after bringing the book back.</p></div>}
    {cursor && <button className="secondary full" disabled={loading} onClick={()=>load(cursor)}>{loading?'Loading…':'Earlier exchanges'}</button>}
  </section>;
}

export function ReaderNote({ loan, profile, busy, setBusy, updated, viewJourney }: { loan: Loan; profile: Profile; busy: string|null; setBusy:(id:string|null)=>void; updated:(loan:Loan,message:string)=>void; viewJourney:(copyId:string)=>Promise<void> }) {
  const [editing,setEditing] = useState(false); const [text,setText] = useState(loan.journeyNote?.text ?? ''); const [shareName,setShareName] = useState(loan.journeyNote?.shareName ?? false); const [error,setError] = useState('');
  useEffect(()=>{setText(loan.journeyNote?.text ?? '');setShareName(loan.journeyNote?.shareName ?? false);},[loan.journeyNoteVersion,loan.journeyNote?.text,loan.journeyNote?.shareName]);
  if(loan.status !== 'RETURNED') return null;
  const borrower = loan.borrowerId === profile.userId; const published = !!loan.journeyNote?.text;
  async function save(remove = false) {
    if(busy) return; setBusy(loan.loanId);setError('');
    try { const result = await api.saveJourneyNote(loan,{text:remove?'':text.trim(),shareName:remove?false:shareName,expectedVersion:loan.journeyNoteVersion??0},profile.userId); updated(result,remove?'Reader note removed. The completed exchange stays in the book’s journey.':'Your note is now part of this copy’s journey.');setEditing(false); }
    catch(error){setError(errorMessage(error));}finally{setBusy(null);}
  }
  async function open(){setError('');try{await viewJourney(loan.copyId);}catch(error){setError(errorMessage(error));}}
  return <section className="reader-note-editor" aria-label="Reader note"><div className="reader-note-title"><MessageSquare size={17} aria-hidden="true"/><h4>{borrower?'A note for the next reader':'This story keeps travelling'}</h4></div>
    {error && <p className="error" role="alert">{error}</p>}
    {borrower && !editing && <>{published?<><p className="published-reader-note">{loan.journeyNote!.text}</p><p className="muted note-visibility">{loan.journeyNote?.shareName?`Shared with your loan name: ${loan.borrowerName}`:'Shared anonymously on the book journey.'}</p></>:<p className="muted">What stayed with you? Leave a short note now that the owner has confirmed the return.</p>}<button className="secondary" disabled={!!busy} onClick={()=>setEditing(true)}>{published?'Edit your reader note':'Leave a reader note'}</button></>}
    {borrower && editing && <form className="stack" onSubmit={(event:FormEvent)=>{event.preventDefault();void save();}}><label>Your reader note<textarea name="journeyNote" required maxLength={500} rows={4} value={text} onChange={event=>setText(event.target.value)} placeholder="A favourite moment, a thought, or a recommendation…" disabled={!!busy}/><small>{text.length}/500 characters. Visible to signed-in readers; leave out contact details and pickup information.</small></label><label className="journey-name-choice"><input type="checkbox" checked={shareName} onChange={event=>setShareName(event.target.checked)} disabled={!!busy}/>Include my name ({loan.borrowerName})</label><p className="muted">Your note is anonymous unless you select the checkbox. You can edit or remove it later.</p><div className="reader-note-actions"><button className="primary" disabled={!!busy || !text.trim()}><Check size={15}/>{busy===loan.loanId?'Saving…':'Share reader note'}</button><button type="button" className="text-button" disabled={!!busy} onClick={()=>{setEditing(false);setText(loan.journeyNote?.text??'');setShareName(loan.journeyNote?.shareName??false);}}>Cancel editing</button>{published && <button type="button" className="text-button" disabled={!!busy} onClick={()=>save(true)}>Remove note</button>}</div></form>}
    <button className="text-button journey-view-link" disabled={!!busy} onClick={open}>View this copy’s journey<ArrowUpRight size={15}/></button>
  </section>;
}
