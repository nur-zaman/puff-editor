# Puff Editor

Podcast-to-avatar-video editor, built on a one-time copy of mesh-avatar-studio. Build spec (every technical decision): `docs/build-spec.md`. Product decisions: `docs/product-decisions.md`. Glossary: `CONTEXT.md`.

The upstream reference code is cloned locally at `E:\Projects\mesh-studio` (engine in `src/engine/`, docs in `docs/`). The example avatar is `E:\Projects\mesh-studio\projects\my-avatar`.

## Agent skills

### Issue tracker

Issues live in this repo's GitHub Issues (private repo, `gh` CLI). Planning runs as a wayfinder map (`wayfinder:map` label). See `docs/agents/issue-tracker.md`.

### Domain docs

Single-context: `CONTEXT.md` + `docs/adr/` at the repo root. See `docs/agents/domain.md`.

## Rigging a Pose (from upstream's agent instructions)

The rig editor and the WebGL mesh avatar engine come from mesh-avatar-studio. To rig a Pose from an illustration, follow [docs/agent-guide.md](docs/agent-guide.md) in order, including coordinate calibration, zoomed grids, overlays and pose review. Field meanings are in [docs/rig-fields.md](docs/rig-fields.md).

- In this repo a Pose is rigged in place: wherever the agent guide says `projects/<name>/`, use the Pose folder `workspace/library/characters/<characterId>/poses/<poseId>/` (or the same path under `$PUFF_WORKSPACE`). Until the Character page build issue (#32) routes the rig editor through the Workspace server, the rig editor itself still lists only `projects/` and the bundled sample.
- Keep user images and all derived files in the Workspace. Never commit, upload or copy them outside this machine. Ask the user before sending an image to any external service.
- `workspace/`, `projects/` and scratch `work/` are git-ignored. Do not stage them or bypass their ignore rules.
- Keep `samples/` and `reference/` unchanged when preparing another illustration.
- Visually inspect generated images before reporting success; report remaining defects.
- The numerical deformation regression must remain 0 px (physics has floating-point tolerance).
- Use `npm run validate-rig -- <pose folder>/rig.draft.json` before building and `npm run render-poses -- <pose folder>` to produce local review images.

## Setup and checks

Use Node.js 22.17+ and Python 3.10+ with `uv`. `start.bat [workspace]` (or `npm run setup` then `npm run dev`) fetches Rhubarb into `vendor/rhubarb/` and seeds the Workspace. Checks:

```sh
npm run lint
npm test
npm run build
npm run e2e
uv run --with numpy --with pillow --with opencv-python-headless tools/test_build_layers.py
uv run tools/test_agent_tools.py
```
