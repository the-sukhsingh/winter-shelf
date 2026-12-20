import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { getLocationSuggestions, selectLocationSuggestion } from './location-suggestion-api';
import { locationQueryReady, suggestionScopeKey, type LocationField, type LocationScope, type LocationSuggestion } from '../../../shared/location-suggestions';

export function LocationAutocomplete({ field, value, scope, required = false, placeholder, change }: { field: LocationField; value: string; scope: LocationScope; required?: boolean; placeholder: string; change: (value: string) => void }) {
  const id = useId(); const [open, setOpen] = useState(false); const [active, setActive] = useState(-1);
  const [results, setResults] = useState<{ key: string; rows: LocationSuggestion[] }>({ key: '', rows: [] });
  const [status, setStatus] = useState(''); const [selecting, setSelecting] = useState(false);
  const selection = useRef<AbortController | null>(null);
  const list = useRef<HTMLUListElement | null>(null);
  const key = suggestionScopeKey(field, value, scope);
  const currentKey = useRef(key); currentKey.current = key;
  const ready = locationQueryReady(field, value, scope);
  const rows = results.key === key ? results.rows : [];
  const expanded = open && rows.length > 0 && !selecting;
  useEffect(() => { if (expanded && active >= 0) list.current?.children.item(active)?.scrollIntoView({ block: 'nearest' }); }, [active, expanded]);
  const label = field === 'state' ? 'State' : field === 'city' ? 'City' : 'Area / neighborhood';
  useEffect(() => {
    selection.current?.abort(); selection.current = null; setSelecting(false);
    if (!open || !ready) { setStatus(''); return; }
    const controller = new AbortController();
    setStatus('Looking for suggestions...');
    const timer = setTimeout(() => {
      void getLocationSuggestions(field, value, scope, controller.signal).then(rows => {
        if (controller.signal.aborted || currentKey.current !== key) return;
        setResults({ key, rows }); setStatus(rows.length ? `${rows.length} suggestions. Use arrow keys and Enter to choose, or keep typing.` : 'No suggestions found. You can keep your own location text.');
      }).catch(error => { if (!controller.signal.aborted) { setResults({ key, rows: [] }); setStatus(error instanceof Error ? error.message : 'Suggestions unavailable. Keep typing your location manually.'); } });
    }, 450);
    return () => { clearTimeout(timer); controller.abort(); };
  // The key includes the field, query and both parents; stale replies cannot cross scopes.
  }, [key, open, ready]);
  useEffect(() => { setActive(-1); }, [key]);
  useEffect(() => () => { selection.current?.abort(); selection.current = null; }, []);
  async function choose(row: LocationSuggestion) {
    selection.current?.abort(); const controller = new AbortController(); selection.current = controller;
    setSelecting(true); setStatus('Confirming suggestion...');
    try {
      const selected = await selectLocationSuggestion(field, row.id, scope, controller.signal);
      if (controller.signal.aborted || currentKey.current !== key) return;
      change(selected); setOpen(false); setStatus('Suggestion selected. Review the location before saving.');
    } catch (error) { if (!controller.signal.aborted) setStatus(error instanceof Error ? error.message : 'Could not select that suggestion. You can enter the name manually.'); }
    finally { if (selection.current === controller) { selection.current = null; setSelecting(false); } }
  }
  function keys(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Enter' && selecting) { event.preventDefault(); return; }
    if (event.key === 'Escape') { event.preventDefault(); setOpen(false); setActive(-1); selection.current?.abort(); return; }
    if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && rows.length && !selecting) {
      event.preventDefault(); setOpen(true); setActive(previous => event.key === 'ArrowDown' ? (previous + 1) % rows.length : previous <= 0 ? rows.length - 1 : previous - 1);
    }
    if (event.key === 'Enter' && expanded && active >= 0 && rows[active]) { event.preventDefault(); void choose(rows[active]); }
  }
  const hint = field !== 'state' && !scope.state?.trim() ? 'Choose or enter a state first.' : field === 'area' && !scope.city?.trim() ? 'Choose or enter a city first.' : value.trim().length < 2 ? 'Type at least 2 characters for suggestions.' : '';
  return <div className="location-autocomplete" onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOpen(false); }}>
    <label htmlFor={id}>{label}{!required && <small>Optional</small>}</label>
    <input id={id} name={field} role="combobox" aria-autocomplete="list" aria-expanded={expanded} aria-controls={expanded ? `${id}-list` : undefined} aria-activedescendant={expanded && active >= 0 && rows[active] ? `${id}-option-${active}` : undefined} aria-describedby={`${id}-help`} required={required} maxLength={field === 'state' ? 80 : 100} value={value} autoComplete="off" placeholder={placeholder} onFocus={() => setOpen(true)} onChange={event => { selection.current?.abort(); setActive(-1); setResults({ key: '', rows: [] }); setOpen(true); change(event.target.value); }} onKeyDown={keys}/>
    {expanded && <ul ref={list} className="location-suggestions" id={`${id}-list`} role="listbox" aria-label={`${label} suggestions`}>{rows.map((row, index) => <li id={`${id}-option-${index}`} key={row.id} role="option" aria-selected={index === active} onPointerDown={event => event.preventDefault()} onClick={() => void choose(row)} onPointerMove={() => setActive(index)}><strong>{row.value}</strong><span>{row.label}</span></li>)}</ul>}
    <small id={`${id}-help`} className="location-suggestion-status" role="status">{open ? hint || status : selecting ? status : ''}</small>
  </div>;
}
