import { useEffect, useRef, useState } from 'react';
import fixture from 'virtual:sample-rig';
import { EditorCanvas } from './EditorCanvas';
import { setAt } from './model';
import type { Rig } from '../rig/types';
import { parseRig, validateRig } from '../rig/validate';
import { Preview } from './Preview';
import { RigHistory, downloadRig } from './history';
import { openLocalProject, copySample, localProjects, projectAction, sampleImagesAvailable, repositoryContext, runProjectJob, ProjectJobError, openWorkspacePose, type ProjectJob, type LocalProject, type LocalProjectEntry } from './project';
import { usePoseLock } from './pose-lock';
import { layerSignature } from './stale';
import { RigFields } from './RigFields';
import { GROUPS } from './parts';
import { PartList } from './PartList';
import { GUIDE_KEY, I18nProvider, readPreference, savePreference, useI18n, type PartGroup } from './i18n';
import { FirstGuide, GuideSteps, Help } from './Guide';
import { Icon } from './Icon';
import { AskAgent } from './AskAgent';
import { VariantsPanel } from './VariantsPanel';
import { JobFeedback } from './JobFeedback';
import { CopyButton } from './CopyButton';
import './style.css';

type EditorError = { kind: 'invalidRig' | 'invalidFolder' | 'missingFolderFiles' | 'unreadableFolder' | 'unreadableProject' | 'invalidValue' | 'saveError' | 'revealError' | 'copyError' | 'continueError'; paths: string[] };
function errorPaths(value: string) { return [...new Set(value.match(/rig(?:\.[\w]+|\[\d+\])+/g) ?? [])]; }

/** A Workspace Pose to open (`/rig/:characterId/:poseId`); without one the editor shows its sample. */
export interface PoseRef { characterId: string; poseId: string }
export function App({ pose }: { pose?: PoseRef }) { return <I18nProvider><Workspace pose={pose} /></I18nProvider>; }
function Workspace({ pose }: { pose?: PoseRef }) {
  const { t, parts, language, locale, setLanguage, title } = useI18n();
  const openMenu = useRef<HTMLDetailsElement>(null);
  const [guide, setGuide] = useState(() => readPreference(GUIDE_KEY) !== '1');
  const [help, setHelp] = useState(false);
  const [history] = useState(() => new RigHistory(parseRig(fixture)));
  const [rig, setRig] = useState(history.present);
  const [builtSignature, setBuiltSignature] = useState(() => layerSignature(history.present));
  const fileInput = useRef<HTMLInputElement>(null);
  const projectOpened = useRef(false);
  const objectUrls = useRef<string[]>([]);
  const [sourceUrl, setSourceUrl] = useState('');
  const [assets, setAssets] = useState<Record<string, string> | undefined>(undefined);
  const [projects, setProjects] = useState<LocalProjectEntry[] | null>(null);
  const [localProject, setLocalProject] = useState<LocalProject | null>(null);
  const [pickedName, setPickedName] = useState('');
  const [notice, setNotice] = useState<{ key: 'savedTo' | 'missingRecent' | 'variantsReloaded' | 'reloadFailed'; path?: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [opening, setOpening] = useState(false);
  const [rootPath, setRootPath] = useState<string>();
  const [focusRequest, setFocusRequest] = useState<{ group: string; id: number }>();
  const [mouthSprites, setMouthSprites] = useState(true), [mouthRequest, setMouthRequest] = useState(0);
  const [job, setJob] = useState<ProjectJob | null>(null);
  const jobRef = useRef<ProjectJob | 'transfer' | null>(null);
  const [rebuildError, setRebuildError] = useState<ProjectJobError | null>(null);
  useEffect(() => { void repositoryContext().then(context => { setRootPath(context?.rootPath); }); }, []);
  // the project list (projects/ and the sample); Workspace Poses open only from their route
  useEffect(() => { if (!pose) void localProjects().then(setProjects); }, [pose]);
  const lock = usePoseLock(pose);
  useEffect(() => {
    if (!pose) return;
    let active = true;
    projectOpened.current = true;
    void openWorkspacePose(pose).then(entry => { if (active) void openLocal(entry); }, () => { if (active) { setChecking(false); setError({ kind: 'unreadableProject', paths: [`${pose.characterId}/${pose.poseId}`] }); } });
    return () => { active = false; };
  }, [pose?.characterId, pose?.poseId]);
  useEffect(() => { if (!notice) return; const timer = setTimeout(() => setNotice(null), 4000); return () => clearTimeout(timer); }, [notice]);
  const [checking, setChecking] = useState(true);
  useEffect(() => {
    let cancelled = false;
    sampleImagesAvailable().then(available => {
      if (cancelled) return;
      if (available && !projectOpened.current) setSourceUrl('/miko-qipao/source.png');
      if (!projectOpened.current) setChecking(false);
    });
    return () => { cancelled = true; objectUrls.current.forEach(url => URL.revokeObjectURL(url)); };
  }, []);
  const [visible, setVisible] = useState<string[]>([...GROUPS]);
  const [selected, setSelected] = useState<string | null>(null);
  const [dragStale, setDragStale] = useState<boolean | null>(null);
  const [error, setError] = useState<EditorError | null>(null);
  const update = (next: Rig) => {
    if (jobRef.current) return;
    const errors = validateRig(next);
    if (errors.length) { setError({ kind: 'invalidValue', paths: errorPaths(errors.join('\n')) }); return; }
    setError(null);
    history.change(next);
    setRig(history.present);
  };
  const openFile = async (file?: File) => {
    if (!file || jobRef.current) return;
    try {
      update(parseRig(JSON.parse(await file.text())));
      setSelected(null);
      setLocalProject(null);
    } catch (error) { setError({ kind: 'invalidRig', paths: errorPaths(String(error)) }); }
  };
  const openLocal = async (entry: LocalProjectEntry) => {
    if (jobRef.current) return;
    if (entry.error) { setChecking(false); setError({ kind: 'unreadableProject', paths: [entry.error.code, entry.error.path] }); return; }
    setOpening(true);
    try {
      const project = await openLocalProject(entry);
      projectOpened.current = true;
      history.load(project.rig!); setRig(history.present); setDragStale(null); setBuiltSignature(layerSignature(project.rig!));
      setSelected(null); setLocalProject(entry); setPickedName('');
      objectUrls.current.forEach(url => URL.revokeObjectURL(url)); objectUrls.current = [];
      setSourceUrl(project.sourceUrl); setAssets(project.assets); setChecking(false); setError(null);
      setRebuildError(null); setNotice(null);
      if (openMenu.current) openMenu.current.open = false;
    } catch { setChecking(false); setError({ kind: 'invalidFolder', paths: [] }); }
    finally { setOpening(false); }
  };
  const saveRef = useRef<() => void>(() => undefined);
  const save = async () => {
    if (jobRef.current) return;
    if (pose && lock.state === 'pending') return;      // nothing is written before the lock is held
    if (!localProject || localProject.readOnly || lock.readOnly) { downloadRig(history.present); return; }
    if (saving) return;
    setSaving(true);
    try { const result = await projectAction(localProject, 'rig', history.present); setNotice({ key: 'savedTo', path: result.path }); setError(null); }
    catch { setError({ kind: 'saveError', paths: [] }); }
    finally { setSaving(false); }
  };
  saveRef.current = () => { void save(); };
  const reveal = async () => {
    if (!localProject) return;
    try { await projectAction(localProject, 'reveal'); setError(null); }
    catch { setError({ kind: 'revealError', paths: [] }); }
  };
  useEffect(() => {
    const keyboard = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { setHelp(false); if (openMenu.current) openMenu.current.open = false; }
      if (!(event.ctrlKey || event.metaKey)) return;
      if (jobRef.current) { if (['s', 'z'].includes(event.key.toLowerCase())) event.preventDefault(); return; }
      const typing = event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement;
      if (event.key.toLowerCase() === 's') { event.preventDefault(); saveRef.current(); }
      if (!typing && event.key.toLowerCase() === 'z') {
        event.preventDefault();
        setRig(event.shiftKey ? history.redo() : history.undo());
      }
    };
    window.addEventListener('keydown', keyboard);
    return () => window.removeEventListener('keydown', keyboard);
  }, [history]);
  const selectPart = (group: string) => { setSelected(group); setVisible(current => current.includes(group) ? current : [...current, group]); };
  const selectedGroup = selected?.split('.')[0] as PartGroup | undefined;
  const selectedPart = selectedGroup && parts[selectedGroup];
  const currentLayers = JSON.parse(layerSignature(rig)), builtLayers = JSON.parse(builtSignature);
  const changed = Object.keys(currentLayers).filter(key => JSON.stringify(currentLayers[key]) !== JSON.stringify(builtLayers[key]));
  const errorNotice = error && <p role="alert" className="error">{t[error.kind]} {error.paths.join(', ')}</p>;
  const dismissGuide = () => { setGuide(false); savePreference(GUIDE_KEY, '1'); };
  const chooseFile = () => {
    if (jobRef.current) return;
    if (openMenu.current) openMenu.current.open = false;
    fileInput.current!.click();
  };
  /** The project again from the server: a Workspace Pose from its route, else from the project list. */
  const fetchProject = async (entry: LocalProject) => {
    if (pose) return { fresh: await openWorkspacePose(pose) as LocalProjectEntry, list: projects };
    const list = await localProjects();
    return { fresh: list?.find(item => item.name === entry.name), list };
  };
  const reloadInPlace = async (entry: LocalProject) => {
    const { fresh, list } = await fetchProject(entry);
    if (!fresh || fresh.error) throw new ProjectJobError('toolFailed', t.reloadFailed);
    const loaded = await openLocalProject(fresh);
    // Keep the canvas mounted, its view, selection and the existing undo/redo stack.
    history.replacePresent(loaded.rig!); setRig(history.present); setDragStale(null);
    setBuiltSignature(layerSignature(loaded.rig!)); setAssets(loaded.assets); setLocalProject(fresh); setProjects(list); setRebuildError(null);
  };
  useEffect(() => {
    if (!import.meta.hot || !localProject) return;
    const entry = localProject;
    let active = true, revision = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const changed = ({ name }: { name: string }) => {
      if (name !== entry.name || jobRef.current) return;
      const generation = ++revision;
      clearTimeout(timer);
      const reload = async (attempt = 0) => {
        if (!active || generation !== revision || jobRef.current) return;
        try {
          const { fresh, list } = await fetchProject(entry);
          if (!fresh || fresh.error) throw new Error('Project unavailable');
          const loaded = await openLocalProject(fresh);
          if (!active || generation !== revision || jobRef.current) return;
          // Sprite changes must not discard unsaved outlines, selection, view or undo history.
          setAssets(loaded.assets); setLocalProject(fresh); setProjects(list);
          setNotice({ key: 'variantsReloaded' });
        } catch {
          if (!active || generation !== revision || jobRef.current) return;
          if (attempt < 3) timer = setTimeout(() => { void reload(attempt + 1); }, 600 * (attempt + 1));
          else setNotice({ key: 'reloadFailed' });
        }
      };
      timer = setTimeout(() => { void reload(); }, 300);
    };
    import.meta.hot.on('studio:variants-changed', changed);
    return () => { active = false; clearTimeout(timer); import.meta.hot?.off('studio:variants-changed', changed); };
  }, [localProject?.name]);
  // a Workspace Pose changed on disk (the agent's drawn variants, a rebuild elsewhere): the
  // server's pose-changed event reloads its images in place, keeping edits, view and undo
  useEffect(() => {
    if (!pose || !localProject) return;
    const entry = localProject, source = new EventSource('/api/events');
    let timer: ReturnType<typeof setTimeout> | undefined;
    source.addEventListener('pose-changed', event => {
      const data = JSON.parse((event as MessageEvent).data) as { characterId: string; poseId: string };
      if (data.characterId !== pose.characterId || data.poseId !== pose.poseId || jobRef.current) return;
      clearTimeout(timer);
      timer = setTimeout(() => {
        void fetchProject(entry).then(async ({ fresh }) => {
          if (!fresh || fresh.error || jobRef.current) return;
          const loaded = await openLocalProject(fresh);
          setAssets(loaded.assets); setLocalProject(fresh); setNotice({ key: 'variantsReloaded' });
        }).catch(() => setNotice({ key: 'reloadFailed' }));
      }, 300);
    });
    return () => { clearTimeout(timer); source.close(); };
  }, [pose?.characterId, pose?.poseId, localProject?.name]);
  const runJob = async (action: ProjectJob, files?: File[]) => {
    if (!localProject || localProject.readOnly || lock.readOnly || jobRef.current || saving) throw new ProjectJobError('toolFailed');
    jobRef.current = action; setJob(action);
    try {
      const result = await runProjectJob(localProject, action, history.present, files);
      if (action !== 'variant-requests') {
        try { await reloadInPlace(localProject); }
        catch { throw new ProjectJobError('reloadFailed', t.reloadFailed); }
      }
      return result;
    } finally { jobRef.current = null; setJob(null); }
  };
  const sampleEditing = !!localProject?.readOnly || (!localProject && !pickedName);
  const listedProject = !localProject && pickedName ? projects?.find(project => !project.error && !project.readOnly && project.name === pickedName && project.relativePath.startsWith('projects/')) : undefined;
  const continueEditing = async () => {
    if (jobRef.current || saving || opening) return;
    const edited = structuredClone(history.present), previousSignature = builtSignature;
    jobRef.current = 'transfer'; setOpening(true); setError(null);
    try {
      const entry = sampleEditing ? await copySample(edited) : listedProject;
      if (!entry || entry.error) throw new Error('Project unavailable');
      const loaded = await openLocalProject(entry);
      // The copied layers still reflect the sample's original outlines, not the edited rig.
      setBuiltSignature(sampleEditing ? previousSignature : layerSignature(loaded.rig!));
      history.replacePresent(edited); setRig(history.present); setDragStale(null);
      objectUrls.current.forEach(url => URL.revokeObjectURL(url)); objectUrls.current = [];
      projectOpened.current = true; setSourceUrl(loaded.sourceUrl); setAssets(loaded.assets);
      setLocalProject(entry); setPickedName(''); setChecking(false); setRebuildError(null);
      setProjects(await localProjects());
    } catch { setError({ kind: 'continueError', paths: [] }); }
    finally { jobRef.current = null; setOpening(false); }
  };
  return <main onDragOver={event => event.preventDefault()} onDrop={event => { event.preventDefault(); void openFile(event.dataTransfer.files[0]); }}>
    <header className="toolbar">
      <div className="brand"><h1>{t.product}</h1><p>{t.subtitle}</p></div>
      <nav aria-label={t.tools}>
        <input ref={fileInput} type="file" accept=".json,application/json" hidden aria-label={t.rigFile}
          onChange={event => { void openFile(event.target.files?.[0]); event.target.value = ''; }} />
        {pose ? <a className="pose-back" href={`/library/${encodeURIComponent(pose.characterId)}`}>← {pose.characterId}</a> : <details ref={openMenu} className="open-menu" inert={job !== null || opening} onToggle={event => {
          if (event.currentTarget.open) void localProjects().then(setProjects);
        }}><summary>{t.openProject}<Icon name="chevron" /></summary>
          <div className="project-menu"><p className="project-help">{t.projectHelp}</p>
            {projects && <div className="project-list" aria-label={t.localProjects}>
              {projects.length === 0 && <p>{t.noProjects}</p>}
              {projects.map(project => <button key={project.name} className={project.error ? 'unreadable-project' : undefined} disabled={opening || !!project.error} data-testid={`project-${project.name}`} onClick={() => { void openLocal(project); }}>
                <strong>{project.readOnly ? t.sampleProject : project.name}</strong><small>{project.relativePath}</small>
                <small>{project.error ? <>{t.unreadableProject} ({project.error.code}) · {project.error.path}</> : <>{t.updated}: {new Date(project.updatedAt).toLocaleString(locale)}
                  {project.hasSprites && <span className="badge">{t.drawnVariants}</span>}{project.readOnly && <span className="badge">{t.readOnly}</span>}</>}</small>
              </button>)}
            </div>}
            <button onClick={chooseFile}>{t.openRig}</button>
          </div>
        </details>}
        <button className="icon-button" aria-label={t.save} disabled={saving || job !== null || opening} title={`${t.save} · ⌘S`} onClick={() => { void save(); }}><Icon name="save" /></button>
        <span className="toolbar-divider" />
        <button className="icon-button" aria-label={t.undo} title={`${t.undo} · ⌘Z`} disabled={!history.canUndo || job !== null || opening} onClick={() => setRig(history.undo())}><Icon name="undo" /></button>
        <button className="icon-button" aria-label={t.redo} title={`${t.redo} · ⇧⌘Z`} disabled={!history.canRedo || job !== null || opening} onClick={() => setRig(history.redo())}><Icon name="redo" /></button>
        <span className="toolbar-divider" />
        <button className="icon-button" aria-label={t.help} title={t.help} aria-expanded={help} onClick={() => setHelp(current => !current)}><Icon name="help" /></button>
        <div className="language-toggle" role="group" aria-label={t.language}>
          <button aria-label={t.english} aria-pressed={language === 'en'} onClick={() => setLanguage('en')}>{t.enCode}</button>
          <button aria-label={t.japanese} aria-pressed={language === 'ja'} onClick={() => setLanguage('ja')}>{t.jaCode}</button>
          <button aria-label={t.chinese} aria-pressed={language === 'zh'} onClick={() => setLanguage('zh')}>{t.zhCode}</button>
        </div>
      </nav>
    </header>
    {pose && lock.state === 'readonly' && <div className="stale" role="alert" data-testid="pose-lock">
      <p>This tab is read-only: the Pose is open in another tab, or its lock could not be taken.</p>
      <button className="primary" onClick={() => { void lock.takeOver(); }}>Open in this tab; take over</button>
    </div>}
    {(localProject || pickedName) && <div className="project-location" data-testid="project-location">
      <strong>{localProject?.readOnly ? t.sampleProject : localProject?.name || pickedName}</strong>
      {localProject && <><CopyButton value={localProject.absolutePath} label={t.copyPath} icon />
      <button className="icon-button" aria-label={navigator.platform.includes('Mac') ? t.showFinder : t.showFolder} title={navigator.platform.includes('Mac') ? t.showFinder : t.showFolder} onClick={() => { void reveal(); }}><Icon name="folder" /></button>
      {localProject.readOnly && <span className="badge">{t.readOnly}</span>}</>}
    </div>}
    {notice && <div role="status" className="save-notice">{t[notice.key]}{notice.path && ` ${notice.path}`}</div>}
    {help && <Help onClose={() => setHelp(false)} onGuide={() => { setGuide(true); setHelp(false); }} />}
    {(dragStale ?? changed.length > 0) && <div className="stale" data-testid="stale-banner"><p role="status">{localProject && !localProject.readOnly ? t.staleLocal : sampleEditing ? t.staleSample : listedProject ? t.staleListed : t.stale}</p><small>{t.changedParts}: {changed.map(key => parts[key as PartGroup]?.[0] ?? title(key)).join(' · ')}</small>
      {localProject && !localProject.readOnly ? <button className="primary" disabled={job !== null || saving} onClick={() => { setRebuildError(null); void runJob('rebuild').catch(error => setRebuildError(error instanceof ProjectJobError ? error : new ProjectJobError('toolFailed'))); }}>{job === 'rebuild' ? t.rebuilding : t.rebuild}</button> : <><small>{sampleEditing ? t.sampleRebuildReason : t.folderRebuildReason}</small>{sampleEditing || listedProject ? <button className="primary" disabled={opening || saving || job !== null || (sampleEditing && !rootPath)} onClick={() => { void continueEditing(); }}>{opening ? t.operationBusy : sampleEditing ? t.copyContinue : t.reopenListed}</button> : <p>{t.rebuildUnavailable}</p>}</>}
      {rebuildError && <JobFeedback error={rebuildError} rig={rig} />}
      {error?.kind === 'continueError' && errorNotice}
    </div>}
    {!sourceUrl && <section className="panel empty-project"><h2>{checking ? t.checking : t.emptyTitle}</h2><p>{t.projectHelp}</p><p>{t.emptyHelp}</p><AskAgent newProject rootPath={rootPath} />{errorNotice}</section>}
    {sourceUrl && <div className="workspace">
      <div className="parts-container" inert={job !== null || opening}><PartList rig={rig} visible={visible} selected={selected} onSelect={selectPart} onFocus={group => { selectPart(group); setFocusRequest(current => ({ group, id: (current?.id ?? 0) + 1 })); }} onVisible={setVisible} /></div>
      <section className="panel editor-panel" inert={job !== null || opening}>
        <div className="panel-title"><h2>{t.source}</h2><span>{rig.image.width} × {rig.image.height} {t.px}</span></div>
        <div className="canvas-stage">
          <EditorCanvas sourceUrl={sourceUrl} rig={rig} visible={visible} selected={selected} onSelect={setSelected} onChange={update} focusRequest={focusRequest}
            onBegin={() => { history.begin(); setDragStale(changed.length > 0); }}
            onEnd={() => { history.end(); setRig(structuredClone(history.present)); setDragStale(null); }} />
          {guide && <FirstGuide onDismiss={dismissGuide} />}
        </div>
      </section>
      <div className="right-column">
        <Preview rig={rig} assets={assets} hasMouthSprites={mouthSprites} onDrawMouth={() => setMouthRequest(value => value + 1)} />
        <VariantsPanel project={localProject} projectPath={localProject?.relativePath ?? (pickedName ? `<${pickedName}>` : 'samples/miko-qipao')} assets={assets} rootPath={rootPath} busy={job !== null || saving} stale={changed.length > 0} onRun={runJob} mouthRequest={mouthRequest} onMouthPresence={setMouthSprites} />
        {!localProject && !pickedName && !pose && <details className="panel new-illustration"><summary>{t.newIllustration}</summary><AskAgent newProject rootPath={rootPath} /></details>}
        <aside className="panel inspector" inert={job !== null || opening}>
          <div className="selection-heading"><h2>{selectedPart?.[0] ?? t.selection}</h2></div>
          {errorNotice}
          {selectedPart ? <><p className="part-description">{selectedPart[1]}</p><p className="part-tip"><strong>{t.tip}</strong> {selectedPart[2]}</p>
            <div className="fields">{selected && <RigFields rig={rig} path={selected} onChange={(path, value) => update(setAt(rig, path, value))} />}</div></>
            : <div className="selection-empty"><p>{t.selectPart}</p><GuideSteps /></div>}
        </aside>
      </div>
    </div>}
  </main>;
}
