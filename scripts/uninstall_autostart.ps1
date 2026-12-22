# uninstall_autostart.ps1 -- stop JARVIS from starting when you sign in.
$lnk = Join-Path ([Environment]::GetFolderPath('Startup')) 'JARVIS.lnk'
if (Test-Path $lnk) { Remove-Item $lnk; Write-Output "Removed: $lnk" } else { Write-Output "Not installed." }
