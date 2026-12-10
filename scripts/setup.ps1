# First-time setup. Safe to run again.
$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot

function Invoke-Step([string]$Title, [scriptblock]$Action) {
    Write-Host "`n== $Title" -ForegroundColor Cyan
    $global:LASTEXITCODE = 0
    & $Action
    if ($LASTEXITCODE -ne 0) { throw "$Title failed." }
}

foreach ($tool in 'uv', 'node', 'npm') {
    if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) { throw "$tool is not installed. See README.md." }
}

Push-Location (Join-Path $Root 'backend')
try {
    Invoke-Step 'Installing backend packages' { uv sync }
    Invoke-Step 'Creating local secrets' { uv run python -m scripts.init_env }
    Invoke-Step 'Preparing the database' { & "$PSScriptRoot\db.ps1" init }
    Invoke-Step 'Creating tables' { uv run alembic upgrade head }
    Invoke-Step 'Loading demo data' { uv run python -m scripts.seed_dev_data }
} finally { Pop-Location }

Push-Location (Join-Path $Root 'frontend')
try { Invoke-Step 'Installing frontend packages' { npm.cmd ci } } finally { Pop-Location }

Write-Host "`nSetup finished. Start the app with .\scripts\start.ps1" -ForegroundColor Green
