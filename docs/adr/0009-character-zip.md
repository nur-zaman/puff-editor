# A Character moves between Workspaces as a .zip

`GET /api/library/<id>/export` returns `<id>.zip`; `POST /api/library/import` (body: the zip, `application/zip`) adds one and answers `{ id, name }`. The buttons are **Export** on the Character page and **Import Character…** in the Library.

The zip holds the Library's own files, `<id>/character.json` and `<id>/poses/<poseId>/…`, so a folder zipped by hand imports too. Only `.json`, `.png`, `.md` and `.txt` files travel; the rigging agent's `work/` and `review/` folders, dot files and Poses missing from `character.json` don't.

An import never replaces a Character. If its id or name is taken, it gets the next free one (`miko-2`, `Miko (2)`). A fresh install already has a `my-avatar`, so this is the common case. Episodes refer to Characters by id, so an Episode copied by hand from another Workspace won't find a Character that was renumbered.

A zip can come from anyone, so before anything is written the server checks its paths, unpacked size, `character.json` and every `rig.json`. It writes to a scratch folder and renames that into the Library.
