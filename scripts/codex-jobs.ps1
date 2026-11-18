[CmdletBinding(PositionalBinding = $false)]
param(
    [string] $DossierUrl = 'http://localhost:3100/api/mcp',
    [string] $MonidUrl = 'https://mcp.monid.ai/v1',
    [Parameter(Position = 0, ValueFromRemainingArguments = $true)]
    [string[]] $CodexArguments
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$previousApiKey = $env:MONID_API_KEY
$apiKey = $previousApiKey
if ([string]::IsNullOrWhiteSpace($apiKey)) {
    $apiKey = & node "--env-file-if-exists=$(Join-Path $root '.env')" -e "process.stdout.write(process.env.MONID_API_KEY || '')"
    if ($LASTEXITCODE -ne 0) {
        throw 'Could not load the project environment with Node.js.'
    }
}
if ([string]::IsNullOrWhiteSpace($apiKey)) {
    throw 'Set MONID_API_KEY in your environment or the project .env before launching Codex.'
}
$overrides = @(
    '-c', ('mcp_servers.dossier.url=' + (ConvertTo-Json -Compress $DossierUrl)),
    '-c', "mcp_servers.dossier.enabled_tools=['get_profile','get_posting','save_posting','list_opportunities','save_application','get_application','list_applications']",
    '-c', 'mcp_servers.dossier.default_tools_approval_mode="prompt"',
    '-c', 'mcp_servers.dossier.tool_timeout_sec=120',
    '-c', ('mcp_servers.monid.url=' + (ConvertTo-Json -Compress $MonidUrl)),
    '-c', 'mcp_servers.monid.bearer_token_env_var="MONID_API_KEY"',
    '-c', 'mcp_servers.monid.default_tools_approval_mode="prompt"',
    '-c', 'mcp_servers.monid.tool_timeout_sec=180'
)
Push-Location $root
try {
    $env:MONID_API_KEY = $apiKey.Trim()
    & codex @overrides @CodexArguments
    $code = $LASTEXITCODE
} finally {
    $env:MONID_API_KEY = $previousApiKey
    Pop-Location
}
exit $code
