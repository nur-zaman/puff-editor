// The Episode editor page (spec §8, layout variant C): palette on the left, preview with the
// transport under it, the overview strip, the zoomed timeline, and the inspector on the right.
import { useEffect, useState } from 'react';
import { Link } from '../app/router';
import { loadCharacter, loadEpisodeData, loadSpeakerCache, type EpisodeData } from './data';
import { Editor } from './Editor';
import './timeline.css';

export function EpisodePage({ episodeId }: { episodeId: string }) {
  const [data, setData] = useState<EpisodeData | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    setData(null); setError(null);
    loadEpisodeData(episodeId).then(d => { if (active) setData(d); }, e => { if (active) setError(String(e instanceof Error ? e.message : e)); });
    return () => { active = false; };
  }, [episodeId]);
  // caches that finish preparing while the page is open are loaded then, and a Pose built or
  // rebuilt in the rig editor reloads its Character (switch errors, Pose names)
  const loaded = !!data && !data.readOnly && !data.errors.length;
  useEffect(() => {
    if (!loaded) return;
    const source = new EventSource('/api/events');
    source.addEventListener('media-progress', event => {
      const m = JSON.parse((event as MessageEvent).data) as { episodeId: string; sha256: string; value: number };
      if (m.episodeId !== episodeId || m.value < 1) return;
      void loadSpeakerCache(episodeId, m.sha256).then(cache => setData(d => d && d.caches[m.sha256] ? { ...d, caches: { ...d.caches, [m.sha256]: cache } } : d));
    });
    source.addEventListener('pose-changed', event => {
      const { characterId, poseId } = JSON.parse((event as MessageEvent).data) as { characterId: string; poseId: string };
      const key = `${characterId}/${poseId}`;
      void loadCharacter(characterId).then(c => setData(d => d && characterId in d.characters
        ? { ...d, characters: { ...d.characters, [characterId]: c }, poseVersions: { ...d.poseVersions, [key]: (d.poseVersions?.[key] ?? 0) + 1 } } : d));
    });
    return () => source.close();
  }, [episodeId, loaded]);
  if (error) return <main className="episode-page error-state"><p><Link href="/">← Home</Link></p><h1>{episodeId}</h1><p role="alert">Could not open this Episode: {error}</p></main>;
  if (!data) return <main className="episode-page loading-state"><p className="muted">Opening {episodeId}…</p></main>;
  if (data.readOnly || data.errors.length) return <main className="episode-page error-state" data-testid="episode-unreadable">
    <p><Link href="/">← Home</Link></p><h1>{episodeId}</h1>
    {data.readOnly
      ? <p role="alert">This Episode was saved by a newer version of the app, so this version cannot show or change it.</p>
      : <><p role="alert">This episode.json has problems, so the editor cannot open it:</p><ul>{data.errors.slice(0, 20).map((e, i) => <li key={i}><code>{e}</code></li>)}</ul></>}
  </main>;
  return <Editor data={data} />;
}
