#Requires -Version 7.0
[CmdletBinding()]
param(
  [ValidateSet('CheckLocal', 'StoreCredential', 'DescribeExecution', 'Verify', 'Observe')]
  [string]$Action = 'CheckLocal',
  [string]$CaPath,
  [ValidatePattern('^[0-9a-fA-F]{64}$')][string]$CaSha256,
  [ValidatePattern('^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')]
  [string]$RunId = '1320a6ca-917b-4493-96be-4561a56cae06',
  [ValidatePattern('^[0-9a-fA-F]{64}$')][string]$ReviewedPayloadSha256,
  [ValidateRange(1, 2147483647)][int]$TargetPid,
  [string]$TargetBackendStart,
  [ValidateRange(1, 7200)][int]$ObserveForSeconds = 60
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if (-not $IsWindows) { throw 'This operator uses Windows CurrentUser DPAPI.' }

$project = 'xsgzxadwuxuziubglvps'
$dbHost = "db.$project.supabase.co"
$repo = Split-Path -Parent $PSScriptRoot
$runTag = "betweener-chat-bootstrap-$RunId"
$observerTag = "betweener-chat-observer-$RunId"
$privateStore = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) "Betweener\supabase-db\$project"
$credentialPath = Join-Path $privateStore 'postgres-password.dpapi'
$runnerSqlPath = Join-Path $repo 'supabase/operations/chat-maintenance-runner-readonly.sql'
$observerSqlPath = Join-Path $repo 'supabase/operations/chat-maintenance-observer-readonly.sql'
$runnerSqlSha = 'c7379788d9e647b43882edcaffc1556c8af5d2b0e02e01df6d502e5f6b55283e'
$observerSqlSha = '0b3965e3b732e8fb02159cf85a2029a3b94f124d9ee47271d21c20311fc10ad5'
$bootstrapSha = '7a1e5d907f74790a158c1b2240fe9aa38cd9f447473b956daecbbc9a56b34317'
$psql = (Get-Command psql.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
$pinnedArgs = @('-X', '--no-password', '--set=ON_ERROR_STOP=1', '-qAt', "--host=$dbHost", '--port=5432', '--dbname=postgres', '--username=postgres')

function Assert-FileHash([string]$Path, [string]$Expected, [string]$Label) {
  if (-not (Test-Path -LiteralPath $Path -PathType Leaf) -or
      (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash -ne $Expected) {
    throw "Missing or mismatched $Label."
  }
}

function Assert-Certificate {
  if (-not $CaPath -or -not $CaSha256) {
    throw 'Provide the Dashboard-exported staging root CA path and its reviewed SHA-256.'
  }
  Assert-FileHash $CaPath $CaSha256 'staging CA'
  $resolved = (Resolve-Path -LiteralPath $CaPath).ProviderPath
  $certificate = [Security.Cryptography.X509Certificates.X509Certificate2]::CreateFromPem([IO.File]::ReadAllText($resolved))
  try {
    $authority = @($certificate.Extensions | Where-Object {
      $_ -is [Security.Cryptography.X509Certificates.X509BasicConstraintsExtension] -and $_.CertificateAuthority
    })
    $now = Get-Date
    if ($authority.Count -ne 1 -or $certificate.NotBefore -gt $now -or $certificate.NotAfter -lt $now) {
      throw 'The supplied PEM is not a currently valid CA certificate.'
    }
  } finally { $certificate.Dispose() }
  $resolved
}

function Start-StagePsql([string]$Tag, [string[]]$AdditionalArguments, [securestring]$Credential) {
  Assert-FileHash $script:trustedRoot $CaSha256 'staging CA'
  $launch = [Diagnostics.ProcessStartInfo]::new($psql)
  $launch.UseShellExecute = $false
  $launch.CreateNoWindow = $true
  $launch.RedirectStandardInput = $true
  $launch.RedirectStandardOutput = $true
  $launch.RedirectStandardError = $true
  foreach ($arg in ($pinnedArgs + $AdditionalArguments)) { $launch.ArgumentList.Add($arg) }
  # Drop inherited libpq routing/auth overrides in the child only.
  foreach ($key in @($launch.Environment.Keys)) {
    if ($key -match '^PG') { [void]$launch.Environment.Remove($key) }
  }
  $launch.Environment['PGSSLMODE'] = 'verify-full'
  $launch.Environment['PGSSLROOTCERT'] = $script:trustedRoot
  $launch.Environment['PGGSSENCMODE'] = 'disable'
  $launch.Environment['PGCONNECT_TIMEOUT'] = '5'
  $launch.Environment['PGAPPNAME'] = $Tag
  $pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($Credential)
  try {
    $launch.Environment['PGPASSWORD'] = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer)
    [Diagnostics.Process]::Start($launch)
  } finally {
    [void]$launch.Environment.Remove('PGPASSWORD')
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer)
  }
}

function Close-OwnedProcess([Diagnostics.Process]$Process) {
  if ($null -ne $Process) {
    if (-not $Process.HasExited) {
      $Process.Kill()
      [void]$Process.WaitForExit(4000)
    }
    $Process.Dispose()
  }
}

function Get-RedactedFailure([string]$Detail) {
  if ($Detail -match 'password authentication failed|no password supplied') { return 'database authentication failed' }
  if ($Detail -match 'SSL|TLS|certificate') { return 'TLS verification or negotiation failed' }
  if ($Detail -match 'connection timed out|No route|Network is unreachable|could not connect') { return 'direct connection failed' }
  'read-only verification returned an error'
}

function Assert-ObserverSample($Sample, [int]$RunnerPid) {
  if (-not $Sample.readOnly -or -not $Sample.targetMatches -or -not $Sample.observer.tls -or
      $Sample.observer.pid -eq $RunnerPid) { throw 'Observer identity, TLS or read-only guard failed.' }
}

function Read-Observer($Runner, [securestring]$Credential) {
  $process = $null
  try {
    $process = Start-StagePsql $observerTag @(
      "--set=runner_pid=$($Runner.pid)", "--set=runner_backend_start=$($Runner.backendStart)",
      "--set=runner_tag=$runTag", "--file=$observerSqlPath"
    ) $Credential
    $outTask = $process.StandardOutput.ReadToEndAsync()
    $errorTask = $process.StandardError.ReadToEndAsync()
    $process.StandardInput.Close()
    if (-not $process.WaitForExit(20000)) { throw 'The read-only observer exceeded its time limit.' }
    if ($process.ExitCode -ne 0) { throw (Get-RedactedFailure $errorTask.GetAwaiter().GetResult()) }
    $sample = $outTask.GetAwaiter().GetResult() | ConvertFrom-Json
    Assert-ObserverSample $sample $Runner.pid
    $sample
  } finally { Close-OwnedProcess $process }
}

function Watch-Runner([securestring]$Credential) {
  if (-not $TargetPid -or -not $TargetBackendStart) { throw 'Supply the exact runner PID and backend start.' }
  $start = [DateTimeOffset]::Parse($TargetBackendStart, [Globalization.CultureInfo]::InvariantCulture)
  $process = $null
  try {
    $process = Start-StagePsql $observerTag @(
      "--set=runner_pid=$TargetPid", "--set=runner_backend_start=$($start.ToString('o'))", "--set=runner_tag=$runTag"
    ) $Credential
    $errors = $process.StandardError.ReadToEndAsync()
    $sql = [IO.File]::ReadAllText($observerSqlPath)
    $timer = [Diagnostics.Stopwatch]::StartNew()
    $blockingSince = $null
    $previousSampleAt = $null
    do {
      $process.StandardInput.WriteLine($sql)
      $process.StandardInput.Flush()
      $lineTask = $process.StandardOutput.ReadLineAsync()
      if (-not $lineTask.Wait(20000)) { throw 'Observer lost visibility. Stop the runner.' }
      $line = $lineTask.GetAwaiter().GetResult()
      if (-not $line) {
        if ($process.WaitForExit(2000)) { throw (Get-RedactedFailure $errors.GetAwaiter().GetResult()) }
        throw 'Observer returned no sample. Stop the runner.'
      }
      $sample = $line | ConvertFrom-Json
      Assert-ObserverSample $sample $TargetPid
      $at = $timer.ElapsedMilliseconds
      if (-not $sample.exactRunnerVisible) {
        $status = if ($sample.pidPresent) { 'STOP_RUNNER_IDENTITY_MISMATCH' } else { 'RUNNER_BACKEND_GONE' }
        @{ decision = $status; sample = $sample; cancellationCalled = $false } | ConvertTo-Json -Depth 5 -Compress
        return
      }
      if (-not $sample.runner.catalogCancelEligible -or -not $sample.observer.blockingFunctionExecute -or
          ($null -ne $previousSampleAt -and $at - $previousSampleAt -gt 3000)) {
        @{ decision = 'STOP_OBSERVER_EVIDENCE_LOST'; sample = $sample; cancellationCalled = $false } | ConvertTo-Json -Depth 5 -Compress
        return
      }
      $blocking = $sample.runner.lockWait -or $sample.runner.blockingPidCount -gt 0 -or $sample.runner.otherWaiterCount -gt 0
      if (-not $blocking) { $blockingSince = $null }
      elseif ($null -eq $blockingSince) { $blockingSince = $at }
      $duration = if ($null -eq $blockingSince) { 0 } else { $at - $blockingSince }
      $decision = if ($duration -ge 30000) { 'STOP_SUSTAINED_BLOCKING' } else { 'OBSERVED' }
      @{ decision = $decision; sampledBlockingMs = $duration; sample = $sample; cancellationCalled = $false } |
        ConvertTo-Json -Depth 5 -Compress
      if ($decision -eq 'STOP_SUSTAINED_BLOCKING') { return }
      $previousSampleAt = $at
      Start-Sleep -Milliseconds 1000
    } while ($timer.Elapsed.TotalSeconds -lt $ObserveForSeconds)
    @{ decision = 'OBSERVATION_ENDED'; cancellationCalled = $false } | ConvertTo-Json -Compress
  } finally { Close-OwnedProcess $process }
}

if ($Action -eq 'CheckLocal') {
  [ordered]@{
    project = $project
    host = $dbHost
    psql = (& $psql --version | Select-Object -First 1)
    credentialPresent = Test-Path -LiteralPath $credentialPath -PathType Leaf
    reviewedCaSupplied = [bool]($CaPath -and $CaSha256)
    hostedConnections = 0
  } | ConvertTo-Json
  return
}

$script:trustedRoot = Assert-Certificate
if ($Action -eq 'StoreCredential') {
  if (Test-Path -LiteralPath $credentialPath) { throw 'A staging database credential is already stored.' }
  $secret = Read-Host 'Existing Betweener staging PostgreSQL password' -AsSecureString
  try {
    if ($secret.Length -eq 0) { throw 'A nonempty existing password is required.' }
    $encrypted = ConvertFrom-SecureString -SecureString $secret
    [void][IO.Directory]::CreateDirectory($privateStore)
    $stream = [IO.File]::Open($credentialPath, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
    try {
      $bytes = [Text.Encoding]::ASCII.GetBytes($encrypted)
      $stream.Write($bytes, 0, $bytes.Length)
    } finally { $stream.Dispose() }
    Write-Output 'Existing staging credential stored using Windows CurrentUser DPAPI.'
  } finally { $secret.Dispose() }
  return
}

if ($Action -eq 'DescribeExecution') {
  if (-not $ReviewedPayloadSha256) { throw 'Provide the independently reviewed execution payload SHA-256.' }
  $directory = Join-Path $repo ".tmp/chat-staging-db-operator/payloads/$RunId"
  $payload = Join-Path $directory 'bootstrap-role-switch.sql'
  $prepared = Get-Content -Raw -LiteralPath (Join-Path $directory 'preparation-receipt.json') | ConvertFrom-Json
  if ($prepared.stageProject -cne $project -or $prepared.runTag -cne $runTag -or
      $prepared.preparedPayload.sha256 -ne $ReviewedPayloadSha256 -or $prepared.executionAttempted) {
    throw 'Preparation receipt does not match the reviewed staging run.'
  }
  Assert-FileHash $payload $ReviewedPayloadSha256 'prepared execution payload'
  Assert-FileHash (Join-Path $repo 'supabase/operations/chat-maintenance-bootstrap.sql') $bootstrapSha 'original bootstrap'
  [ordered]@{
    project = $project; runTag = $runTag; payloadSha256 = $ReviewedPayloadSha256.ToLowerInvariant()
    executableSha256 = (Get-FileHash -LiteralPath $psql).Hash.ToLowerInvariant()
    arguments = $pinnedArgs + "--file=$payload"
    tlsMode = 'verify-full'; gssencMode = 'disable'; rootCaSha256 = $CaSha256.ToLowerInvariant()
    passwordSource = 'CurrentUser DPAPI into the psql child environment only'
    automaticRetry = $false; executed = $false; requiresSeparateExecutionApproval = $true
  } | ConvertTo-Json -Depth 3
  return
}

Assert-FileHash $runnerSqlPath $runnerSqlSha 'runner verification SQL'
Assert-FileHash $observerSqlPath $observerSqlSha 'observer verification SQL'
if (-not (Test-Path -LiteralPath $credentialPath -PathType Leaf)) {
  throw 'The existing staging PostgreSQL password has not been provisioned in CurrentUser DPAPI.'
}
$secret = ConvertTo-SecureString -String ([IO.File]::ReadAllText($credentialPath))
if ($Action -eq 'Observe') {
  try { Watch-Runner $secret } finally { $secret.Dispose() }
  return
}
$runnerProcess = $null
try {
  $runnerProcess = Start-StagePsql $runTag @() $secret
  $errorTask = $runnerProcess.StandardError.ReadToEndAsync()
  $runnerProcess.StandardInput.WriteLine([IO.File]::ReadAllText($runnerSqlPath))
  $runnerProcess.StandardInput.Flush()
  $identityTask = $runnerProcess.StandardOutput.ReadLineAsync()
  if (-not $identityTask.Wait(20000)) { throw 'The read-only runner exceeded its time limit.' }
  $identity = $identityTask.GetAwaiter().GetResult()
  if (-not $identity) {
    if ($runnerProcess.WaitForExit(2000)) { throw (Get-RedactedFailure $errorTask.GetAwaiter().GetResult()) }
    throw 'The runner returned no attested identity.'
  }
  $runner = $identity | ConvertFrom-Json
  if (-not $runner.targetMatches -or -not $runner.readOnly -or -not $runner.tls -or
      $runner.database -cne 'postgres' -or $runner.login -cne 'postgres' -or $runner.role -cne 'postgres' -or
      $runner.roleSetting -cne 'none' -or $runner.runTag -cne $runTag -or $runner.lockTimeout -cne '5s') {
    throw 'Runner identity, TLS, lock timeout or read-only guard failed.'
  }
  $active = Read-Observer $runner $secret
  $runnerProcess.StandardInput.WriteLine('rollback;')
  $runnerProcess.StandardInput.Close()
  if (-not $runnerProcess.WaitForExit(8000) -or $runnerProcess.ExitCode -ne 0) {
    throw 'The read-only runner did not exit cleanly after rollback.'
  }
  $closed = Read-Observer $runner $secret

  $runnerOk = $runner.privateSchema -and $runner.publicSchema -and $runner.storageSchema -and
    $runner.pgControlExecute -and $runner.bootstrapTriggerFunctionAbsent -and
    $runner.missingRelations.Count -eq 0 -and $runner.missingTriggerPrivilege.Count -eq 0 -and
    $runner.missingChatOwnerAuthority.Count -eq 0
  $storageOk = $runner.storageOwner -ceq 'supabase_storage_admin' -and
    $runner.storageOwnerSet -and $runner.storageOwnerSchemaUsage
  $observerOk = $active.exactRunnerVisible -and $active.runner.transactionOpen -and
    $active.observer.blockingFunctionExecute -and $active.runner.catalogCancelEligible -and -not $closed.pidPresent
  [ordered]@{
    project = $project; host = $dbHost; launcherOnErrorStop = $true
    runner = $runner; observerDuring = $active; observerAfterRollback = $closed
    runnerAuthority = if ($runnerOk -and $storageOk) { 'PASS' } else { 'BLOCKED' }
    storageRole = if ($storageOk) { 'PASS' } else { 'BLOCKED' }
    lockControl = 'PASS'; observer = if ($observerOk) { 'PASS' } else { 'BLOCKED' }
    cancellationCalled = $false; bootstrapExecuted = $false; blockingSimulated = $false
  } | ConvertTo-Json -Depth 8
} finally {
  Close-OwnedProcess $runnerProcess
  $secret.Dispose()
}
