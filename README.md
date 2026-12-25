# Puff Editor

A video editor built for one workflow: turning recorded podcast audio into a video of rigged 2D avatars that lip-sync to each speaker, with motions and expressions placed on a timeline, over a background and overlay clips.

Status: **building**. The build spec is [docs/build-spec.md](docs/build-spec.md); product decisions are in [docs/product-decisions.md](docs/product-decisions.md).

## Running it

### Windows installer

`PuffEditor-Setup-<version>.exe` installs Puff Editor on a 64-bit Windows 10 (1809+) or 11 PC. It contains everything the editor needs (Node.js, ffmpeg, Rhubarb and the npm packages), so it needs no admin rights, no internet and no prerequisites. It asks for a Workspace folder (default `%USERPROFILE%\Puff Editor`), which updating and uninstalling never touch. The shortcut opens a small window that runs the editor, and the editor in your browser; close the window to stop it. To update, run a newer installer: it finds the installed version, updates it in place and keeps the Workspace. Close Puff Editor first.

- Rigging a Pose's layers still needs [uv](https://docs.astral.sh/uv/) and Python 3.10+, which the installer doesn't include. The agent's rigging commands need a source checkout.
- The installer isn't code-signed, so SmartScreen may warn: **More info**, then **Run anyway**.
- Silent install: `PuffEditor-Setup-<version>.exe /VERYSILENT /WORKSPACE="D:\PuffWorkspace"` (also `/DIR="..."`).

Build it on Windows with `npm run installer`. It needs Inno Setup 6 (`winget install JRSoftware.InnoSetup`) and writes `release/`. The version comes from `package.json`: raise it for each release. The Node.js and ffmpeg versions and their sha256 are pinned in `tools/build-installer.mjs`.

### Moving a Character to another device

On the Character's page, click **Export** to save it as a .zip. On the other device, click **Import Character…** in the Library and pick the file. An import never replaces a Character: if the name is taken, it is added as a copy.

### From source

Prerequisites: Node.js 22.17+ and **ffmpeg** (with ffprobe) on PATH. Puff Editor does not install ffmpeg; get a Windows build from https://ffmpeg.org/download.html, or set `PUFF_FFMPEG` and `PUFF_FFPROBE` to the full paths of `ffmpeg.exe` and `ffprobe.exe`. Rhubarb Lip Sync is installed for you (below); without it, lip sync can't be made and renders are refused until you run `npm run setup`, or start.bat, or click **Install Rhubarb** in the editor.

Install on another Windows PC: open PowerShell and run

```powershell
irm https://raw.githubusercontent.com/nur-zaman/puff-editor/main/install.ps1 | iex
```

It installs whatever is missing (Git, Node.js LTS, ffmpeg) with winget, clones the app into `%LOCALAPPDATA%\PuffEditor` (or `-InstallDir`), installs dependencies, fetches Rhubarb, seeds the Workspace and adds a "Puff Editor" shortcut to the desktop and the Start menu. To pass options: `& ([scriptblock]::Create((irm <same URL>))) -Workspace D:\PuffWorkspace -Launch`. The options are `-InstallDir`, `-Workspace`, `-Branch`, `-WithRigTools` (also installs uv, for rigging Poses), `-SkipFfmpeg`, `-NoShortcut` and `-Launch`. Run it again to update: it keeps the Workspace you chose. While the repository is private, the one-line form only works where GitHub access is set up; use the Windows installer elsewhere.

Windows: run `start.bat` (optionally `start.bat D:\my-workspace`). It installs dependencies, fetches Rhubarb Lip Sync into `vendor/rhubarb/`, seeds the Workspace and starts the local server at http://127.0.0.1:5173/.

The Workspace (Library and Episodes) is `PUFF_WORKSPACE`, or the argument to `start.bat`, and defaults to `./workspace` beside the app (git-ignored). Manually: `npm ci`, `npm run setup`, `npm run dev`.

## Credits

Puff Editor is built on a one-time copy of [mesh-avatar-studio](https://github.com/shinshin86/mesh-avatar-studio) by Yuki Shindo (shinshin86), which provides the avatar rigging editor and the WebGL mesh-avatar engine. mesh-avatar-studio is released under the MIT License (Copyright (c) 2026 Yuki Shindo); its license text is kept with the copied code.

Third-party components:

- **mesh-avatar-studio**: MIT. Its `LICENSE` is kept at the repository root for the copied code.
- **Rhubarb Lip Sync** 1.14.0 by Daniel S. Wolf: MIT. Fetched by `tools/fetch-rhubarb.mjs`; its `LICENSE.md` sits beside the binary in `vendor/rhubarb/`.
- **Mediabunny**: MPL-2.0, used as an unmodified npm dependency (added with video clip decoding).
- **Node.js** (MIT) and **ffmpeg** (GPL v3, gyan.dev essentials build): shipped only in the Windows installer, with their licences; see its `THIRD-PARTY-NOTICES.txt`.
