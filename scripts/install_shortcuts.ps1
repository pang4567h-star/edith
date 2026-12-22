# install_shortcuts.ps1 -- make JARVIS launchable like a program.
# Creates "JARVIS" on the Desktop and in the Start menu, plus "JARVIS Stop" in
# the Start menu, all with the JARVIS icon. Re-run any time; it overwrites.
# The autostart shortcut, if installed, gets the icon too.

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$icon = Join-Path $root 'assets\jarvis.ico'
$ps = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$shell = New-Object -ComObject WScript.Shell

function New-JarvisShortcut([string]$path, [string]$script, [string]$desc) {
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

New-JarvisShortcut (Join-Path $desktop 'JARVIS.lnk') 'start_jarvis.ps1' 'Start JARVIS'
New-JarvisShortcut (Join-Path $desktop 'JARVIS Stop.lnk') 'stop_jarvis.ps1' 'Stop JARVIS completely (game mode)'
New-JarvisShortcut (Join-Path $programs 'JARVIS.lnk') 'start_jarvis.ps1' 'Start JARVIS'
New-JarvisShortcut (Join-Path $programs 'JARVIS Stop.lnk') 'stop_jarvis.ps1' 'Stop JARVIS'

$auto = Join-Path ([Environment]::GetFolderPath('Startup')) 'JARVIS.lnk'
if (Test-Path $auto) { New-JarvisShortcut $auto 'start_jarvis.ps1' 'Start JARVIS' }
