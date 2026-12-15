# Laedt Drops in ein bestehendes, leeres GitHub-Repository hoch.
# Aufruf: .\veroeffentlichen.ps1 -RepoUrl https://github.com/DEIN-NAME/drops.git
# Beim ersten Push oeffnet Git ein Browserfenster zur GitHub-Anmeldung.
param([Parameter(Mandatory = $true)][string]$RepoUrl)

$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot

if (-not (Test-Path .git)) { git init -b main | Out-Null }
git add -A
git commit -m "Drops veroeffentlichen" | Out-Null
$remotes = git remote
if ($remotes -contains 'origin') { git remote set-url origin $RepoUrl } else { git remote add origin $RepoUrl }
git push -u origin main

Write-Host ""
Write-Host "Fertig. Jetzt auf GitHub unter Settings > Pages die Quelle 'main' und '/ (root)' waehlen."
