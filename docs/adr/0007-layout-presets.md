# Layout presets: one Workspace file, three routes, applied by Avatar order

A Layout preset saves the Avatars' placements (`x, y, scale, flip`) under a name, so a framing made once can be reused in other Episodes.

- **Where they live.** All presets are in `<workspace>/layouts.json` as `{ "presets": LayoutPreset[] }`, with `LayoutPreset = {id, name, width, height, avatars}` from `src/scene/layout.ts`. They are Workspace-level, not per Episode, because the point is to share a framing across Episodes. So no Episode lock is needed to change them.
- **Writes** go through one queue per server, so concurrent saves never drop each other. Each write goes to a temp file and is then renamed into place, with retries on EPERM/EBUSY/EACCES for Windows scanners. A missing file means no presets. A file that can't be parsed or holds an invalid preset gives 500 on every route and is never overwritten, so a hand edit is not lost.
- **Routes:**
  - `GET /api/layouts` returns `200 {presets}`, sorted by name.
  - `POST /api/layouts {name, width, height, avatars}` returns `201 {preset}`. The id is the name's slug (`slugify`, max 63 characters) made unique with `-2`, `-3`… (`freeId`). Invalid input gives 400. A preset with the same name (case-insensitive) and the same width×height is replaced and keeps its id. This is "save over". Only the four placement fields of each Avatar are stored.
  - `DELETE /api/layouts/<id>` returns `200 {deleted: true}`, or 404.
  - After every change the server sends the SSE event `layouts` with `{presets}`. The editor's menu doesn't open a second event stream for it: it reads the list each time it opens.
- **Applying** goes by Avatar order: the first saved placement goes to the first Avatar, and so on (`applyPreset`). Extra Avatars keep their Layout, and extra placements are ignored.
- **Only presets with the Episode's frame size are offered** (`matchingPresets`). Pixel positions saved for 1920×1080 mean nothing in a 1080×1920 Short, so a preset is never rescaled to another size.
