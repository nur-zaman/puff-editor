// The one React SPA (spec §1): picks the page for the current route.
import { Component, lazy, Suspense, useEffect, type ReactNode } from 'react';
import { Home } from '../home/Home';
import { CharacterPage } from '../library/CharacterPage';
import { Link, useRoute } from './router';
import '../editor/style.css';

// the rig editor is the inherited upstream app; it loads only when opened
const RigEditor = lazy(() => import('../editor/App').then(m => ({ default: m.App })));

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

/** A lazy page that fails to load (a stale chunk after a rebuild) shows a reload prompt. */
class LoadBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    if (!this.state.failed) return this.props.children;
    return <Placeholder title="Could not load this page"><p className="muted">The app was probably updated. <button type="button" onClick={() => location.reload()}>Reload</button></p></Placeholder>;
  }
}

export function Shell() {
  const route = useRoute();
  switch (route.page) {
    case 'home': return <Home />;
    case 'rig':
      // a Workspace Pose opens through the server; /rig alone is the sample and projects/
      return <LoadBoundary><Suspense fallback={<main className="muted">Loading the rig editor…</main>}>
        {route.characterId && route.poseId
          ? <RigEditor key={`${route.characterId}/${route.poseId}`} pose={{ characterId: route.characterId, poseId: route.poseId }} />
          : <RigEditor />}
      </Suspense></LoadBoundary>;
    case 'character': return <CharacterPage key={route.characterId} characterId={route.characterId} />;
    case 'episode': return <Placeholder title={route.episodeId}><p className="muted">The Episode editor arrives with #33.</p></Placeholder>;
    case 'not-found': return <Placeholder title="Not found"><p className="muted">Nothing lives at <code>{route.path}</code>.</p></Placeholder>;
  }
}
