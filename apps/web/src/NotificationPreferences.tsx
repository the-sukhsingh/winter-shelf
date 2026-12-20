import { useCallback, useEffect, useState } from 'react';
import { Settings2 } from 'lucide-react';
import { preferenceApi } from './api';
import { defaultPreferences, preferenceCategories, type PreferenceSettings } from '../../../shared/notification-preferences';
import type { Profile } from './types';
export function NotificationPreferences({profile}:{profile:Profile}) {
  const [settings,setSettings]=useState<PreferenceSettings>();
  const [draft,setDraft]=useState(defaultPreferences);
  const [busy,setBusy]=useState(true), [error,setError]=useState(''), [status,setStatus]=useState('');
  const load=useCallback(async()=>{setBusy(true);setError('');setStatus('');try{const saved=await preferenceApi.get(profile);setSettings(saved);setDraft(saved.preferences);}catch(e){setError(e instanceof Error?e.message:'Could not load settings.');}finally{setBusy(false);}},[profile]);
  useEffect(()=>{void load();},[load]);
  const dirty=!!settings&&preferenceCategories.some(row=>draft[row.key]!==settings.preferences[row.key]);
  async function save(){if(!settings)return;setBusy(true);setError('');setStatus('');try{const saved=await preferenceApi.save(profile,draft,settings.version);setSettings(saved);setDraft(saved.preferences);setStatus('Notification preferences saved.');}catch(e){setError(e instanceof Error?e.message:'Could not save settings.');}finally{setBusy(false);}}
  return <details className="notification-preferences"><summary><Settings2 size={18}/>Notification preferences</summary>
    <div className="preference-content" aria-busy={busy}>
      <p>Choose the in-app updates you receive. Changes apply to new alerts; earlier notifications stay in your inbox.</p>
      <p className="muted">Your pickup times, return dates and offer deadlines stay the same. You can always check Requests, My waitlist and your wishlist.</p>
      <fieldset disabled={busy||!settings}><legend className="sr-only">In-app notification categories</legend><div className="preference-grid">{preferenceCategories.map(row=><div className="preference-option" key={row.key}>
        <label><input type="checkbox" checked={draft[row.key]} aria-describedby={`preference-${row.key}`} onChange={e=>{setDraft(previous=>({...previous,[row.key]:e.target.checked}));setStatus('');}}/>{row.label}</label><p id={`preference-${row.key}`}>{row.description}</p>
      </div>)}</div></fieldset>
      {error&&<p className="error" role="alert">{error}</p>}{status&&<p role="status">{status}</p>}
      <div className="waitlist-heading-actions"><button className="primary" disabled={busy||!dirty} onClick={()=>void save()}>{busy?'Loading settings…':'Save preferences'}</button><button className="secondary" disabled={busy||!settings} onClick={()=>{setDraft(defaultPreferences());setStatus('');}}>Enable all</button><button className="text-button" disabled={busy} onClick={()=>void load()}>Reload settings</button></div>
    </div>
  </details>;
}
