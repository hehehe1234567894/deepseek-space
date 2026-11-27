$ErrorActionPreference = 'Stop'
$appRoot = Split-Path -Parent $PSScriptRoot
$cliArgs = @($args)
$bundledNode = Join-Path $appRoot 'runtime\node.exe'
$spaceNode = if (Test-Path -LiteralPath $bundledNode -PathType Leaf) {
    $env:Path = "$(Split-Path -Parent $bundledNode);$env:Path"
    $bundledNode
} else {
    (Get-Command node.exe -ErrorAction Stop).Source
}

$spaceCli = Join-Path $appRoot 'dist\cli.js'
$installOnly = $cliArgs.Count -and $cliArgs[0] -eq 'install-only'
$setupRequested = ($cliArgs.Count -and $cliArgs[0] -eq 'setup') -or ($installOnly -and $cliArgs -contains '--setup')
if ($setupRequested -and -not (Test-Path -LiteralPath $spaceCli -PathType Leaf)) {
    Push-Location -LiteralPath $appRoot
    try {
        & npm.cmd ci --no-audit --no-fund
        if ($LASTEXITCODE) { exit $LASTEXITCODE }
        & npm.cmd run build
        if ($LASTEXITCODE) { exit $LASTEXITCODE }
    } finally {
        Pop-Location
    }
}

$stateDir = if ($env:DSH_SPACE_STATE_DIR) { $env:DSH_SPACE_STATE_DIR } else { Join-Path $env:LOCALAPPDATA 'DeepSeekSpace\state' }
if ($cliArgs.Count -gt 3 -and $cliArgs[0] -eq 'background-run') { $stateDir = $cliArgs[3] }
$stateDir = [IO.Path]::GetFullPath($stateDir)
if (-not (Test-Path -LiteralPath $stateDir -PathType Container)) {
    $parent = Split-Path -Parent $stateDir
    [IO.Directory]::CreateDirectory($parent) | Out-Null
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    $privateAcl = [Security.AccessControl.DirectorySecurity]::new()
    $privateAcl.SetOwner($identity.User)
    $privateAcl.SetAccessRuleProtection($true, $false)
    foreach ($sid in @($identity.User.Value, 'S-1-5-18', 'S-1-5-32-544')) {
        $sidObject = [Security.Principal.SecurityIdentifier]::new($sid)
        $rule = [Security.AccessControl.FileSystemAccessRule]::new(
            $sidObject, 'FullControl', 'ContainerInherit, ObjectInherit', 'None', 'Allow')
        $privateAcl.AddAccessRule($rule)
    }
    New-Item -ItemType Directory -Path $stateDir | Out-Null
    Set-Acl -LiteralPath $stateDir -AclObject $privateAcl
}

$env:DSH_SPACE_DEPLOYMENT = 'windows'
$env:DSH_SPACE_WORKSPACE = Join-Path $stateDir 'workspace'
$env:DSH_SPACE_CONFIG = Join-Path $stateDir 'config.yaml'

if (Test-Path -LiteralPath (Join-Path $PSScriptRoot 'windows-online.tag') -PathType Leaf) {
    $marker = Join-Path $appRoot 'node_modules\.deepseek-space-ready'
    if (-not (Test-Path -LiteralPath $marker -PathType Leaf)) {
        $dependencyLock = [IO.File]::Open((Join-Path $appRoot 'install-dependencies.lock'), 'OpenOrCreate', 'ReadWrite', 'None')
        try {
            if (-not (Test-Path -LiteralPath $marker -PathType Leaf)) {
                $npmCli = Join-Path $appRoot 'runtime\node_modules\npm\bin\npm-cli.js'
                $cache = Join-Path $stateDir 'npm-cache'
                Push-Location -LiteralPath $appRoot
                try {
                    Write-Host 'Installing Windows runtime dependencies. Keep this window open.'
                    & $spaceNode $npmCli ci --omit=dev --no-audit --no-fund --cache $cache
                    if ($LASTEXITCODE) { throw 'Installing runtime dependencies failed. Check the connection and run the installer again.' }
                    & $spaceNode -e "new (require('better-sqlite3'))(':memory:').close()"
                    if ($LASTEXITCODE) { throw 'The Windows SQLite runtime could not start.' }
                    [IO.File]::WriteAllText($marker, 'ready')
                } finally {
                    Pop-Location
                }
            }
        } finally {
            $dependencyLock.Dispose()
        }
    }
}

& $spaceNode (Join-Path $PSScriptRoot 'bootstrap.mjs') $stateDir $env:DSH_SPACE_WORKSPACE
if ($LASTEXITCODE) { exit $LASTEXITCODE }

$selection = Join-Path $stateDir '.harness-runtime.json'
if ($setupRequested -or (($installOnly -or -not $cliArgs.Count) -and -not (Test-Path -LiteralPath $selection))) {
    if (-not (Test-Path -LiteralPath $spaceCli -PathType Leaf)) { throw 'Run deepseek-space.cmd setup first.' }
    Write-Host '1. Use an existing compatible DeepSeek Harness runtime'
    Write-Host '2. Use the separate Harness runtime included with DeepSeek Space (default)'
    $choice = Read-Host 'Select 1 or 2'
    $selector = Join-Path $PSScriptRoot 'select-harness.mjs'
    switch ($choice) {
        '1' {
            $npm = Get-Command npm.cmd -ErrorAction SilentlyContinue
            $discovered = $null
            if ($npm) {
                $globalModules = & $npm.Source root --global
                if ($LASTEXITCODE -eq 0 -and $globalModules) {
                    $candidate = Join-Path $globalModules '@deepseek-ai\dsh'
                    if (Test-Path -LiteralPath (Join-Path $candidate 'package.json')) { $discovered = $candidate }
                }
            }
            $prompt = if ($discovered) { "Harness package directory (Enter for $discovered)" } else { 'Harness package directory or package.json' }
            $location = Read-Host $prompt
            if (-not $location) { $location = $discovered }
            & $spaceNode $selector $stateDir existing $location
        }
        { $_ -eq '2' -or $_ -eq '' } { & $spaceNode $selector $stateDir separate }
        default { throw 'Choose 1 or 2.' }
    }
    if ($LASTEXITCODE) { exit $LASTEXITCODE }
    if (-not $installOnly) { $cliArgs = @('accounts', 'web') + @($cliArgs | Select-Object -Skip 1) }
}

if ($installOnly -or $setupRequested -or -not $cliArgs.Count) {
    & $spaceNode $spaceCli accounts setup-qq --if-unconfigured
    if ($LASTEXITCODE) { exit $LASTEXITCODE }
    if ($installOnly) { exit 0 }
}

if ($cliArgs.Count -and $cliArgs[0] -eq 'background') {
    if (-not (Test-Path -LiteralPath $spaceCli -PathType Leaf)) { throw 'Run deepseek-space.cmd setup first.' }
    $backgroundArgs = @($cliArgs | Select-Object -Skip 1)
    & (Join-Path $PSScriptRoot 'windows-background.ps1') $stateDir @backgroundArgs
    exit $LASTEXITCODE
}

if ($cliArgs.Count -and $cliArgs[0] -eq 'background-run') {
    $role = $cliArgs[1]
    $port = $cliArgs[2] -as [int]
    $runArgs = switch ($role) {
        'panel' { "accounts web --port $port" }
        'companion' { 'daemon' }
        default { throw 'Unknown background role.' }
    }
    if (-not $port -or $port -gt 65535 -or $port -lt 1) { throw 'Invalid panel port.' }
    $logs = Join-Path $stateDir 'logs'
    [IO.Directory]::CreateDirectory($logs) | Out-Null
    $process = Start-Process -FilePath $spaceNode -ArgumentList ('"' + $spaceCli + '" ' + $runArgs) -WorkingDirectory $appRoot `
        -RedirectStandardOutput (Join-Path $logs "$role.stdout.log") -RedirectStandardError (Join-Path $logs "$role.stderr.log") `
        -NoNewWindow -PassThru -Wait
    exit $process.ExitCode
}

if (-not $cliArgs.Count) { $cliArgs = @('accounts', 'web') }
if (-not (Test-Path -LiteralPath $spaceCli -PathType Leaf)) { throw 'Run deepseek-space.cmd setup first.' }
& $spaceNode $spaceCli @cliArgs
exit $LASTEXITCODE
