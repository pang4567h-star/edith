# install_autostart.ps1 -- start JARVIS when you sign in to Windows.
# Puts a shortcut to start_jarvis.ps1 in your Startup folder.
# To undo: run uninstall_autostart.ps1, or delete "JARVIS.lnk" from shell:startup.

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$startup = [Environment]::GetFolderPath('Startup')
$lnk = Join-Path $startup 'JARVIS.lnk'

$shell = New-Object -ComObject WScript.Shell
$s = $shell.CreateShortcut($lnk)
$s.TargetPath = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$s.Arguments = '-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + (Join-Path $root 'scripts\start_jarvis.ps1') + '"'
$s.WorkingDirectory = $root
$s.WindowStyle = 7
$s.Description = 'Start JARVIS'
$s.Save()

Write-Output "Installed: $lnk"
