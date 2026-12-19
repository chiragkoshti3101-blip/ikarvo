'use client';
import { useState } from 'react';
export function track(event: string) {
  try { if (localStorage.getItem('ikarvo-analytics') === 'off' || navigator.doNotTrack === '1') return; } catch { return; }
  fetch('/api/analytics/event', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ event, path: location.pathname }), keepalive: true }).catch(() => {});
}
export default function WaitlistForm({ source = 'landing', plan }: { source?: string; plan?: string }) {
  const [email, setEmail] = useState(''); const [state, setState] = useState<'idle'|'busy'|'done'|'err'>('idle'); const [msg, setMsg] = useState('');
  async function submit(e: React.FormEvent) {
    e.preventDefault(); if (state === 'busy') return; setState('busy'); setMsg('');
    try {
      const r = await fetch('/api/waitlist', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, source, plan }) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || 'Could not join the waitlist. Try again.');
      setState('done'); setMsg(d.message || 'You are on the list.'); track('waitlist_join');
    } catch (err) { setState('err'); setMsg(err instanceof Error ? err.message : 'Could not join the waitlist.'); }
  }
  if (state === 'done') return <p className="small" role="status">✓ {msg}</p>;
  return <form className="waitlist" onSubmit={submit} aria-label="Join the Ikarvo waitlist">
    <label className="sr-only" htmlFor={`wl-${source}`}>Email address</label>
    <input id={`wl-${source}`} className="input" type="email" required autoComplete="email" placeholder="you@company.com" value={email} onChange={e => setEmail(e.target.value)} />
    <input name="company" tabIndex={-1} autoComplete="off" aria-hidden="true" style={{ position: 'absolute', left: -9999, width: 1, height: 1, opacity: 0 }} />
    <button className="btn primary" disabled={state === 'busy' || !email.trim()}>{state === 'busy' ? 'Joining…' : 'Join waitlist'}</button>
    {state === 'err' && <p className="small err-text" role="alert">{msg}</p>}
  </form>;
}
