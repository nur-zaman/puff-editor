; Puff Editor's Windows installer (Inno Setup 6.3+). Built by tools/build-installer.mjs, which passes
; AppVersion, StageDir (the staged app) and OutDir.
#define AppName "Puff Editor"

[Setup]
; the AppId ties updates and the uninstaller to earlier versions: never change it
AppId={{6E0B5B0E-3C0B-4B7D-9C55-9B1B6A1E7F42}
AppName={#AppName}
AppVersion={#AppVersion}
AppPublisher=Puff Editor
DefaultDirName={localappdata}\Programs\{#AppName}
; per user, no admin rights: the app writes its Vite cache beside itself
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0.17763
DisableProgramGroupPage=yes
; an update goes where the app already is, and doesn't ask again
DisableDirPage=auto
WizardStyle=modern
SetupIconFile={#StageDir}\puff.ico
UninstallDisplayIcon={app}\puff.ico
OutputDir={#OutDir}
OutputBaseFilename=PuffEditor-Setup-{#AppVersion}
Compression=lzma2/max
SolidCompression=yes
LZMAUseSeparateProcess=yes
CloseApplications=no

[Tasks]
Name: desktopicon; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"

[InstallDelete]
; an update must not leave files of the old version behind; the user's files are never in these
Type: filesandordirs; Name: "{app}\node_modules"
Type: filesandordirs; Name: "{app}\src"
Type: filesandordirs; Name: "{app}\tools"
Type: filesandordirs; Name: "{app}\vendor"
Type: filesandordirs; Name: "{app}\samples"

[Files]
Source: "{#StageDir}\*"; DestDir: "{app}"; Flags: recursesubdirs createallsubdirs ignoreversion

[Icons]
Name: "{autoprograms}\{#AppName}"; Filename: "{app}\vendor\node\node.exe"; Parameters: "tools\launch.mjs"; WorkingDir: "{app}"; IconFilename: "{app}\puff.ico"; Comment: "Start Puff Editor in your browser"
Name: "{autodesktop}\{#AppName}"; Filename: "{app}\vendor\node\node.exe"; Parameters: "tools\launch.mjs"; WorkingDir: "{app}"; IconFilename: "{app}\puff.ico"; Comment: "Start Puff Editor in your browser"; Tasks: desktopicon

[Run]
Filename: "{app}\vendor\node\node.exe"; Parameters: "tools\launch.mjs"; WorkingDir: "{app}"; Description: "{cm:LaunchProgram,{#AppName}}"; Flags: nowait postinstall skipifsilent

[UninstallDelete]
; caches made while running. The Workspace, and rig projects in {app}\projects, stay.
Type: filesandordirs; Name: "{app}\node_modules"
Type: filesandordirs; Name: "{app}\vendor"
Type: files; Name: "{app}\workspace.txt"

[Code]
var
  WorkspacePage: TInputDirWizardPage;

{ The version already on this PC, or '' }
function InstalledVersion: String;
begin
  if not RegQueryStringValue(HKCU, 'Software\Microsoft\Windows\CurrentVersion\Uninstall\{6E0B5B0E-3C0B-4B7D-9C55-9B1B6A1E7F42}_is1', 'DisplayVersion', Result) then
    Result := '';
end;

function InitializeSetup: Boolean;
var
  Old, New: Int64;
begin
  Result := True;
  if StrToVersion(InstalledVersion, Old) and StrToVersion('{#AppVersion}', New) and (ComparePackedVersion(Old, New) > 0) then
    Result := SuppressibleMsgBox('Puff Editor ' + InstalledVersion + ' is installed, which is newer than this {#AppVersion}. ' +
      'Go back to the older version?', mbConfirmation, MB_YESNO or MB_DEFBUTTON2, IDNO) = IDYES;
end;

{ An update keeps its Workspace; /WORKSPACE=<folder> still changes it }
function ShouldSkipPage(PageID: Integer): Boolean;
begin
  Result := (PageID = WorkspacePage.ID) and (InstalledVersion <> '');
end;

function UpdateReadyMemo(Space, NewLine, MemoUserInfoInfo, MemoDirInfo, MemoTypeInfo, MemoComponentsInfo, MemoGroupInfo, MemoTasksInfo: String): String;
begin
  Result := '';
  if InstalledVersion <> '' then
    Result := 'Updating Puff Editor ' + InstalledVersion + ' to {#AppVersion}.' + NewLine + NewLine;
  Result := Result + MemoDirInfo;
  if Result <> '' then Result := Result + NewLine + NewLine;
  Result := Result + 'Workspace folder:' + NewLine + Space + WorkspacePage.Values[0];
  if MemoTasksInfo <> '' then Result := Result + NewLine + NewLine + MemoTasksInfo;
end;

procedure InitializeWizard;
begin
  WorkspacePage := CreateInputDirPage(wpSelectDir, 'Workspace folder',
    'Where should Puff Editor keep your Characters and Episodes?',
    'Recordings and rendered videos are stored here too, so pick a drive with room. ' +
    'Updating or uninstalling Puff Editor never deletes this folder.', False, 'Puff Editor');
  WorkspacePage.Add('');
  { /WORKSPACE=<folder> sets it for a silent install }
  WorkspacePage.Values[0] := ExpandConstant('{param:WORKSPACE|}');
  if WorkspacePage.Values[0] = '' then
    WorkspacePage.Values[0] := GetPreviousData('Workspace', ExpandConstant('{%USERPROFILE}\Puff Editor'));
end;

procedure RegisterPreviousData(PreviousDataKey: Integer);
begin
  SetPreviousData(PreviousDataKey, 'Workspace', WorkspacePage.Values[0]);
end;

{ An update replaces the app folder's contents, so the Workspace can't be in it }
function InsideApp(Dir: String): Boolean;
begin
  Result := Pos(Lowercase(AddBackslash(WizardDirValue)), Lowercase(AddBackslash(Dir))) = 1;
end;

{ [InstallDelete] clears src, tools and so on: refuse a folder that has them but isn't an install, such as a source checkout }
function IsSomeoneElses(Dir: String): Boolean;
begin
  Dir := AddBackslash(Dir);
  Result := not FileExists(Dir + 'unins000.exe') and
    (DirExists(Dir + '.git') or DirExists(Dir + 'src') or DirExists(Dir + 'tools') or DirExists(Dir + 'samples') or
     DirExists(Dir + 'vendor') or DirExists(Dir + 'node_modules'));
end;

{ Windows refuses write access to the .exe of a running program }
function IsRunning(Dir: String): Boolean;
var
  Stream: TFileStream;
begin
  Result := False;
  Dir := AddBackslash(Dir) + 'vendor\node\node.exe';
  if not FileExists(Dir) then Exit;
  try
    Stream := TFileStream.Create(Dir, fmOpenReadWrite);
    Stream.Free;
  except
    Result := True;
  end;
end;

{ Why setup can't go on with the chosen folders, or '' }
function FolderProblem: String;
begin
  Result := '';
  if IsSomeoneElses(WizardDirValue) then
    Result := WizardDirValue + ' already holds other files. Choose another folder for Puff Editor.'
  else if InsideApp(WorkspacePage.Values[0]) then
    Result := 'Choose a Workspace folder outside the folder Puff Editor is installed in.';
end;

function NextButtonClick(CurPageID: Integer): Boolean;
var
  Problem: String;
begin
  Problem := '';
  if (CurPageID = wpSelectDir) and IsSomeoneElses(WizardDirValue) or (CurPageID = WorkspacePage.ID) then
    Problem := FolderProblem;
  Result := Problem = '';
  if not Result then SuppressibleMsgBox(Problem, mbError, MB_OK, IDOK);
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  Result := FolderProblem;
  if (Result = '') and IsRunning(WizardDirValue) then
    Result := 'Puff Editor is running. Close its window, then try again.';
end;

procedure CurStepChanged(CurStep: TSetupStep);
var
  Lines: TArrayOfString;
begin
  if CurStep <> ssPostInstall then Exit;
  SetArrayLength(Lines, 1);
  Lines[0] := WorkspacePage.Values[0];
  if not SaveStringsToUTF8File(ExpandConstant('{app}\workspace.txt'), Lines, False) then
    RaiseException('The Workspace folder could not be saved in workspace.txt.');
end;

function InitializeUninstall: Boolean;
begin
  Result := not IsRunning(ExpandConstant('{app}'));
  if not Result then
    SuppressibleMsgBox('Puff Editor is running. Close its window, then uninstall again.', mbError, MB_OK, IDOK);
end;
