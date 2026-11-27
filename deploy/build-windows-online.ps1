param(
    [string] $OutputDirectory,
    [string] $NodeArchive,
    [string] $FrameworkPackage
)

$ErrorActionPreference = 'Stop'
$appRoot = Split-Path -Parent $PSScriptRoot
if ($PSVersionTable.PSEdition -ne 'Core') { throw 'Use PowerShell 7 to cross-build the online installer.' }
if (-not $OutputDirectory) { $OutputDirectory = Join-Path $appRoot 'dist/native' }
$output = [IO.Directory]::CreateDirectory([IO.Path]::GetFullPath($OutputDirectory)).FullName
$staging = Join-Path ([IO.Path]::GetTempPath()) ('deepseek-win-online-' + [Guid]::NewGuid())
[IO.Directory]::CreateDirectory($staging) | Out-Null
$exeStage = Join-Path $output ('.deepseek-space-windows-' + [Guid]::NewGuid() + '.exe')

try {
    $nodeName = 'node-v24.22.3-win-x64'
    if (-not $NodeArchive) {
        $NodeArchive = Join-Path $staging "$nodeName.zip"
        Invoke-WebRequest -Uri "https://nodejs.org/dist/v24.22.3/$nodeName.zip" -OutFile $NodeArchive
    }
    if ((Get-FileHash -LiteralPath $NodeArchive).Hash -ne 'e612af99f626ab415ea225af6bce5c971feb448cb5cae250bb1c3fa50c5f7d9f') {
        throw 'The Windows Node.js archive checksum did not match.'
    }
    if (-not $FrameworkPackage) {
        $FrameworkPackage = Join-Path $staging 'framework.nupkg'
        Invoke-WebRequest -Uri 'https://api.nuget.org/v3-flatcontainer/microsoft.netframework.referenceassemblies.net48/1.0.3/microsoft.netframework.referenceassemblies.net48.1.0.3.nupkg' -OutFile $FrameworkPackage
    }
    if ((Get-FileHash -LiteralPath $FrameworkPackage).Hash -ne '8a7e348538e7eb91351696911689f49e3d4f63f8bab517432bbe159b8b1104a2') {
        throw 'The .NET Framework reference package checksum did not match.'
    }
    $nodeFiles = Join-Path $staging 'node'
    $frameworkFiles = Join-Path $staging 'framework'
    [IO.Compression.ZipFile]::ExtractToDirectory([IO.Path]::GetFullPath($NodeArchive), $nodeFiles)
    [IO.Compression.ZipFile]::ExtractToDirectory([IO.Path]::GetFullPath($FrameworkPackage), $frameworkFiles)
    $bundle = [IO.Directory]::CreateDirectory((Join-Path $staging 'app')).FullName
    foreach ($file in @('deepseek-space.cmd', 'package.json', 'package-lock.json', 'config.example.yaml', 'persona.example.yaml', 'cordis.patch.yml')) {
        Copy-Item -LiteralPath (Join-Path $appRoot $file) -Destination $bundle
    }
    $deployment = [IO.Directory]::CreateDirectory((Join-Path $bundle 'deploy')).FullName
    foreach ($file in @('bootstrap.mjs', 'select-harness.mjs', 'run-windows.ps1', 'windows-background.ps1')) {
        Copy-Item -LiteralPath (Join-Path $PSScriptRoot $file) -Destination $deployment
    }
    [IO.File]::WriteAllText((Join-Path $deployment 'windows-online.tag'), 'install runtime from package-lock on first run')
    $policies = [IO.Directory]::CreateDirectory((Join-Path $bundle 'src/accounts')).FullName
    Copy-Item -LiteralPath (Join-Path $appRoot 'src/accounts/text-only-executor.mjs') -Destination $policies
    $nodeDistribution = Join-Path $nodeFiles $nodeName
    $runtime = [IO.Directory]::CreateDirectory((Join-Path $bundle 'runtime')).FullName
    $modules = [IO.Directory]::CreateDirectory((Join-Path $runtime 'node_modules')).FullName
    foreach ($file in @('node.exe', 'LICENSE')) {
        Copy-Item -LiteralPath (Join-Path $nodeDistribution $file) -Destination $runtime
    }
    Copy-Item -LiteralPath (Join-Path $nodeDistribution 'node_modules/npm') -Destination $modules -Recurse
    Push-Location -LiteralPath $appRoot
    try {
        & npm run build -- --outDir (Join-Path $bundle 'dist')
        if ($LASTEXITCODE) { throw 'The TypeScript build failed.' }
    } finally {
        Pop-Location
    }
    $payload = Join-Path $staging 'app.zip'
    [IO.Compression.ZipFile]::CreateFromDirectory($bundle, $payload)

    [Reflection.Assembly]::LoadFrom((Join-Path $PSHOME 'Microsoft.CodeAnalysis.dll')) | Out-Null
    [Reflection.Assembly]::LoadFrom((Join-Path $PSHOME 'Microsoft.CodeAnalysis.CSharp.dll')) | Out-Null
    $referenceDir = Join-Path $frameworkFiles 'build/.NETFramework/v4.8'
    $references = [Collections.Generic.List[Microsoft.CodeAnalysis.MetadataReference]]::new()
    foreach ($file in @('mscorlib.dll', 'System.dll', 'System.IO.Compression.dll', 'System.IO.Compression.FileSystem.dll')) {
        $references.Add([Microsoft.CodeAnalysis.MetadataReference]::CreateFromFile((Join-Path $referenceDir $file)))
    }
    $source = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'windows-installer.cs'))
    $syntax = [Microsoft.CodeAnalysis.CSharp.CSharpSyntaxTree]::ParseText($source)
    $options = [Microsoft.CodeAnalysis.CSharp.CSharpCompilationOptions]::new([Microsoft.CodeAnalysis.OutputKind]::ConsoleApplication)
    $options = $options.WithPlatform([Microsoft.CodeAnalysis.Platform]::X64).WithOptimizationLevel([Microsoft.CodeAnalysis.OptimizationLevel]::Release)
    $compilation = [Microsoft.CodeAnalysis.CSharp.CSharpCompilation]::Create(
        'DeepSeekSpaceInstaller', [Microsoft.CodeAnalysis.SyntaxTree[]]@($syntax), $references, $options)
    $openPayload = { [IO.File]::OpenRead($payload) }.GetNewClosure()
    $resource = [Microsoft.CodeAnalysis.ResourceDescription]::new('DeepSeekSpace.Payload', [Func[IO.Stream]]$openPayload, $true)
    $stream = [IO.File]::Create($exeStage)
    try {
        $result = $compilation.Emit($stream, $null, $null, $null, [Microsoft.CodeAnalysis.ResourceDescription[]]@($resource), $null)
        if (-not $result.Success) { throw ($result.Diagnostics -join [Environment]::NewLine) }
    } finally {
        $stream.Dispose()
    }
    $name = 'deepseek-space-windows-x64-online.exe'
    $target = Join-Path $output $name
    Move-Item -LiteralPath $exeStage -Destination $target -Force
    $hash = (Get-FileHash -LiteralPath $target).Hash.ToLowerInvariant()
    Set-Content -LiteralPath "$target.sha256" -Value "$hash  $name" -Encoding ASCII
    Write-Output "Bundle: $target"
} finally {
    if (Test-Path -LiteralPath $exeStage) { Remove-Item -LiteralPath $exeStage -Force }
    Remove-Item -LiteralPath $staging -Recurse -Force
}
