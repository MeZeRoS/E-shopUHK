# Manages OrderHub's own PostgreSQL server (data in .pgdata, port 5433).
# Any other PostgreSQL server on this computer is left alone.
param([ValidateSet('init', 'start', 'stop', 'status')][string]$Action = 'start')
$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot
$Data = Join-Path $Root '.pgdata'
$Port = 5433

function Find-PgBin {
    if ($env:PG_BIN) { return $env:PG_BIN }
    $command = Get-Command pg_ctl -ErrorAction SilentlyContinue
    if ($command) { return Split-Path -Parent $command.Source }
    $found = Get-ChildItem "$env:ProgramFiles\PostgreSQL\*\bin\pg_ctl.exe" -ErrorAction SilentlyContinue |
        Sort-Object { [int]($_.Directory.Parent.Name -replace '\D', '') } -Descending | Select-Object -First 1
    if (-not $found) { throw 'PostgreSQL 16+ was not found. Install it, or set PG_BIN to its bin folder.' }
    return $found.DirectoryName
}

$Bin = Find-PgBin

function Test-Server {
    & "$Bin\pg_ctl.exe" status -D "$Data" | Out-Null
    return $LASTEXITCODE -eq 0
}

function Start-Server {
    if (Test-Server) { Write-Host "Database already running on port $Port."; return }
    $arguments = "start -D `"$Data`" -l `"$Data\server.log`" -o `"-p $Port -c listen_addresses=127.0.0.1`""
    Start-Process "$Bin\pg_ctl.exe" -ArgumentList $arguments -WindowStyle Hidden
    foreach ($attempt in 1..60) {
        & "$Bin\pg_isready.exe" -h 127.0.0.1 -p $Port -q
        if ($LASTEXITCODE -eq 0 -and (Test-Server)) { Write-Host "Database running on port $Port."; return }
        Start-Sleep -Milliseconds 500
    }
    throw "The database did not start. See $Data\server.log"
}

function Initialize-Server {
    $line = Get-Content (Join-Path $Root 'backend\.env') | Where-Object { $_ -like 'DATABASE_URL=*' }
    if ($line -notmatch '://orderhub:([^@]+)@') { throw 'DATABASE_URL in backend\.env has an unexpected format.' }
    $password = $Matches[1]
    if (-not (Test-Path (Join-Path $Data 'PG_VERSION'))) {
        $passwordFile = [IO.Path]::GetTempFileName()
        try {
            [IO.File]::WriteAllText($passwordFile, $password)
            & "$Bin\initdb.exe" -D "$Data" -U orderhub -E UTF8 --locale=C --auth=scram-sha-256 "--pwfile=$passwordFile" | Out-Null
            if ($LASTEXITCODE -ne 0) { throw 'initdb failed.' }
        } finally { Remove-Item $passwordFile -Force }
    }
    Start-Server
    $env:PGPASSWORD = $password
    try {
        foreach ($name in 'orderhub_dev', 'orderhub_test', 'orderhub_e2e') {
            $exists = & "$Bin\psql.exe" -h 127.0.0.1 -p $Port -U orderhub -d postgres -tAc "SELECT 1 FROM pg_database WHERE datname='$name'"
            if ($LASTEXITCODE -ne 0) { throw 'Could not connect to the database.' }
            if ($exists -ne '1') {
                & "$Bin\createdb.exe" -h 127.0.0.1 -p $Port -U orderhub $name
                if ($LASTEXITCODE -ne 0) { throw "Could not create $name." }
            }
        }
    } finally { Remove-Item Env:PGPASSWORD }
    Write-Host 'Databases are ready.'
}

switch ($Action) {
    'init' { Initialize-Server }
    'start' { Start-Server }
    'stop' {
        if (Test-Server) { & "$Bin\pg_ctl.exe" stop -D "$Data" -m fast | Out-Null; Write-Host 'Database stopped.' }
        else { Write-Host 'Database is not running.' }
    }
    'status' { if (Test-Server) { Write-Host "Running on port $Port." } else { Write-Host 'Not running.' } }
}
