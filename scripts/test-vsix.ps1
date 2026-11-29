param(
    [string]$CodeCommand = 'code',
    [switch]$Spyglass,
    [string]$Vsix
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$manifest = Get-Content -Raw -LiteralPath (Join-Path $root 'package.json') | ConvertFrom-Json
if (!$Vsix) { $Vsix = Join-Path $root "$($manifest.name)-$($manifest.version).vsix" }
$Vsix = (Resolve-Path -LiteralPath $Vsix).Path
$runRoot = Join-Path $root ".vscode-test/release-$([guid]::NewGuid().ToString('N'))"
$profile = Join-Path $runRoot 'user'
$extensions = Join-Path $runRoot 'extensions'
$harness = Join-Path $runRoot 'harness'
New-Item -ItemType Directory -Path $harness -Force | Out-Null

$runnerManifest = @{ name = 'hmf-vsix-tests'; publisher = 'local'; version = '0.0.1'; engines = @{ vscode = $manifest.engines.vscode } }
$runnerManifest | ConvertTo-Json | Set-Content -Encoding utf8 -LiteralPath (Join-Path $harness 'package.json')
foreach ($testFile in @('vsix-runner.cjs', 'extension.test.js', 'dependencies.test.js', 'spyglass.test.js')) {
    Copy-Item -LiteralPath (Join-Path $root "tests/$testFile") -Destination $harness
}
$examples = Join-Path $runRoot 'examples'
Copy-Item -LiteralPath (Join-Path $root 'examples') -Destination $examples -Recurse

function Install-VsixExtension([string]$Target) {
    & $CodeCommand --user-data-dir $profile --extensions-dir $extensions --install-extension $Target
    if ($LASTEXITCODE -ne 0) { throw "Could not install $Target." }
}

function Invoke-VsixTest([string]$TestCase, [string]$Example) {
    $resultPath = Join-Path $runRoot "$TestCase.result.json"
    $env:HMF_TEST_RESULT = $resultPath
    $env:HMF_TEST_CASE = $TestCase
    $env:HMF_TEST_VERSION = $manifest.version
    $runner = Join-Path $harness 'vsix-runner.cjs'
    $workspace = Join-Path $examples $Example
    $codeArgs = @('--wait', '--skip-release-notes', '--disable-workspace-trust', '--user-data-dir', $profile,
        '--extensions-dir', $extensions, "--extensionDevelopmentPath=$harness", "--extensionTestsPath=$runner", $workspace)
    & $CodeCommand @codeArgs
    if (!(Test-Path -LiteralPath $resultPath)) { throw "VS Code produced no test result. See $profile/logs." }
    $result = Get-Content -Raw -LiteralPath $resultPath | ConvertFrom-Json
    if (!$result.passed) { throw $result.error }
    Write-Output "$TestCase passed on VS Code $($result.vscode)."
}

Install-VsixExtension $Vsix
$extensionRoot = Join-Path $extensions "$($manifest.publisher).$($manifest.name)-$($manifest.version)"
$cli = Join-Path $extensionRoot 'packages/cli/index.js'
$sample = Join-Path $examples 'shared-types-demo'
$json = & node $cli $sample --format json
$cliStatus = $LASTEXITCODE
$reported = $json | ConvertFrom-Json
if ($cliStatus -ne 1 -or $reported.packs -ne 2 -or !($reported.diagnostics.code -contains 'HMF3001')) {
    throw 'The installed CLI did not return the expected diagnostics.'
}
Write-Output 'Installed CLI passed.'
Invoke-VsixTest 'extension.test.js' 'storage-demo'
Invoke-VsixTest 'dependencies.test.js' 'shared-types-demo'
if ($Spyglass) {
    Install-VsixExtension 'spgoding.datapack-language-server'
    Invoke-VsixTest 'spyglass.test.js' 'storage-demo'
}
