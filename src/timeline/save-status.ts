// The Episode editor's save status in the header (spec §2, §8). Pure.

export interface SaveState {
  /** a Save in progress, or the last Save's failure */
  save: { kind: 'idle' | 'saving' | 'error'; text?: string };
  dirty: boolean;
  /** the time of the last successful autosave since the last Save */
  autosavedAt: string | null;
  /** the last autosave's failure, until an autosave or a Save succeeds */
  autosaveError: string | null;
}

/** The header text, and whether it reports a failure. A failed autosave is shown until one succeeds. */
export function saveStatus({ save, dirty, autosavedAt, autosaveError }: SaveState): { text: string; error: boolean } {
  if (save.kind === 'saving') return { text: 'Saving…', error: false };
  if (save.kind === 'error') return { text: `Save failed: ${save.text}`, error: true };
  if (!dirty) return { text: 'Saved', error: false };
  if (autosaveError) return { text: `Unsaved changes · Autosave failed: ${autosaveError}`, error: true };
  return { text: autosavedAt ? `Unsaved changes · autosaved ${autosavedAt}` : 'Unsaved changes', error: false };
}
