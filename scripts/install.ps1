# Installs Vocorum on Windows and opens it in the browser. In PowerShell:
#
#   irm https://raw.githubusercontent.com/Xipzer/vocorum/main/scripts/install.ps1 -OutFile install.ps1; powershell -ExecutionPolicy Bypass -File install.ps1
#
# It asks for no administrator. Where this computer has no Node.js or no git that Vocorum can use, it gets one
# into a folder of its own (%LOCALAPPDATA%\vocorum-node, %LOCALAPPDATA%\vocorum-git),
# checked against the checksum below. It clones Vocorum into %USERPROFILE%\vocorum (or updates a clone already
# there) and runs `vocorum setup --open`: the app opens on this computer with no certificate, code or passkey, and
# no other device can connect yet. A hub without an agent then gets one, in the hub's folder (Kimaki and OpenCode).
# Run it again any time.
#
#   $env:VOCORUM_HOME   clone somewhere else      $env:VOCORUM_REPO   clone from a fork or mirror
#   -NoBrowser          do not open the browser at the end
#   -NoAgent            do not set up an agent on this computer
#   -Join <hub>         add this computer to a hub you have (its page Machines, Add a computer, gives the line):
#                       an agent that answers there, and no hub here
param([switch]$NoBrowser, [switch]$NoAgent, [string]$Join)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$HomeDir = if ($env:VOCORUM_HOME) { $env:VOCORUM_HOME } else { Join-Path $env:USERPROFILE 'vocorum' }
# A slash at the end would put what goes beside the folder inside it.
$HomeDir = $HomeDir.TrimEnd('\', '/')
$Repo = if ($env:VOCORUM_REPO) { $env:VOCORUM_REPO } else { 'https://github.com/Xipzer/vocorum' }
$NodeDir = Join-Path $env:LOCALAPPDATA 'vocorum-node'
$GitDir = Join-Path $env:LOCALAPPDATA 'vocorum-git'

# Every failure says why and its one fix; every step by hand is in Advanced setup (docs/install.md).
function Fail($text) { if ($lock) { $lock.Dispose() }; Write-Host "`n$text`nEvery step by hand: https://github.com/Xipzer/vocorum/blob/main/docs/install.md" -ForegroundColor Red; exit 1 }

# The megabytes that are free where all of it goes.
function Room { try { [math]::Floor(([IO.DriveInfo]([IO.Path]::GetPathRoot($env:USERPROFILE))).AvailableFreeSpace / 1MB) } catch { 9999999 } }
$Data = if ($env:VOCORUM_DIR) { $env:VOCORUM_DIR } else { Join-Path $env:USERPROFILE '.vocorum' }
# One that was added before gets its newest agent, also by the line of the README.
$adds = $Join -or (Test-Path "$Data\joined.json")
if ($adds -and (Test-Path "$Data\config.json")) { Fail 'This computer has a Vocorum of its own. It can be a hub or an added computer, not both. To add it, first take its own away: vocorum uninstall' }
$need = if ($adds) { 1500 } elseif ($NoAgent) { 1100 } else { 1900 }
# These folders are half done, and go. On a full disk that is the cause, whatever failed.
function Broke($text, $folders = @()) {
  if ((Room) -lt 100) { $text = "There is no space left on this disk. Vocorum needs $need MB there. Free some, then run this again." }
  foreach ($old in $folders) { Remove-Item -Recurse -Force $old -ErrorAction SilentlyContinue }
  Fail $text
}

# One install at a time: two would delete each other's download and start the hub twice. Windows gives
# the lock back by itself when the process that has it is gone.
$lock = New-Object Threading.Mutex($false, ('Local\vocorum-install-' + ($HomeDir.ToLower() -replace '[\\/:]', '_')))
try { $mine = $lock.WaitOne(0) } catch [Threading.AbandonedMutexException] { $mine = $true }
if (-not $mine) { Fail 'Vocorum is already being installed there, in another window. Wait until it is done, then open the address it names.' }
trap { $lock.Dispose(); break }

if (-not (Test-Path $HomeDir)) {
  if ((Room) -lt $need) { Fail "There is not enough space for this: Vocorum needs $need MB, and $(Room) MB are free." }
  $brings = if ($NoAgent) { '' } else { "`n  - An AI agent (Kimaki and OpenCode). It can use this computer as you do: your files and programs." }
  if ($adds) { Write-Host "`nThis adds this computer to your Vocorum, for you alone, without an administrator:`n  - An AI agent (Kimaki and OpenCode). It can use this computer as you do: your files and programs.`n  - Vocorum's own code in $HomeDir, and Node.js and git, if this computer has none`nYour messages stay on the hub. In a moment it asks for the code the hub shows." }
  else { Write-Host "`nThis installs Vocorum for you alone, without an administrator:`n  - Vocorum in $HomeDir, with your messages in $Data`n  - Node.js and git, if this computer has none, in folders of their own$brings`nIt starts when you sign in to this computer, and only this computer can reach it." }
}

# A Node.js that Vocorum was tried with, from 22.16 on: from the PATH or from an earlier run of this script.
function NodeOk($exe) {
  try { $v = [version](& $exe -p 'process.versions.node' 2>$null); return $v -ge [version]'22.16.0' -and $v.Major -le 26 } catch { return $false }
}
$Node = $null
$found = Get-Command node -ErrorAction SilentlyContinue
if ($found -and (NodeOk $found.Source)) { $Node = $found.Source }
elseif ((Test-Path "$NodeDir\node.exe") -and (NodeOk "$NodeDir\node.exe")) { $Node = "$NodeDir\node.exe" }

if (-not $Node) {
  $arch = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { 'arm64' } else { 'x64' }
  Write-Host "`nGetting Node.js into $NodeDir."
  # This one and no other, as in install.sh: a new version goes in with its checksums, after an install with it.
  $version = 'v24.24.0'
  $want = if ($arch -eq 'arm64') { 'e182bd1026a6811c5ef22d8380dcc0bbb78006f752ee911f830f9b418e0da22f' } else { '97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc' }
  $file = "node-$version-win-$arch.zip"
  $tmp = Join-Path ([IO.Path]::GetTempPath()) ("vocorum-" + [guid]::NewGuid())
  New-Item -ItemType Directory $tmp | Out-Null
  try { Invoke-WebRequest "https://nodejs.org/dist/$version/$file" -OutFile "$tmp\$file" } catch { Broke 'Could not download Node.js. Check the internet connection, then run this again.' $tmp }
  $got = (Get-FileHash "$tmp\$file" -Algorithm SHA256).Hash.ToLower()
  if ($want -ne $got) { Remove-Item -Recurse -Force $tmp; Fail 'The download of Node.js did not match its checksum. It was not installed.' }
  try { Expand-Archive "$tmp\$file" $tmp } catch { Broke 'Node.js could not be unpacked. Run this again.' $tmp }
  if (Test-Path $NodeDir) { Remove-Item -Recurse -Force $NodeDir }
  Move-Item "$tmp\node-$version-win-$arch" $NodeDir
  Remove-Item -Recurse -Force $tmp
  $Node = "$NodeDir\node.exe"
}
# Package scripts start npx and node by name: this Node goes first on the PATH for them.
$env:PATH = "$(Split-Path $Node);$env:PATH"

function GitHere { [bool](Get-Command git -ErrorAction SilentlyContinue) }
# The hub and its agent find this one by themselves (src/git.ts): your own PATH stays as it is.
if (-not (GitHere) -and (Test-Path "$GitDir\cmd\git.exe")) { $env:PATH = "$GitDir\cmd;$env:PATH" }
if (-not (GitHere)) {
  # Git's own portable build and not winget, whose Git for Windows asks for an administrator. As with Node.js: this one, tried.
  Write-Host "Getting git into $GitDir."
  $byHand = 'Install Git for Windows from https://git-scm.com/download/win, then run this again.'
  $kind, $want = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { 'arm64', '6f417e0941afd7fb2db81ffea2984bb77b8df23e595cb183bc38fb3b6d43e30e' } else { '64-bit', '61c3b2828a05e801c8b0f70abfd6df3d8af8c25dfd117d96aadb28f6f326f391' }
  $file = Join-Path ([IO.Path]::GetTempPath()) ("vocorum-" + [guid]::NewGuid() + '.exe')
  try { Invoke-WebRequest "https://github.com/git-for-windows/git/releases/download/v2.56.1.windows.2/PortableGit-2.56.1.2-$kind.7z.exe" -OutFile $file } catch { Broke 'Could not download git. Check the internet connection, then run this again.' $file }
  if ((Get-FileHash $file -Algorithm SHA256).Hash.ToLower() -ne $want) { Remove-Item -Force $file; Fail 'The download of git did not match its checksum. It was not installed.' }
  # Beside it first, as the clone below: one that was cut off never looks like a finished one.
  foreach ($old in "$GitDir.part", $GitDir) { if (Test-Path $old) { Remove-Item -Recurse -Force $old } }
  Start-Process $file "-y -o`"$GitDir.part`"" -Wait
  Remove-Item -Force $file
  if (-not (Test-Path "$GitDir.part\cmd\git.exe")) { Broke "git could not be unpacked. $byHand" "$GitDir.part" }
  Move-Item "$GitDir.part" $GitDir
  $env:PATH = "$GitDir\cmd;$env:PATH"
  if (-not (GitHere)) { Fail "git did not install. $byHand" }
}
$again = $false
if (Test-Path "$HomeDir\.git") {
  if (-not (Test-Path "$HomeDir\bin\vocorum.js")) { Fail "$HomeDir holds only part of Vocorum (a download that was cut off). Move that folder away, then run this again. Your messages are not in it." }
  $again = $true
}
elseif (Test-Path $HomeDir) { Fail "$HomeDir exists and is not a Vocorum clone. Move it, or set `$env:VOCORUM_HOME to another folder." }
else {
  Write-Host "`nGetting Vocorum into $HomeDir."
  # Beside it first: a download that is cut off never looks like a finished one.
  if (Test-Path "$HomeDir.part") { Remove-Item -Recurse -Force "$HomeDir.part" }
  git clone --quiet $Repo "$HomeDir.part"
  if ($LASTEXITCODE -ne 0) { Broke "Could not download Vocorum from $Repo. Check the internet connection, then run this again." "$HomeDir.part" }
  Move-Item "$HomeDir.part" $HomeDir
}

Set-Location $HomeDir
# The first run installs the packages (about 290 MB) and builds the app: a minute or two.
# Windows PowerShell 5 turns any line a program writes to stderr into an error: not here.
$ErrorActionPreference = 'Continue'
if ($again) {
  if (-not $adds) { Write-Host "`nVocorum is already in ${HomeDir}: getting the newest version and setting it up again (your messages stay)." }
  # A history begun anew has nothing to go forward from: followed where this clone has no work of its own.
  function Test-Anew {
    if ("$(git merge-base --fork-point '@{u}' HEAD)" -ne "$(git rev-parse HEAD)") { return $false }
    git merge-base --is-ancestor HEAD '@{u}'
    return $LASTEXITCODE -eq 1
  }
  # A hub that is set up updates as its own Update button does: a backup first, and back if it fails.
  if (Test-Path "$Data\config.json") {
    & $Node bin\vocorum.js update --yes 2>&1 | ForEach-Object { "$_" } | Out-Host
    $got = $LASTEXITCODE -eq 0
    # An updater from before moveTo refuses such a history for good, and most of them end without a failure then.
    # What a newer one refuses stays refused.
    if (-not (Select-String -Quiet -SimpleMatch 'function moveTo' src\updates.ts)) {
      git fetch --quiet
      if ($LASTEXITCODE -eq 0 -and (Test-Anew)) {
        $got = $false
        & $Node bin\vocorum.js backup 2>&1 | ForEach-Object { "$_" } | Out-Host
        if ($LASTEXITCODE -eq 0) { git reset --quiet --keep '@{u}'; $got = $LASTEXITCODE -eq 0 }
      }
    }
    if (-not $got) { Write-Host 'The new version did not go in. Going on with the one you have.' }
  } else {
    git pull --quiet --ff-only
    $got = $LASTEXITCODE -eq 0
    if (-not $got -and (Test-Anew)) { git reset --quiet --keep '@{u}'; $got = $LASTEXITCODE -eq 0 }
    if (-not $got) { Write-Host "Could not get the newest version. Going on with the one in $HomeDir." }
  }
}
if ($adds) {
  # Not through a pipe: it asks for the code here.
  if ($Join) { & $Node bin\vocorum.js join $Join } else { & $Node bin\vocorum.js join }
  $done = $LASTEXITCODE -eq 0
  $lock.Dispose()
  if (-not $done) { exit 1 }
  Write-Host 'To take it away again: vocorum uninstall'
  return
}
$agent = if ($NoAgent) { '--no-agent' } else { @() }
& $Node bin\vocorum.js setup --open --again $agent 2>&1 | ForEach-Object { "$_" } | Tee-Object -Variable out | Out-Host
$ErrorActionPreference = 'Stop'
$url = $out | Select-String '^Open (http\S+) in a browser' | ForEach-Object { $_.Matches[0].Groups[1].Value } | Select-Object -Last 1
# Or it is reached by its app alone, and no browser has an address to open.
$app = $out | Select-String '^Open the Vocorum app on this computer\.' | Select-Object -Last 1
if (-not $url -and $app) {
  Write-Host "`nVocorum is running. $app"
  $lock.Dispose()
  return
}
if (-not $url) { Broke "Setup did not finish. What it said is above; run it again with: cd $HomeDir; & '$Node' bin\vocorum.js setup --open --again" }

if (-not $NoBrowser) { Write-Host 'Opening it now.'; Start-Process $url }
Write-Host "To remove Vocorum: vocorum uninstall"
$lock.Dispose()
