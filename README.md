# Puff Editor

A video editor built for one workflow: turning recorded podcast audio into a video of rigged 2D avatars that lip-sync to each speaker, with motions and expressions placed on a timeline, over a background and overlay clips.

Status: **building**. The build spec is [docs/build-spec.md](docs/build-spec.md); product decisions are in [docs/product-decisions.md](docs/product-decisions.md).

## Running it

Prerequisites: Node.js 22.17+ and **ffmpeg** (with ffprobe) on PATH. Puff Editor does not install ffmpeg; get a Windows build from https://ffmpeg.org/download.html, or set `PUFF_FFMPEG` and `PUFF_FFPROBE` to the full paths of `ffmpeg.exe` and `ffprobe.exe`. Rhubarb Lip Sync is installed for you (below); without it, lip sync can't be made and renders are refused until you run `npm run setup`, or start.bat, or click **Install Rhubarb** in the editor.

Windows: run `start.bat` (optionally `start.bat D:\my-workspace`). It installs dependencies, fetches Rhubarb Lip Sync into `vendor/rhubarb/`, seeds the Workspace and starts the local server at http://127.0.0.1:5173/.

The Workspace (Library and Episodes) is `PUFF_WORKSPACE`, or the argument to `start.bat`, and defaults to `./workspace` beside the app (git-ignored). Manually: `npm ci`, `npm run setup`, `npm run dev`.

## Credits

Puff Editor is built on a one-time copy of [mesh-avatar-studio](https://github.com/shinshin86/mesh-avatar-studio) by Yuki Shindo (shinshin86), which provides the avatar rigging editor and the WebGL mesh-avatar engine. mesh-avatar-studio is released under the MIT License (Copyright (c) 2026 Yuki Shindo); its license text is kept with the copied code.

Third-party components:

- **mesh-avatar-studio**: MIT. Its `LICENSE` is kept at the repository root for the copied code.
- **Rhubarb Lip Sync** 1.14.0 by Daniel S. Wolf: MIT. Fetched by `tools/fetch-rhubarb.mjs`; its `LICENSE.md` sits beside the binary in `vendor/rhubarb/`.
- **Mediabunny**: MPL-2.0, used as an unmodified npm dependency (added with video clip decoding).
