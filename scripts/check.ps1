# Runs every verification gate. Stops at the first failure.
param([switch]$SkipE2E)
$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot

function Invoke-Gate([string]$Folder, [string]$Title, [scriptblock]$Action) {
    Write-Host "`n== $Title" -ForegroundColor Cyan
    Push-Location (Join-Path $Root $Folder)
    try {
        $global:LASTEXITCODE = 0
        & $Action
        if ($LASTEXITCODE -ne 0) { throw "$Title failed." }
    } finally { Pop-Location }
}

& "$PSScriptRoot\db.ps1" start
Invoke-Gate 'backend' 'ruff' { uv run ruff check . }
Invoke-Gate 'backend' 'mypy' { uv run mypy app }
Invoke-Gate 'backend' 'pytest' { uv run pytest -q }
Invoke-Gate 'frontend' 'typecheck' { npm.cmd run typecheck }
Invoke-Gate 'frontend' 'lint' { npm.cmd run lint }
Invoke-Gate 'frontend' 'vitest' { npm.cmd run test -- --run }
if (-not $SkipE2E) {
    # Downloads the test browser the first time only.
    Invoke-Gate 'frontend' 'playwright browser' { npx.cmd playwright install chromium }
    Invoke-Gate 'frontend' 'playwright' { npm.cmd run test:e2e }
}
Write-Host "`nAll checks passed." -ForegroundColor Green
