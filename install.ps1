<#
.SYNOPSIS
  Installs Puff Editor on this Windows PC: prerequisites, the app, Rhubarb Lip Sync and a Workspace.

.DESCRIPTION
  Run it again to update: it finds the existing install, keeps its Workspace and says which version it went from and to.
  1. Checks for Git, Node.js 22.17+ and ffmpeg/ffprobe, and installs any that are missing with winget.
     uv (Python) is installed too with -WithRigTools; only Pose rigging needs it.
  2. Clones the app into -InstallDir, or pulls the latest -Branch if it is already there.
  3. Runs npm ci, fetches Rhubarb Lip Sync into vendor\rhubarb (sha256-checked) and seeds the Workspace.
  4. Adds a "Puff Editor" shortcut to the desktop and the Start menu that runs start.bat.

.EXAMPLE
  irm https://raw.githubusercontent.com/nur-zaman/puff-editor/main/install.ps1 | iex
  One line, from any PowerShell window, with the default options.
.EXAMPLE
  & ([scriptblock]::Create((irm https://raw.githubusercontent.com/nur-zaman/puff-editor/main/install.ps1))) -Workspace D:\PuffWorkspace -Launch
  The same, with options.
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File install.ps1
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File install.ps1 -InstallDir D:\Apps\PuffEditor -Workspace D:\PuffWorkspace -Launch
#>
[CmdletBinding()]
param(
  # Where the app is installed.
  [string]$InstallDir = (Join-Path $env:LOCALAPPDATA 'PuffEditor'),
  # The Workspace (Library and Episodes). Defaults to the one chosen last time, else "workspace" inside the install folder.
  [string]$Workspace = '',
  [string]$RepoUrl = 'https://github.com/nur-zaman/puff-editor.git',
  [string]$Branch = 'main',
  # Also install uv (Python tooling) for rigging Poses.
  [switch]$WithRigTools,
  # Don't install ffmpeg; use one you already have (on PATH, or PUFF_FFMPEG / PUFF_FFPROBE).
  [switch]$SkipFfmpeg,
  # Don't create desktop and Start menu shortcuts.
  [switch]$NoShortcut,
  # Start Puff Editor when the install finishes.
  [switch]$Launch
)

$ErrorActionPreference = 'Stop'
$MinNode = [version]'22.17.0'

function Write-Step([string]$text) { Write-Host "`n==> $text" -ForegroundColor Cyan }
function Write-Ok([string]$text) { Write-Host "    $text" -ForegroundColor Green }
function Write-Note([string]$text) { Write-Host "    $text" -ForegroundColor Yellow }

function Update-SessionPath {
  # winget installs update the registry PATH; pick it up without opening a new shell
  $machine = [Environment]::GetEnvironmentVariable('Path', 'Machine')
  $user = [Environment]::GetEnvironmentVariable('Path', 'User')
  $env:Path = (@($machine, $user) | Where-Object { $_ }) -join ';'
}

function Test-Command([string]$name) { [bool](Get-Command $name -ErrorAction SilentlyContinue) }

function Install-WithWinget([string]$id, [string]$label) {
  if (-not (Test-Command 'winget')) {
    throw "$label is missing and winget isn't available to install it. Install $label yourself, then run this script again."
  }
  Write-Note "Installing $label with winget ($id)..."
  & winget install --id $id --exact --silent --accept-package-agreements --accept-source-agreements --disable-interactivity
  if ($LASTEXITCODE -ne 0 -and $LASTEXITCODE -ne -1978335189) { # -1978335189: already installed
    throw "winget could not install $label (exit code $LASTEXITCODE)."
  }
  Update-SessionPath
}

function Get-NodeVersion {
  if (-not (Test-Command 'node')) { return $null }
  try { return [version]((& node --version).TrimStart('v')) } catch { return $null }
}

function Get-AppVersion {
  try { return (Get-Content (Join-Path $InstallDir 'package.json') -Raw | ConvertFrom-Json).version } catch { return '?' }
}

# The Workspace of the existing install: workspace.txt, or for installs made before that file, the shortcut's argument.
function Get-SavedWorkspace {
  $file = Join-Path $InstallDir 'workspace.txt'
  if (Test-Path $file) { return ([IO.File]::ReadAllText($file)).Trim() }
  $shell = New-Object -ComObject WScript.Shell
  foreach ($folder in @([Environment]::GetFolderPath('Desktop'), [Environment]::GetFolderPath('Programs'))) {
    $path = Join-Path $folder 'Puff Editor.lnk'
    if (-not (Test-Path $path)) { continue }
    $link = $shell.CreateShortcut($path)
    if ($link.TargetPath -eq (Join-Path $InstallDir 'start.bat')) { return $link.Arguments.Trim().Trim('"') }
  }
  return ''
}

# Programs running from the install folder: npm ci can't replace files they hold open.
function Test-AppRunning {
  $prefix = $InstallDir.TrimEnd('\') + '\'
  [bool](Get-CimInstance Win32_Process -Filter "Name='node.exe' OR Name='esbuild.exe'" | Where-Object {
    "$($_.ExecutablePath) $($_.CommandLine)".IndexOf($prefix, [StringComparison]::OrdinalIgnoreCase) -ge 0 })
}

function Invoke-Checked([string]$what, [scriptblock]$block) {
  & $block
  if ($LASTEXITCODE -ne 0) { throw "$what failed (exit code $LASTEXITCODE)." }
}

if ($env:OS -ne 'Windows_NT') { throw 'Puff Editor runs on Windows (it bundles the Windows build of Rhubarb).' }

$InstallDir = [IO.Path]::GetFullPath($InstallDir)
$updating = Test-Path (Join-Path $InstallDir '.git')
if (-not $updating -and -not $PSBoundParameters.ContainsKey('InstallDir')) {
  # PuffEditor-Setup-<version>.exe (packaging/puff-editor.iss) makes its own kind of install; don't add a second one beside it
  $packaged = Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\{6E0B5B0E-3C0B-4B7D-9C55-9B1B6A1E7F42}_is1' -ErrorAction SilentlyContinue
  if ($packaged) {
    throw "Puff Editor $($packaged.DisplayVersion) was installed here with PuffEditor-Setup. Update it by running a newer PuffEditor-Setup-<version>.exe. To add a separate copy from source, pass -InstallDir."
  }
}
if ($updating) {
  if (Test-AppRunning) { throw 'Puff Editor is running. Close its window, then run this script again.' }
  $oldVersion = Get-AppVersion
  if (-not $Workspace) { $Workspace = Get-SavedWorkspace }
}

# --- 1. Prerequisites -------------------------------------------------------------------------
Write-Step 'Checking prerequisites'

if (-not (Test-Command 'git')) { Install-WithWinget 'Git.Git' 'Git' }
if (-not (Test-Command 'git')) { throw 'Git is still not on PATH. Open a new PowerShell window and run this script again.' }
Write-Ok "Git: $((& git --version) -replace 'git version ', '')"

$node = Get-NodeVersion
if (-not $node -or $node -lt $MinNode) {
  if ($node) { Write-Note "Node.js $node is older than $MinNode." }
  Install-WithWinget 'OpenJS.NodeJS.LTS' 'Node.js LTS'
  $node = Get-NodeVersion
}
if (-not $node -or $node -lt $MinNode) {
  throw "Node.js $MinNode or later is needed (found: $(if ($node) { $node } else { 'none' })). Install it from https://nodejs.org, then run this script again."
}
Write-Ok "Node.js: $node"

$ffmpegOk = (Test-Command 'ffmpeg') -and (Test-Command 'ffprobe')
$ffmpegEnvOk = $env:PUFF_FFMPEG -and (Test-Path $env:PUFF_FFMPEG) -and $env:PUFF_FFPROBE -and (Test-Path $env:PUFF_FFPROBE)
if ($ffmpegOk -or $ffmpegEnvOk) {
  Write-Ok 'ffmpeg and ffprobe: found'
} elseif ($SkipFfmpeg) {
  Write-Note 'ffmpeg not found, and -SkipFfmpeg was given. Imports and renders will fail until ffmpeg and ffprobe are on PATH or PUFF_FFMPEG / PUFF_FFPROBE are set.'
} else {
  Install-WithWinget 'Gyan.FFmpeg' 'ffmpeg'
  if ((Test-Command 'ffmpeg') -and (Test-Command 'ffprobe')) { Write-Ok 'ffmpeg and ffprobe: installed' }
  else { Write-Note 'ffmpeg was installed but is not on PATH in this window yet. Open a new window before starting Puff Editor.' }
}

if ($WithRigTools) {
  if (-not (Test-Command 'uv')) { Install-WithWinget 'astral-sh.uv' 'uv' }
  if (Test-Command 'uv') { Write-Ok "uv: $((& uv --version))" } else { Write-Note 'uv is not on PATH in this window yet; open a new window before rigging.' }
}

# --- 2. The app -------------------------------------------------------------------------------
Write-Step "$(if ($updating) { 'Updating' } else { 'Getting' }) Puff Editor in $InstallDir"
if ($updating) {
  Push-Location $InstallDir
  try {
    $dirty = & git status --porcelain --untracked-files=no
    if ($dirty) { throw "$InstallDir has local changes to tracked files; commit or discard them, then run this script again." }
    $oldCommit = & git rev-parse HEAD
    Invoke-Checked 'git fetch' { git fetch --quiet origin $Branch }
    Invoke-Checked 'git checkout' { git checkout --quiet $Branch }
    Invoke-Checked 'git pull' { git pull --quiet --ff-only origin $Branch }
    if ((& git rev-parse HEAD) -eq $oldCommit) { Write-Ok "Already the latest: $(Get-AppVersion) ($((& git log -1 --format='%h %s')))" }
    else { Write-Ok "Updated $oldVersion to $(Get-AppVersion) ($((& git log -1 --format='%h %s')))" }
  } finally { Pop-Location }
} else {
  if ((Test-Path $InstallDir) -and (Get-ChildItem $InstallDir -Force | Select-Object -First 1)) {
    throw "$InstallDir exists and isn't a Puff Editor install. Choose another -InstallDir, or empty that folder."
  }
  $parent = Split-Path $InstallDir -Parent
  if ($parent) { New-Item -ItemType Directory -Force $parent | Out-Null }
  Invoke-Checked 'git clone' { git clone --quiet --branch $Branch $RepoUrl $InstallDir }
  Write-Ok 'Cloned.'
}

# --- 3. Dependencies, Rhubarb, Workspace ------------------------------------------------------
Push-Location $InstallDir
try {
  Write-Step 'Installing dependencies (npm ci)'
  Invoke-Checked 'npm ci' { npm ci --no-audit --no-fund }

  Write-Step 'Fetching Rhubarb Lip Sync'
  Invoke-Checked 'Rhubarb download' { node tools/fetch-rhubarb.mjs }

  if (-not $Workspace) { $Workspace = Join-Path $InstallDir 'workspace' }
  $Workspace = [IO.Path]::GetFullPath($Workspace)
  Write-Step "Setting up the Workspace at $Workspace"
  Invoke-Checked 'Workspace setup' { node tools/setup-workspace.mjs $Workspace }
  # remembered for the next update
  [IO.File]::WriteAllText((Join-Path $InstallDir 'workspace.txt'), $Workspace)
} finally { Pop-Location }

# --- 4. Shortcuts -----------------------------------------------------------------------------
$startBat = Join-Path $InstallDir 'start.bat'
if (-not $NoShortcut) {
  Write-Step 'Adding shortcuts'
  $shell = New-Object -ComObject WScript.Shell
  $places = @([Environment]::GetFolderPath('Desktop'), [Environment]::GetFolderPath('Programs'))
  foreach ($folder in $places) {
    $link = $shell.CreateShortcut((Join-Path $folder 'Puff Editor.lnk'))
    $link.TargetPath = $startBat
    $link.Arguments = "`"$Workspace`""
    $link.WorkingDirectory = $InstallDir
    $link.Description = 'Start Puff Editor (opens http://127.0.0.1:5173/)'
    $link.Save()
  }
  Write-Ok 'Desktop and Start menu: "Puff Editor"'
}

Write-Step 'Done'
Write-Host "    Start it with the Puff Editor shortcut, or: `"$startBat`" `"$Workspace`""
Write-Host '    Then open http://127.0.0.1:5173/ in your browser.'
Write-Host '    On a PC with two GPUs, set your browser to "High performance" in Settings > System > Display > Graphics so renders draw on the faster one.'

if ($Launch) {
  Start-Process -FilePath $startBat -ArgumentList "`"$Workspace`"" -WorkingDirectory $InstallDir
  Start-Sleep -Seconds 5
  Start-Process 'http://127.0.0.1:5173/'
}
