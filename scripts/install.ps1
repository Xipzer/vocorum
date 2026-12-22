# Installs Vocorum on Windows and opens it in the browser. In PowerShell:
#
#   irm https://raw.githubusercontent.com/Xipzer/vocorum/main/scripts/install.ps1 -OutFile install.ps1; powershell -ExecutionPolicy Bypass -File install.ps1
#
# It gets Node.js into %LOCALAPPDATA%\vocorum-node if this computer has no recent one (the
# official build, checked against nodejs.org's checksums), installs git with winget if it is
# missing, clones Vocorum into %USERPROFILE%\vocorum (or updates a clone already there) and
# runs `vocorum setup --open`: the app opens on this computer with no certificate, code or
# passkey, and no other device can connect yet. Run it again any time.
#
#   $env:VOCORUM_HOME   clone somewhere else      $env:VOCORUM_REPO   clone from a fork or mirror
#   -NoBrowser          do not open the browser at the end
param([switch]$NoBrowser)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$HomeDir = if ($env:VOCORUM_HOME) { $env:VOCORUM_HOME } else { Join-Path $env:USERPROFILE 'vocorum' }
# A slash at the end would put what goes beside the folder inside it.
$HomeDir = $HomeDir.TrimEnd('\', '/')
$Repo = if ($env:VOCORUM_REPO) { $env:VOCORUM_REPO } else { 'https://github.com/Xipzer/vocorum' }
$NodeDir = Join-Path $env:LOCALAPPDATA 'vocorum-node'

# Every failure says why and its one fix; every step by hand is in Advanced setup (docs/install.md).
function Fail($text) { Write-Host "`n$text`nEvery step by hand: https://github.com/Xipzer/vocorum/blob/main/docs/install.md" -ForegroundColor Red; exit 1 }

# Node 22.16 or newer, from the PATH or from an earlier run of this script.
function NodeOk($exe) {
  try { return [version](& $exe -p 'process.versions.node' 2>$null) -ge [version]'22.16.0' } catch { return $false }
}
$Node = $null
$found = Get-Command node -ErrorAction SilentlyContinue
if ($found -and (NodeOk $found.Source)) { $Node = $found.Source }
elseif ((Test-Path "$NodeDir\node.exe") -and (NodeOk "$NodeDir\node.exe")) { $Node = "$NodeDir\node.exe" }

if (-not $Node) {
  $arch = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { 'arm64' } else { 'x64' }
  Write-Host "`nGetting Node.js (no Node.js 22.16 or newer on this computer). It goes in $NodeDir and changes nothing else."
  # Kept in a variable first: Windows PowerShell 5 passes a JSON list down a pipe as one item.
  $index = Invoke-RestMethod https://nodejs.org/dist/index.json
  $version = ($index | Where-Object { $_.lts } | Select-Object -First 1).version
  if (-not $version) { Fail 'Could not read the Node.js versions from nodejs.org.' }
  $file = "node-$version-win-$arch.zip"
  $tmp = Join-Path ([IO.Path]::GetTempPath()) ("vocorum-" + [guid]::NewGuid())
  New-Item -ItemType Directory $tmp | Out-Null
  Invoke-WebRequest "https://nodejs.org/dist/$version/$file" -OutFile "$tmp\$file"
  $want = ((Invoke-RestMethod "https://nodejs.org/dist/$version/SHASUMS256.txt") -split "`n" | Where-Object { $_ -match " $([regex]::Escape($file))$" }) -replace ' .*', ''
  $got = (Get-FileHash "$tmp\$file" -Algorithm SHA256).Hash.ToLower()
  if (-not $want -or $want.Trim() -ne $got) { Remove-Item -Recurse -Force $tmp; Fail 'The Node.js download did not match its checksum. Nothing was installed.' }
  Expand-Archive "$tmp\$file" $tmp
  if (Test-Path $NodeDir) { Remove-Item -Recurse -Force $NodeDir }
  Move-Item "$tmp\node-$version-win-$arch" $NodeDir
  Remove-Item -Recurse -Force $tmp
  $Node = "$NodeDir\node.exe"
  Write-Host "Node.js $version is in $NodeDir."
}
# Package scripts start npx and node by name: this Node goes first on the PATH for them.
$env:PATH = "$(Split-Path $Node);$env:PATH"

if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
  if (-not (Get-Command winget -ErrorAction SilentlyContinue)) { Fail 'git is needed. Install Git for Windows from https://git-scm.com/download/win, then run this again.' }
  Write-Host "`nInstalling git (Git for Windows) with winget."
  winget install --id Git.Git -e --source winget --accept-package-agreements --accept-source-agreements --silent
  $env:PATH = "$env:ProgramFiles\Git\cmd;$env:PATH"
  if (-not (Get-Command git -ErrorAction SilentlyContinue)) { Fail 'git did not install. Install Git for Windows from https://git-scm.com/download/win, then run this again.' }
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
  if ($LASTEXITCODE -ne 0) { Fail "Could not download Vocorum from $Repo. Check the internet connection, then run this again." }
  Move-Item "$HomeDir.part" $HomeDir
}

Set-Location $HomeDir
# The first run installs the packages (about 290 MB) and builds the app: a minute or two.
# Windows PowerShell 5 turns any line a program writes to stderr into an error: not here.
$ErrorActionPreference = 'Continue'
if ($again) {
  Write-Host "`nVocorum is already in ${HomeDir}: getting the newest version and setting it up again (your messages stay)."
  # A hub that is set up updates as its own Update button does: a backup first, and back if it fails.
  $data = if ($env:VOCORUM_DIR) { $env:VOCORUM_DIR } else { Join-Path $env:USERPROFILE '.vocorum' }
  if (Test-Path "$data\config.json") {
    & $Node bin\vocorum.js update --yes 2>&1 | ForEach-Object { "$_" } | Out-Host
    if ($LASTEXITCODE -ne 0) { Write-Host 'The new version did not go in. Going on with the one you have.' }
  } else {
    git pull --quiet --ff-only
    if ($LASTEXITCODE -ne 0) { Write-Host "Could not get the newest version. Going on with the one in $HomeDir." }
  }
}
& $Node bin\vocorum.js setup --open --again 2>&1 | ForEach-Object { "$_" } | Tee-Object -Variable out | Out-Host
$ErrorActionPreference = 'Stop'
$url = ($out | Select-String '^Open (http\S+) in a browser' | Select-Object -Last 1).Matches.Groups[1].Value
# Or it is reached by its app alone, and no browser has an address to open.
$app = $out | Select-String '^Open the Vocorum app on this computer\.' | Select-Object -Last 1
if (-not $url -and $app) {
  Write-Host "`nVocorum is running. $app"
  return
}
if (-not $url) { Fail "Setup did not finish. What it said is above; run it again with: cd $HomeDir; & '$Node' bin\vocorum.js setup --open --again" }

if (-not $NoBrowser) { Start-Process $url }
Write-Host "`nVocorum is running at $url`nIts welcome page has the next steps. To add your phone or another computer: vocorum setup"
