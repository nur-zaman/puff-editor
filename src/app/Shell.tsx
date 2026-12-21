// The one React SPA (spec §1): picks the page for the current route.
import { Component, lazy, Suspense, useEffect, type ReactNode } from 'react';
import { Home } from '../home/Home';
import { CharacterPage } from '../library/CharacterPage';
import { Link, useRoute } from './router';
import '../editor/style.css';

// the rig editor is the inherited upstream app; it loads only when opened
const RigEditor = lazy(() => import('../editor/App').then(m => ({ default: m.App })));
const EpisodePage = lazy(() => import('../timeline/EpisodePage').then(m => ({ default: m.EpisodePage })));

function Placeholder({ title, children }: { title: string; children: React.ReactNode }) {
  useEffect(() => { document.title = `${title} · Puff Editor`; }, [title]);
  return (
    <main className="placeholder-page">
      <p><Link href="/">← Workspace</Link></p>
      <h1>{title}</h1>
      {children}
    </main>
  );
}

const CHUNK_ERROR = /dynamically imported module|Importing a module script failed|Failed to fetch|error loading dynamically|ChunkLoadError/i;
/**
 * A lazy page that fails to load (a stale chunk after a rebuild) shows a reload prompt; any other
 * error while rendering the page says what went wrong. Keyed by route, so moving on starts fresh.
 */
class LoadBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null };
  static getDerivedStateFromError(error: unknown) { return { error: error instanceof Error ? error : new Error(String(error)) }; }
  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    const reload = <button type="button" onClick={() => location.reload()}>Reload</button>;
    if (CHUNK_ERROR.test(error.message)) return <Placeholder title="Could not load this page"><p className="muted">The app was probably updated. {reload}</p></Placeholder>;
    return <Placeholder title="Something went wrong on this page"><p role="alert">{error.message}</p><p className="muted">{reload}</p></Placeholder>;
  }
}

export function Shell() {
  const route = useRoute();
  switch (route.page) {
    case 'home': return <Home />;
    case 'rig':
      // a Workspace Pose opens through the server; /rig alone is the sample and projects/
      return <LoadBoundary key={`rig/${route.characterId}/${route.poseId}`}><Suspense fallback={<main className="muted">Loading the rig editor…</main>}>
        {route.characterId && route.poseId
          ? <RigEditor key={`${route.characterId}/${route.poseId}`} pose={{ characterId: route.characterId, poseId: route.poseId }} />
          : <RigEditor />}
      </Suspense></LoadBoundary>;
    case 'character': return <CharacterPage key={route.characterId} characterId={route.characterId} />;
    case 'episode': return <LoadBoundary key={`episode/${route.episodeId}`}><Suspense fallback={<main className="muted">Loading the Episode editor…</main>}>
      <EpisodePage key={route.episodeId} episodeId={route.episodeId} />
    </Suspense></LoadBoundary>;
    case 'not-found': return <Placeholder title="Not found"><p className="muted">Nothing lives at <code>{route.path}</code>.</p></Placeholder>;
  }
}
