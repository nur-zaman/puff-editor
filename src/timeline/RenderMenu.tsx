// Render from the Episode editor (spec §11): queue an MP4 or an Alpha export of the whole
// Episode or the I→O range; the /render tab runs the queue, so queuing opens it (spec §2). Shows
// this Episode's jobs.
import { useEffect, useRef, useState } from 'react';
import type { Episode } from '../episode/types';
import { RENDER_RUNNER_LOCK, type RenderJob } from '../server/render/jobs';
import { useDismiss } from './dismiss';

type JobSummary = Omit<RenderJob, 'snapshot'> & { output?: string };

/**
 * Opens the /render tab unless one already runs the queue (reopening it would reload it and
 * restart its job). Resolves false when the pop-up was blocked (the menu then offers a link).
 */
export async function openRenderTab(): Promise<boolean> {
  if ('locks' in navigator) {
    const { held = [] } = await navigator.locks.query();
    if (held.some(l => l.name === RENDER_RUNNER_LOCK)) return true;
  }
  return window.open('/render', 'puff-render') !== null;
}

export function RenderMenu({ episodeId, episode, marks, editable, token }: {
  episodeId: string; episode: Episode; marks: { in: number | null; out: number | null }; editable: boolean; token: () => string | null;
}) {
  const [open, setOpen] = useState(false);
  const [jobs, setJobs] = useState<JobSummary[]>([]);
  const [finished, setFinished] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [errorOpen, setErrorOpen] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useDismiss(open, root, () => setOpen(false));
  useEffect(() => {
    let active = true;
    const load = () => void fetch('/api/render/jobs').then(r => r.json()).then((d: { jobs: JobSummary[] }) => { if (active) setJobs(d.jobs.filter(j => j.episodeId === episodeId)); }, () => undefined);
    load();
    const events = new EventSource('/api/events');
    events.addEventListener('render', event => {
      const data = JSON.parse((event as MessageEvent).data) as JobSummary | { id: string; episodeId: string; removed: true; output?: string };
      if (data.episodeId !== episodeId) return;
      if ('removed' in data) { if (data.output) setFinished(f => [...f, data.output!]); setJobs(js => js.filter(j => j.id !== data.id)); }
      else setJobs(js => { const job: JobSummary = { ...(data as RenderJob) }; delete (job as Partial<RenderJob>).snapshot; const i = js.findIndex(j => j.id === job.id); return i < 0 ? [...js, job] : js.map(j => j.id === job.id ? job : j); });
    });
    return () => { active = false; events.close(); };
  }, [episodeId]);
  const range = marks.in !== null && marks.out !== null && marks.out > marks.in ? { start: marks.in, end: marks.out } : null;
  const queue = async (kind: 'mp4' | 'alpha', withRange: boolean) => {
    setOpen(false); setError(null); setErrorOpen(false);
    const r = await fetch(`/api/episodes/${encodeURIComponent(episodeId)}/render`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Lock-Token': token() ?? '' },
      body: JSON.stringify({ kind, episode, ...(withRange && range ? { range } : {}) }) });
    const d = await r.json().catch(() => ({}));
    // a refused render (a missing Rhubarb, an invalid range) opens no /render tab (#108); the queued
    // one opens it now, which a slow request may leave to the blocked-pop-up link below
    if (!r.ok) { setError(d.error ?? `${r.status}`); return; }
    setBlocked(!await openRenderTab());
    const warnings = (d.job as RenderJob).warnings;
    if (warnings.length) setError(warnings.join(' '));
  };
  const active = jobs.filter(j => j.state === 'queued' || j.state === 'running');
  return <div className="render-menu" ref={root}>
    <button type="button" onClick={() => setOpen(o => !o)} disabled={!editable} aria-expanded={open} aria-haspopup="menu">Render ▾</button>
    {active.length > 0 && <span className="render-status" data-testid="render-status">
      {active.map(j => j.state === 'running' ? `rendering ${Math.round(100 * j.rendered / (j.range.end - j.range.start))}%` : 'queued').join(' · ')}
    </span>}
    {open && <div className="context-menu render-dropdown" role="menu">
      <button type="button" role="menuitem" onClick={() => void queue('mp4', false)}>MP4 (whole Episode)</button>
      <button type="button" role="menuitem" onClick={() => void queue('alpha', false)}>Alpha export (whole Episode)</button>
      <button type="button" role="menuitem" disabled={!range} onClick={() => void queue('mp4', true)}>MP4 of I→O range</button>
      <button type="button" role="menuitem" disabled={!range} onClick={() => void queue('alpha', true)}>Alpha export of I→O range</button>
      <a href="/render" target="_blank" rel="noopener" role="menuitem">Open the render page ↗</a>
      {jobs.length > 0 && <ul className="render-jobs" data-testid="render-jobs">{jobs.map(j => <li key={j.id}>{j.kind === 'mp4' ? 'MP4' : 'Alpha'} {j.range.start}–{j.range.end}: {j.state}</li>)}</ul>}
    </div>}
    {finished.length > 0 && <span className="render-done" data-testid="render-done">Rendered {finished.at(-1)}</span>}
    {blocked && active.length > 0 && <span className="render-error" role="alert" data-testid="render-open-page">
      The browser blocked the render page. <a href="/render" target="puff-render" onClick={() => setBlocked(false)}>Open the render page ↗</a> to start rendering.
    </span>}
    {/* one line in the header; the whole message opens below it (#108) */}
    {error && <span className="render-error" role="alert" data-testid="render-error">
      <button type="button" className="render-error-text" title={error} aria-expanded={errorOpen} onClick={() => setErrorOpen(o => !o)}>{error}</button>
      <button type="button" className="render-error-close" aria-label="Dismiss" onClick={() => { setError(null); setErrorOpen(false); }}>×</button>
      {errorOpen && <span className="render-error-full" data-testid="render-error-full">{error}</span>}
    </span>}
  </div>;
}
