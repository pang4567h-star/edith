# install_shortcuts.ps1 -- make EDITH launchable like a program.
# Creates "EDITH" on the Desktop and in the Start menu, plus "EDITH Stop" in
# the Start menu, all with the EDITH icon. Re-run any time; it overwrites.
# The autostart shortcut, if installed, gets the icon too.

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$icon = Join-Path $root 'assets\edith.ico'
$ps = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$shell = New-Object -ComObject WScript.Shell

function New-EdithShortcut([string]$path, [string]$script, [string]$desc) {
    $s = $shell.CreateShortcut($path)
    $s.TargetPath = $ps
    $s.Arguments = '-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + (Join-Path $root "scripts\$script") + '"'
    $s.WorkingDirectory = $root
    $s.WindowStyle = 7
    $s.Description = $desc
    if (Test-Path $icon) { $s.IconLocation = "$icon,0" }
    $s.Save()
    Write-Output "Created: $path"
}

$desktop = [Environment]::GetFolderPath('Desktop')
$programs = [Environment]::GetFolderPath('Programs')

New-EdithShortcut (Join-Path $desktop 'EDITH.lnk') 'start_edith.ps1' 'Start EDITH'
New-EdithShortcut (Join-Path $desktop 'EDITH Stop.lnk') 'stop_edith.ps1' 'Stop EDITH completely (game mode)'
New-EdithShortcut (Join-Path $programs 'EDITH.lnk') 'start_edith.ps1' 'Start EDITH'
New-EdithShortcut (Join-Path $programs 'EDITH Stop.lnk') 'stop_edith.ps1' 'Stop EDITH'

$auto = Join-Path ([Environment]::GetFolderPath('Startup')) 'EDITH.lnk'
if (Test-Path $auto) { New-EdithShortcut $auto 'start_edith.ps1' 'Start EDITH' }
