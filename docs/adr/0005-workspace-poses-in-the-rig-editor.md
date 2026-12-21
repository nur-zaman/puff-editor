# Workspace Poses open in the rig editor through /__studio/poses

The inherited rig editor reads and writes a project through upstream's `/__studio/projects/<name>/…` routes (rig save, rebuild, drawn variants, file reads). A Workspace Pose is served by the same handlers under `/__studio/poses/<characterId>/<poseId>/…`, with the Pose folder `library/characters/<c>/poses/<p>/` as the project. `GET /__studio/poses/<c>/<p>` describes it, with `baseUrl` set so the editor sends every later request there. The route `/rig/:characterId/:poseId` opens it, and the editor shows no project menu, folder picker or recent list.

Every write (rig save, rebuild, variant requests and imports) needs the tab's Pose lock (`X-Lock-Token` for `pose:<c>/<p>`, 423 otherwise). The lock comes from the Workspace server's `POST /api/locks` and is kept alive by a heartbeat. A second tab is read-only until it takes over. A closing tab releases its lock with `POST /api/locks/<token>/release`, because `navigator.sendBeacon` can only POST.

Jobs stage their copy next to the Pose (`.studio-job-*` in the Character's `poses/` folder). The Library listing ignores those folders because they start with a dot.

New Pose is `POST /api/library/<c>/poses?id=<slug>&name=<display name>` with the PNG as the body (`image/png`). It writes `source.png`, a `rig.draft.json` matching `tools/new-project.py` and an empty `work/`, then adds the Pose to `character.json`, aligned at its bottom centre.

`/rig` without ids keeps the bundled sample and the `projects/` list, which the agent pipeline and the inherited e2e suite use. The browser folder picker and the recent-projects history are removed (spec §1).
