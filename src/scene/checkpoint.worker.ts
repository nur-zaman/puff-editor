// The checkpoint worker (spec §9): runs the same simulation as the preview, simulate-only, and
// fills checkpoints eagerly from the first invalid one, posting each as it is made.
import { CheckpointFiller, type SceneSource } from './sim';

export type ToWorker = { type: 'source'; source: SceneSource; invalidated: [string, number][] };
export type FromWorker =
  | { type: 'checkpoint'; avatarId: string; generation: number; frame: number; state: unknown }
  | { type: 'idle' }
  | { type: 'error'; message: string };

const post = (m: FromWorker) => (self as unknown as Worker).postMessage(m);
const filler = new CheckpointFiller((avatarId, generation, frame, state) => post({ type: 'checkpoint', avatarId, generation, frame, state }));
let running = false;

/** Works in ~8 ms slices so a new source is picked up between them. */
function run() {
  if (running) return;
  running = true;
  const slice = () => {
    const until = performance.now() + 8;
    try {
      while (performance.now() < until) if (!filler.work()) { running = false; post({ type: 'idle' }); return; }
    } catch (e) { running = false; post({ type: 'error', message: e instanceof Error ? e.message : String(e) }); return; }
    setTimeout(slice, 0);
  };
  slice();
}

self.onmessage = (e: MessageEvent<ToWorker>) => {
  if (e.data.type !== 'source') return;
  try { filler.update(e.data.source, new Map(e.data.invalidated)); } catch (err) { post({ type: 'error', message: err instanceof Error ? err.message : String(err) }); return; }
  run();
};
