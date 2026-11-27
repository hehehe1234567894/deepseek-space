param(
    [string] $OutputDirectory,
    [string] $NodeLicense
)

$ErrorActionPreference = 'Stop'
$appRoot = Split-Path -Parent $PSScriptRoot
$spaceNode = (Get-Command node.exe -ErrorAction Stop).Source
$spaceNpm = (Get-Command npm.cmd -ErrorAction Stop).Source
$platformCompiler = Join-Path $env:SystemRoot 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path -LiteralPath $platformCompiler -PathType Leaf)) { throw 'The Windows .NET Framework C# compiler is required.' }
$platform = & $spaceNode -p 'process.platform + ":" + process.arch + ":" + process.versions.node.split(".")[0]'
if ($platform -ne 'win32:x64:24') { throw 'Use Windows x64 with the x64 Node.js 24 distribution to build this package.' }
if (-not $NodeLicense) { $NodeLicense = Join-Path (Split-Path -Parent $spaceNode) 'LICENSE' }
if (-not (Test-Path -LiteralPath $NodeLicense -PathType Leaf)) { throw 'Set -NodeLicense to the license of the installed Node.js distribution.' }
if (-not $OutputDirectory) { $OutputDirectory = Join-Path $appRoot 'dist\native' }
$out = [IO.Directory]::CreateDirectory([IO.Path]::GetFullPath($OutputDirectory)).FullName
$staging = Join-Path ([IO.Path]::GetTempPath()) ('deepseek-space-build-' + [Guid]::NewGuid())
[IO.Directory]::CreateDirectory($staging) | Out-Null
$archive = Join-Path $out ('.deepseek-space-' + [Guid]::NewGuid() + '.zip')

try {
    $entries = @('package.json', 'package-lock.json', 'tsconfig.json', 'config.example.yaml',
        'persona.example.yaml', 'cordis.patch.yml', 'deepseek-space.cmd', 'src')
    foreach ($entry in $entries) { Copy-Item -LiteralPath (Join-Path $appRoot $entry) -Destination $staging -Recurse }
    $deployment = [IO.Directory]::CreateDirectory((Join-Path $staging 'deploy')).FullName
    foreach ($script in @('bootstrap.mjs', 'select-harness.mjs', 'run-windows.ps1', 'windows-background.ps1')) {
        Copy-Item -LiteralPath (Join-Path $PSScriptRoot $script) -Destination $deployment
    }
    $runtime = [IO.Directory]::CreateDirectory((Join-Path $staging 'runtime')).FullName
    Copy-Item -LiteralPath $spaceNode -Destination (Join-Path $runtime 'node.exe')
    Copy-Item -LiteralPath $NodeLicense -Destination (Join-Path $runtime 'LICENSE')
    Push-Location -LiteralPath $staging
    try {
        & $spaceNpm ci --no-audit --no-fund
        if ($LASTEXITCODE) { throw 'npm ci failed.' }
        & $spaceNpm run build
        if ($LASTEXITCODE) { throw 'TypeScript build failed.' }
        & $spaceNpm prune --omit=dev --no-audit --no-fund
        if ($LASTEXITCODE) { throw 'Runtime dependency preparation failed.' }
        Remove-Item -LiteralPath (Join-Path $staging 'src') -Recurse -Force
        $policyDirectory = [IO.Directory]::CreateDirectory((Join-Path $staging 'src\accounts')).FullName
        Copy-Item -LiteralPath (Join-Path $appRoot 'src\accounts\text-only-executor.mjs') -Destination $policyDirectory
        & tar.exe -a -cf $archive -C $staging .
        if ($LASTEXITCODE) { throw 'Archive creation failed.' }
    } finally {
        Pop-Location
    }
    $name = 'deepseek-space-windows-x64.zip'
    $target = Join-Path $out $name
    $installer = Join-Path $staging 'deepseek-space-windows-x64.exe'
    & $platformCompiler /nologo /target:exe /platform:x64 /optimize+ "/out:$installer" `
        /reference:System.IO.Compression.dll /reference:System.IO.Compression.FileSystem.dll `
        "/resource:$archive,DeepSeekSpace.Payload" (Join-Path $PSScriptRoot 'windows-installer.cs')
    if ($LASTEXITCODE) { throw 'Windows installer compilation failed.' }
    Move-Item -LiteralPath $archive -Destination $target -Force
    $installerPath = Join-Path $out 'deepseek-space-windows-x64.exe'
    Move-Item -LiteralPath $installer -Destination $installerPath -Force
    foreach ($artifact in @($target, $installerPath)) {
        $hash = (Get-FileHash -LiteralPath $artifact -Algorithm SHA256).Hash.ToLowerInvariant()
        Set-Content -LiteralPath "$artifact.sha256" -Value "$hash  $(Split-Path -Leaf $artifact)" -Encoding ASCII
        Write-Output "Bundle: $artifact"
    }
} finally {
    if (Test-Path -LiteralPath $archive) { Remove-Item -LiteralPath $archive -Force }
    Remove-Item -LiteralPath $staging -Recurse -Force
}
