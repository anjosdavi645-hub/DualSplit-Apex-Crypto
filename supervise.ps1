param(
  [Parameter(Mandatory)][string]$EnvironmentFile,
  [Parameter(Mandatory)][ValidatePattern('^[a-f0-9]{8}$')][string]$Commit
)
$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
$env:RACE_COMMIT8 = $Commit
$deadline = [DateTimeOffset]::Parse('2026-12-23T12:00:00Z')
$node = (Get-Command node.exe).Source
if (!(Test-Path -LiteralPath $EnvironmentFile -PathType Leaf)) { throw 'Missing environment file' }
New-Item -ItemType Directory -Path runtime -Force | Out-Null
$mutex = [Threading.Mutex]::new($false, 'Local\DualSplitApexCrypto01')
if (!$mutex.WaitOne(0)) { throw 'Supervisor already active' }
# Keep Windows awake only while the runner is active. Allow the display to sleep.
Add-Type -Namespace DualSplit -Name Awake -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("kernel32.dll")]
public static extern uint SetThreadExecutionState(uint flags);
'@
try {
  $null = [DualSplit.Awake]::SetThreadExecutionState(2147483649)
  $PID | Set-Content runtime/supervisor.pid
  $delay = 3
  while ([DateTimeOffset]::UtcNow -lt $deadline) {
    $began = [DateTimeOffset]::UtcNow
    Add-Content runtime/supervisor.log "$($began.ToString('o')) starting $Commit"
    & $node "--env-file=$EnvironmentFile" bot/runner.mjs --live 2>> runtime/runner-error.log
    $result = $LASTEXITCODE
    Add-Content runtime/supervisor.log "$([DateTimeOffset]::UtcNow.ToString('o')) exit $result"
    if ($result -eq 0) { break }
    if (([DateTimeOffset]::UtcNow - $began).TotalMinutes -gt 3) { $delay = 3 }
    Start-Sleep -Seconds $delay
    $delay = [Math]::Min(60, $delay * 2)
  }
} finally {
  $null = [DualSplit.Awake]::SetThreadExecutionState(2147483648)
  $mutex.ReleaseMutex()
  $mutex.Dispose()
}
