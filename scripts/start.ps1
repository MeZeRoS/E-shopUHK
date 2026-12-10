# Starts the database, then the API, worker and web app, each in its own window.
$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot
if (-not (Test-Path (Join-Path $Root 'backend\.env'))) { throw 'Run .\scripts\setup.ps1 first.' }

& "$PSScriptRoot\db.ps1" start

function Start-Window([string]$Title, [string]$Folder, [string]$Command) {
    $script = "`$Host.UI.RawUI.WindowTitle = '$Title'; $Command"
    Start-Process powershell.exe -WorkingDirectory (Join-Path $Root $Folder) `
        -ArgumentList '-NoExit', '-ExecutionPolicy', 'Bypass', '-Command', $script
}

Start-Window 'OrderHub API' 'backend' 'uv run uvicorn app.main:app --reload --reload-dir app --port 8000'
Start-Window 'OrderHub worker' 'backend' 'uv run python -m app.worker'
Start-Window 'OrderHub web' 'frontend' 'npm.cmd run dev'

Write-Host 'OrderHub is starting at http://localhost:5173'
Write-Host 'To stop: press Ctrl+C in the three windows, then run .\scripts\db.ps1 stop'
