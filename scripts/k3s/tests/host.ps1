# Windows entry point for machines where Node.js is installed only inside WSL.
param(
    [Parameter(Mandatory = $true, Position = 0)]
    [ValidateSet('create', 'status', 'test', 'delete', 'run')]
    [string] $Action,
    [switch] $Playit
)
$ErrorActionPreference = 'Stop'
$arguments = @((Join-Path $PSScriptRoot 'host.mjs'), $Action)
if ($Playit) { $arguments += '--playit' }
$node = Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue
if ($node) {
    & $node.Source @arguments
    exit $LASTEXITCODE
}

# Use a verified portable executable for this invocation only.
$directory = New-Item -ItemType Directory -Path (Join-Path ([IO.Path]::GetTempPath()) ("astro-node-" + [guid]::NewGuid().ToString('N')))
$archive = Join-Path $directory.FullName 'node.zip'
$binary = 'node-v24.24.0-win-x64/node.exe'
$checksum = '97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc'
try {
    curl.exe -fsSL https://nodejs.org/dist/v24.24.0/node-v24.24.0-win-x64.zip -o $archive
    if ($LASTEXITCODE -ne 0 -or (Get-FileHash -Algorithm SHA256 -LiteralPath $archive).Hash -ne $checksum) {
        throw 'Node.js download or checksum verification failed.'
    }
    tar.exe -xf $archive -C $directory.FullName $binary
    if ($LASTEXITCODE -ne 0) { throw 'Node.js extraction failed.' }
    & (Join-Path $directory.FullName $binary) @arguments
    exit $LASTEXITCODE
} finally {
    $executable = Join-Path $directory.FullName $binary
    if (Test-Path -LiteralPath $executable) { Remove-Item -LiteralPath $executable }
    $parent = Split-Path $executable
    if (Test-Path -LiteralPath $parent) { Remove-Item -LiteralPath $parent }
    if (Test-Path -LiteralPath $archive) { Remove-Item -LiteralPath $archive }
    Remove-Item -LiteralPath $directory.FullName
}
