// The Episode editor page (spec §8, layout variant C): palette on the left, preview with the
// transport under it, the overview strip, the zoomed timeline, and the inspector on the right.
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from '../app/router';
import type { Episode } from '../episode/types';
import { loadCharacter, loadEpisodeData, loadSpeakerCache, missingResources, speakerShas, type EpisodeData, type SpeakerCache } from './data';
import { Editor } from './Editor';
import { isRhubarbMissing, MediaErrors } from './MediaErrors';
import './timeline.css';

const EMPTY_CACHE: SpeakerCache = { loudness: null, peaks: null, lipsync: null };

export function EpisodePage({ episodeId }: { episodeId: string }) {
  const [data, setData] = useState<EpisodeData | null>(null);
  const [error, setError] = useState<string | null>(null);
  // why Speaker caches (waveform, loudness, lip sync) can't be made: a missing tool, a failed build
  const [mediaErrors, setMediaErrors] = useState<string[]>([]);
  const [dismissed, setDismissed] = useState(false);
  // bumped after Rhubarb is installed, so the caches are looked for again
  const [recheck, setRecheck] = useState(0);
  const dataRef = useRef(data);
  dataRef.current = data;
  /** The media table of the editor's current document (Media imported after the page opened). */
  const docMedia = useRef<Episode['media']>({});
  /** Speaker sha256s of every document the editor has shown (an Avatar added, undone and redone keeps its cache). */
  const wanted = useRef(new Set<string>());
  /** Characters being fetched for an Avatar added after the page opened. */
  const fetching = useRef(new Set<string>());
  useEffect(() => {
    let active = true;
    setData(null); setError(null); setMediaErrors([]); setDismissed(false);
    docMedia.current = {}; wanted.current = new Set(); fetching.current = new Set();
    loadEpisodeData(episodeId).then(d => { if (active) setData(d); }, e => { if (active) setError(String(e instanceof Error ? e.message : e)); });
    return () => { active = false; };
  }, [episodeId]);
  const loaded = !!data && !data.readOnly && !data.errors.length;
  // a reply never takes away a cache file an earlier one found (fetches overlap), and one that
  // adds nothing leaves the data as it is (no re-render); a sha256 the page hasn't loaded yet is
  // taken when a document of the editor uses it (an Avatar added after the page opened)
  const reload = useCallback((sha: string) => void loadSpeakerCache(episodeId, sha).then(cache => setData(d => {
    if (!d) return d;
    const known = d.caches[sha];
    const old = known ?? (wanted.current.has(sha) ? EMPTY_CACHE : undefined);
    if (!old) return d;
    const merged = { loudness: cache.loudness ?? old.loudness, peaks: cache.peaks ?? old.peaks, lipsync: cache.lipsync ?? old.lipsync };
    return known && merged.loudness === old.loudness && merged.peaks === old.peaks && merged.lipsync === old.lipsync ? d : { ...d, caches: { ...d.caches, [sha]: merged } };
  })), [episodeId]);
  // the editor's resources follow its current document, not the one it opened (ADR 0008): the
  // Characters and Speaker caches of Avatars added later are fetched, then polled and listened for
  const onDocument = useCallback((doc: Episode) => {
    const d = dataRef.current;
    if (!d) return;
    docMedia.current = doc.media;
    for (const sha of speakerShas(doc)) wanted.current.add(sha);
    const missing = missingResources(doc, d);
    for (const c of missing.characters) {
      if (fetching.current.has(c)) continue;
      fetching.current.add(c);
      void loadCharacter(c).then(detail => {
        fetching.current.delete(c);
        setData(x => x && !(c in x.characters) ? { ...x, characters: { ...x.characters, [c]: detail } } : x);
      });
    }
    if (!missing.shas.length) return;
    setData(x => {
      if (!x) return x;
      const add = missing.shas.filter(sha => !(sha in x.caches));
      return add.length ? { ...x, caches: { ...x.caches, ...Object.fromEntries(add.map(sha => [sha, EMPTY_CACHE])) } } : x;
    });
    for (const sha of missing.shas) reload(sha);
  }, [reload]);
  const addErrors = useCallback((errors: string[]) => setMediaErrors(old => {
    const merged = [...new Set([...old, ...errors])];
    return merged.length === old.length ? old : merged;
  }), []);
  // caches that finish preparing while the page is open are loaded then, and a Pose built or
  // rebuilt in the rig editor reloads its Character (switch errors, Pose names)
  useEffect(() => {
    if (!loaded) return;
    const source = new EventSource('/api/events');
    source.addEventListener('media-error', event => {
      const m = JSON.parse((event as MessageEvent).data) as { episodeId: string; error: string };
      if (m.episodeId === episodeId) addErrors([m.error]);
    });
    source.addEventListener('media-progress', event => {
      const m = JSON.parse((event as MessageEvent).data) as { episodeId: string; sha256: string; value: number };
      if (m.episodeId !== episodeId || m.value < 1) return;
      reload(m.sha256);
    });
    source.addEventListener('pose-changed', event => {
      const { characterId, poseId } = JSON.parse((event as MessageEvent).data) as { characterId: string; poseId: string };
      const key = `${characterId}/${poseId}`;
      void loadCharacter(characterId).then(c => setData(d => d && characterId in d.characters
        ? { ...d, characters: { ...d.characters, [characterId]: c }, poseVersions: { ...d.poseVersions, [key]: (d.poseVersions?.[key] ?? 0) + 1 } } : d));
    });
    return () => source.close();
  }, [episodeId, loaded, reload, addErrors, recheck]);
  // opening the Episode started preparing its caches, and one that finishes before the event stream
  // connects sends its event to nobody: until every Speaker cache is there, it is also looked for
  // every second (for two minutes from the page opening or a new Speaker track; a cache that can't
  // be made reports a media error instead). The server's cache status says which files each track
  // needs, and why one can't be made.
  const cacheKey = data ? Object.keys(data.caches).sort().join(',') : '';
  useEffect(() => {
    if (!loaded) return;
    const started = Date.now();
    let asking = false;
    const poll = setInterval(() => {
      const d = dataRef.current;
      if (!d || asking) return;
      const missing = Object.entries(d.caches).filter(([, c]) => !c.loudness || !c.peaks || !c.lipsync).map(([sha]) => sha);
      if (!missing.length || Date.now() - started > 120_000) { clearInterval(poll); return; }
      const table = { ...d.episode.media, ...docMedia.current };
      const entries = Object.fromEntries(Object.entries(table).filter(([, m]) => missing.includes(m.sha256)));
      asking = true;
      void fetch(`/api/episodes/${encodeURIComponent(episodeId)}/cache-status`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ media: entries }) })
        .then(r => r.ok ? r.json() as Promise<{ status: Record<string, Record<string, boolean>>; errors?: string[] }> : null)
        .then(r => {
          if (!r) return;
          // a media error sent before this page's event stream connected is reported here too
          if (r.errors?.length) addErrors(r.errors);
          let waiting = false;
          for (const sha of missing) {
            const row = r.status[sha] ?? {}, have = d.caches[sha];
            const ready = (kind: 'loudness' | 'peaks' | 'lipsync') => !(kind in row) || row[kind];
            if (!ready('loudness') || !ready('peaks') || !ready('lipsync')) waiting = true;
            // fetch only what the server has made since and the page doesn't have yet
            if ((row.loudness && !have.loudness) || (row.peaks && !have.peaks) || (row.lipsync && !have.lipsync)) reload(sha);
          }
          if (!waiting) clearInterval(poll);
        }, () => undefined)
        .finally(() => { asking = false; });
    }, 1000);
    return () => clearInterval(poll);
  }, [episodeId, loaded, recheck, cacheKey, reload, addErrors]);
  // Rhubarb was just installed: build the lip sync that was missing, and watch for it again
  const rebuild = () => {
    const d = dataRef.current;
    setMediaErrors(errors => errors.filter(m => !isRhubarbMissing(m)));
    if (!d) return;
    void fetch(`/api/episodes/${encodeURIComponent(episodeId)}/prepare`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ media: { ...d.episode.media, ...docMedia.current } }) }).catch(() => undefined);
    setRecheck(n => n + 1);
  };
  if (error) return <main className="episode-page error-state"><p><Link href="/">← Home</Link></p><h1>{episodeId}</h1><p role="alert">Could not open this Episode: {error}</p></main>;
  if (!data) return <main className="episode-page loading-state"><p className="muted">Opening {episodeId}…</p></main>;
  if (data.readOnly || data.errors.length) return <main className="episode-page error-state" data-testid="episode-unreadable">
    <p><Link href="/">← Home</Link></p><h1>{episodeId}</h1>
    {data.readOnly
      ? <p role="alert">This Episode was saved by a newer version of the app, so this version cannot show or change it.</p>
      : <><p role="alert">This episode.json has problems, so the editor cannot open it:</p><ul>{data.errors.slice(0, 20).map((e, i) => <li key={i}><code>{e}</code></li>)}</ul></>}
  </main>;
  return <>
    {!dismissed && <MediaErrors errors={mediaErrors} onDismiss={() => setDismissed(true)} onInstalled={rebuild} />}
    <Editor data={data} onDocument={onDocument} />
  </>;
}
