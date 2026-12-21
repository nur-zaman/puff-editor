# Handover: build Puff Editor, unattended

You are starting a long, **unattended** build session. Nobody will answer questions. Read this whole file before acting, then work until the stop condition at the end.

## What you're building

Puff Editor is a podcast-to-avatar-video editor built on a one-time copy of mesh-avatar-studio. Planning is finished.

**`docs/build-spec.md` is the authority.** Every technical decision is already made there. Read it fully before writing code, and read these too:

- `CONTEXT.md`: glossary. Use these terms in code, UI copy, issues and commits.
- `docs/product-decisions.md` and `docs/adr/`: the owner's settled decisions.
- `CLAUDE.md`: repo instructions.
- `docs/agents/issue-tracker.md`: how this repo uses GitHub issues through `gh`.

The closed tickets of the planning map (GitHub issues #2–#17, map #1) hold the reasoning behind each decision. Each spec section links them. Read a ticket only when the spec's wording is ambiguous.

## Environment facts

- **Machine:** Windows 11. You have PowerShell and Git Bash.
- **Repo:** `E:\puff-editor` (GitHub `nur-zaman/puff-editor`, private). The default branch is `main`.
- **Upstream source:** `E:\Projects\mesh-studio`, at commit `0d1ecf0`. Its stack is React 19, Vite 7, TypeScript, Vitest and Playwright. Its scripts are `dev`, `test` (vitest run), `lint`, `build` (`tsc --noEmit && vite build`) and `e2e`, plus Python tools in `tools/`.
- **What to copy:** copy upstream's **tracked files only** (`git -C E:/Projects/mesh-studio ls-files`). Its `node_modules`, `dist`, `work`, `chars`, `test-results` and `projects` are untracked.
- **Example avatar:** `E:\Projects\mesh-studio\projects\my-avatar`. It isn't tracked upstream.
- **ffmpeg 8.0** is on PATH.
- **Rhubarb 1.14.0 for Windows** is unpacked at `E:\puff-tools\rhubarb-dl\Rhubarb-Lip-Sync-1.14.0-Windows\` (the zip is beside it).
- **Earlier lip sync experiments:** `E:\puff-tools\lipsync-test\` holds `render-review.mjs`, a throwaway headless renderer that drives the engine at fixed steps. It's useful as a reference only.

## Phase 1: one-time copy (one PR)

1. **Copy upstream.** Branch `build/upstream-copy` from `main`. Copy upstream's tracked files into the repo root, keeping this repo's existing `docs/`, `CONTEXT.md` and `CLAUDE.md`.
   - Merge upstream's `CLAUDE.md`/`AGENTS.md` guidance into ours only where it still applies (rig-agent instructions do; live-streaming instructions don't).
   - Keep upstream's `docs/` files under `docs/` (agent-guide, reference, rig-fields, rig-mapping).
2. **Remove live streaming:** delete `live.html`, `stream.html`, `src/live/`, the live relay server (`live-relay.ts` and its registration in `vite.config.ts`), `start-phone.bat` and the `@mediapipe/tasks-vision` dependency. Fix anything that imported them.
3. **Licence and credit:** keep upstream's `LICENSE` as the MIT notice for the copied code, and add a README credit to mesh-avatar-studio.
4. **Workspace:** add `workspace/` to `.gitignore`. Add a setup step (a script in `tools/`, also run by `start.bat`) that copies `my-avatar` into `workspace/library/characters/my-avatar/poses/default/` the first time, and writes `character.json` with default alignment (spec §2).
5. **Rhubarb:** add `tools/fetch-rhubarb.mjs`. It downloads the official 1.14.0 Windows zip from the GitHub release, checks its sha256 (hardcode the hash of the local zip at `E:\puff-tools\rhubarb-dl\`), and unpacks it into `vendor/rhubarb/` with its `LICENSE.md` beside the binary. Git-ignore the binary. Don't commit an 87 MB binary.
6. **Verify:** run `npm ci`, `npm run lint`, `npm test` and `npm run build`, then start `npm run dev` and confirm the rig editor loads `my-avatar`. Use the `run` skill, or Playwright, to take a screenshot.
7. **Ship:** commit this handover file too, then open the PR and merge it (see "Merging").

## Phase 2: turn the spec into build issues

1. **Tracking issue:** create one issue titled `Build: Puff Editor full timeline` with the label `build:tracking`. Its body is a checklist of the issues below, in dependency order, plus a "Decisions made during build" section.
2. **Build issues:** create one issue per vertical slice, each labelled `build` and added as a **sub-issue** of the tracking issue.
   - Each body has a `## Spec` section that links the spec sections and quotes nothing at length.
   - Each body also has a `## Done when` checklist of observable outcomes: tests that pass, or a behaviour you can check in the running app.
   - Size each issue to one focused session. Split anything bigger.
3. **Slices to start from.** Adjust the boundaries where the code shows a better seam.
   - engine determinism: fixed step, removing `Math.random`, `getState`/`setState`, simulate-only stepping (§3)
   - behavior plan (§5)
   - brain/physics split per Avatar and Pose (§3, §6)
   - renderer split and compositor with readback (§3, §7)
   - Workspace server: routes, locks, trash, SSE hot-reload (§1)
   - `episode.json` model, migrations, undo, autosave (§2)
   - import pipeline: media copy, hashing, proxies, peaks, loudness pass, Rhubarb (§2, §4, §7)
   - Talking and the gate, lip sync evaluation, Mute-mouth (§4)
   - auto-level and audio mix (§10)
   - SPA shell and home page (§1)
   - Character page and Pose alignment (§1, §6)
   - timeline lanes and interactions (§8)
   - preview playback and the checkpoint worker (§9)
   - render queue, the `/render` page and encoders (§11)
   - Make short from range (§12)
   - Layout editing and presets
4. **Blocking:** wire edges with GitHub's native dependencies (`docs/agents/issue-tracker.md`, "Blocking").

## Phase 3: work the issues

Loop until the stop condition:

1. **Pick:** the first open `build` issue in tracking-checklist order that has no open blockers and no assignee. Assign it to yourself (`gh issue edit <n> --add-assignee @me`) before any work.
2. **Implement:** start from up-to-date `main` on a branch named `build/<short-name>`.
   - Use the `mattpocock-skills:tdd` skill for logic: behavior plan, gate, cut rules, schema migrations, checkpoint invalidation and the audio-gain math.
   - Use `mattpocock-skills:codebase-design` when choosing module seams.
3. **Verify** before opening the PR: lint, unit tests, typecheck and build must all pass. For UI or render work, also run the app and look at it with a screenshot through Playwright or the `run` skill.
   - Determinism work needs a test proving that two runs are bit-identical.
   - Render work needs an ffprobe check of the output file.
4. **PR:** the body links the issue (`Closes #n`), lists the "Done when" items with how each was verified, and lists every "decision made during build". Then merge (see "Merging"), check that the issue closed, and tick it on the tracking issue.

### When the spec is silent or ambiguous
- **Don't stop and don't ask.** Pick the simplest option consistent with the spec and the glossary.
- **Record it:** add one line under "Decisions made during build" on the tracking issue, and mention it in the PR.
- **Hard to reverse?** If the choice touches the on-disk format, public routes or anything the owner would notice, also write a short ADR in `docs/adr/`.
- **Never contradict the spec.** If building shows a spec decision is unworkable, don't silently deviate. Open an issue labelled `needs-owner` that explains the problem and the options, then work on something else.

### Work that needs the owner
Some checks can't be done unattended:
- the DaVinci Resolve alpha import test (§13.1);
- judging lip sync on the owner's voice (§13.4);
- anything requiring the owner's taste beyond the spec.

For each, open a `needs-owner` issue with a precise checklist and the artifacts the owner needs (file paths, commands), and continue. §13.2, 13.3 and 13.5 can be measured by you; record the results on the relevant issue.

## Merging

You may merge your own PRs (`gh pr merge <n> --merge --delete-branch`), but only when:
- lint, tests, typecheck and build pass locally, and CI passes if CI exists;
- you've read the full diff once with fresh eyes for correctness bugs (use the `code-review` skill at `medium` effort).

Never merge a PR with failing checks or unresolved findings.

## Hard rules

- **Git:**
  - Never push directly to `main`, force-push, rewrite published history or skip hooks.
  - Never commit secrets, `workspace/`, `vendor/rhubarb/` binaries, media or renders.
- **Data:**
  - Don't touch `E:\Projects\mesh-studio`; treat it as read-only.
  - Don't delete anything outside this repo.
- **Scope:**
  - Don't build anything in the spec's "Out of scope" section.
  - Don't add upstream tracking.
  - Don't publish anything outside this private repo.
- **Dependencies:**
  - Prefer what the spec names: Mediabunny (MPL-2.0, unmodified) and, optionally, dnd-timeline (MIT).
  - Avoid GPL and LGPL packages.
  - Any other new dependency needs a "decision made during build" line.
- **Licences:** the README credits mesh-avatar-studio (MIT), Rhubarb (MIT) and Mediabunny (MPL-2.0).
- **No fakes:** don't claim something works without having run it. If a check can't run, say so in the PR and on the issue.

## Stop condition and final report

Stop when every `build` issue is closed, or when every remaining one is blocked by a `needs-owner` issue.

Then post a final comment on the tracking issue covering:
- what was built (merged PRs);
- what's left and why;
- every `needs-owner` issue, with what the owner must do;
- the measured numbers (render fps, per-frame cost);
- how to start the app (`start.bat`, `PUFF_WORKSPACE`).

End the session with the same summary.
