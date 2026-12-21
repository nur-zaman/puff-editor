# Workspace server routes: /api for JSON, /files for raw files

The local server exposes the Workspace to the browser under two prefixes: `/api/...` for JSON operations (Library, Episodes, locks, trash, the render queue, and the `/api/events` Server-Sent Events stream) and `/files/...` for raw Library and Episode files (Pose images and rigs, media, proxies, exports), served with byte ranges so `<video>` and Mediabunny can seek. Upstream's `/__studio/...` routes stay as they are for the inherited rig editor until it moves onto these routes.

Only same-origin requests to `127.0.0.1`/`localhost` are accepted. Writing an Episode needs the lock token of the tab that holds it (`X-Lock-Token`, 423 otherwise), so a read-only second tab can never save over the first.

Ids in routes are the folder slugs (`a-z`, `0-9`, `-`). An Episode's display name is its id, since `episode.json` has no name field.
