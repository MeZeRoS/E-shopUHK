# Starts the database, then the API, worker and web app, each in its own window.
$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot
if (-not (Test-Path (Join-Path $Root 'backend\.env'))) { throw 'Run .\scripts\setup.ps1 first.' }

function Test-PortFree([int]$Port) {
    $listener = New-Object Net.Sockets.TcpListener ([Net.IPAddress]::Loopback, $Port)
    $listener.ExclusiveAddressUse = $true
    try { $listener.Start(); return $true } catch { return $false } finally { $listener.Stop() }
}

if (Get-NetTCPConnection -State Listen -LocalPort 5173 -ErrorAction SilentlyContinue) {
    throw 'Port 5173 is in use. OrderHub may already be running at http://localhost:5173'
}
# Other programs often use 8000. The browser tests use 8001.
$ApiPort = @(8000) + (8010..8030) | Where-Object { Test-PortFree $_ } | Select-Object -First 1
if (-not $ApiPort) { throw 'No free port for the API: 8000 and 8010 to 8030 are all in use.' }

& "$PSScriptRoot\db.ps1" start

# scripts.demo reads the port from this file.
$VarFolder = Join-Path $Root 'backend\var'
New-Item -ItemType Directory -Force $VarFolder | Out-Null
[IO.File]::WriteAllText((Join-Path $VarFolder 'api-port.txt'), "$ApiPort")

function Start-Window([string]$Title, [string]$Folder, [string]$Command) {
    $script = "`$Host.UI.RawUI.WindowTitle = '$Title'; $Command"
    Start-Process powershell.exe -WorkingDirectory (Join-Path $Root $Folder) `
        -ArgumentList '-NoExit', '-ExecutionPolicy', 'Bypass', '-Command', $script
}

Start-Window 'OrderHub API' 'backend' "uv run uvicorn app.main:app --reload --reload-dir app --port $ApiPort"
Start-Window 'OrderHub worker' 'backend' 'uv run python -m app.worker'
Start-Window 'OrderHub web' 'frontend' "`$env:API_PROXY_TARGET = 'http://127.0.0.1:$ApiPort'; npm.cmd run dev"

Write-Host "OrderHub is starting at http://localhost:5173 (API on port $ApiPort)"
Write-Host 'To stop: press Ctrl+C in the three windows, then run .\scripts\db.ps1 stop'
