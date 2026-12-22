# install_autostart.ps1 -- start EDITH when you sign in to Windows.
# Puts a shortcut to start_edith.ps1 in your Startup folder.
# To undo: run uninstall_autostart.ps1, or delete "EDITH.lnk" from shell:startup.

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$startup = [Environment]::GetFolderPath('Startup')
$lnk = Join-Path $startup 'EDITH.lnk'

$shell = New-Object -ComObject WScript.Shell
$s = $shell.CreateShortcut($lnk)
$s.TargetPath = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$s.Arguments = '-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + (Join-Path $root 'scripts\start_edith.ps1') + '"'
$s.WorkingDirectory = $root
$s.WindowStyle = 7
$s.Description = 'Start EDITH'
$s.Save()

Write-Output "Installed: $lnk"
