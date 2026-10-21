# Installs the Mirai suite to start automatically when Windows boots (a Scheduled Task that runs as SYSTEM
# and restarts on failure), opens the Windows Firewall ports, and adds a daily backup at 03:30 (-NoBackup to skip).
#
# Run in PowerShell **as Administrator** from the project folder:
#   powershell -ExecutionPolicy Bypass -File .\scripts\install-service-windows.ps1
#   powershell -ExecutionPolicy Bypass -File .\scripts\install-service-windows.ps1 -Remove
#
# Logs go to .\logs\server.log
param([switch]$Remove, [switch]$NoBackup)

$ErrorActionPreference = 'Stop'
$TaskName = 'Mirai Servers'
$BackupTask = 'Mirai Backup'
$CaddyTask = 'Mirai HTTPS'
foreach ($old in 'HyRain Servers', 'Minami Servers') { Unregister-ScheduledTask -TaskName $old -Confirm:$false -ErrorAction SilentlyContinue }  # names used by earlier versions
$Root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path

$principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  Write-Host 'Please run this from an Administrator PowerShell window (right-click PowerShell > Run as administrator).' -ForegroundColor Red
  exit 1
}

if ($Remove) {
  Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
  Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
  Unregister-ScheduledTask -TaskName $BackupTask -Confirm:$false -ErrorAction SilentlyContinue
  Stop-ScheduledTask -TaskName $CaddyTask -ErrorAction SilentlyContinue
  Unregister-ScheduledTask -TaskName $CaddyTask -Confirm:$false -ErrorAction SilentlyContinue
  Get-NetFirewallRule -DisplayName 'Mirai *', 'Minami *', 'HyRain *' -ErrorAction SilentlyContinue | Remove-NetFirewallRule
  Write-Host 'Removed the startup task and firewall rules. Your data folders were not touched.' -ForegroundColor Green
  exit 0
}

$node = (Get-Command node -ErrorAction SilentlyContinue).Source
$npm = (Get-Command npm.cmd -ErrorAction SilentlyContinue).Source
if (-not $node -or -not $npm) { Write-Host 'Node.js was not found. Install Node.js 20.19+ from https://nodejs.org and try again.' -ForegroundColor Red; exit 1 }
if (-not (Get-Command ffmpeg -ErrorAction SilentlyContinue)) {
  Write-Host 'Warning: ffmpeg was not found on PATH (needed for video). Install it with:  winget install Gyan.FFmpeg' -ForegroundColor Yellow
}
if (-not (Test-Path (Join-Path $Root 'accounts\.env'))) { Write-Host 'Run setup first:  npm run setup' -ForegroundColor Red; exit 1 }

New-Item -ItemType Directory -Force -Path (Join-Path $Root 'logs') | Out-Null
$log = Join-Path $Root 'logs\server.log'
$nodeDir = Split-Path $node

# A small launcher so the task gets the right PATH (ffmpeg, node) and a log file.
$launcher = Join-Path $Root 'scripts\run-service.cmd'
@"
@echo off
cd /d "$Root"
set "PATH=$nodeDir;%PATH%"
set NODE_ENV=production
"$npm" start >> "$log" 2>&1
"@ | Set-Content -Encoding ASCII -Path $launcher

$action = New-ScheduledTaskAction -Execute 'cmd.exe' -Argument "/c `"$launcher`"" -WorkingDirectory $Root
$trigger = New-ScheduledTaskTrigger -AtStartup
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable `
  -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew
$runAs = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest

Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings -Principal $runAs `
  -Description 'Mirai suite servers (Account, Tsunami, Mail, Minami Cloud, Photos, Calendar, Contacts)' | Out-Null

# Firewall: read the ports actually configured in the .env files.
function Get-EnvValue($file, $key, $default) {
  if (Test-Path $file) {
    $line = Get-Content $file | Where-Object { $_ -match "^$key=" } | Select-Object -First 1
    if ($line) { return ($line -split '=', 2)[1].Trim() }
  }
  return $default
}
$mailEnv = Join-Path $Root 'mail\server\.env'
$cloudEnv = Join-Path $Root 'cloud\server\.env'
$calEnv = Join-Path $Root 'calendar\server\.env'
$ports = @(
  @{ Name = 'Mirai Web (Accounts, Tsunami, Mail, Cloud, Photos, Calendar, Contacts)'; Ports = @(
      (Get-EnvValue (Join-Path $Root 'accounts\.env') 'PORT' 4000),
      (Get-EnvValue (Join-Path $Root 'tsunami\server\.env') 'PORT' 4100),
      (Get-EnvValue $mailEnv 'PORT' 4200),
      (Get-EnvValue $cloudEnv 'PORT' 4300), (Get-EnvValue $cloudEnv 'PHOTOS_PORT' 4400),
      (Get-EnvValue $calEnv 'PORT' 4500), (Get-EnvValue $calEnv 'CONTACTS_PORT' 4600),
      (Get-EnvValue (Join-Path $Root '..\hikari\server\.env') 'PORT' 4700)) },
  @{ Name = 'Mirai RTMP (OBS)'; Ports = @(1935) },
  @{ Name = 'Mirai Mail (SMTP, IMAP)'; Ports = @(
      (Get-EnvValue $mailEnv 'SMTP_PORT' 2525), (Get-EnvValue $mailEnv 'SUBMISSION_PORT' 2587), (Get-EnvValue $mailEnv 'SUBMISSIONS_PORT' 1465),
      (Get-EnvValue $mailEnv 'IMAP_PORT' 1143), (Get-EnvValue $mailEnv 'IMAPS_PORT' 1993)) }
)
Get-NetFirewallRule -DisplayName 'Mirai *', 'Minami *', 'HyRain *' -ErrorAction SilentlyContinue | Remove-NetFirewallRule
foreach ($p in $ports) {
  New-NetFirewallRule -DisplayName $p.Name -Direction Inbound -Protocol TCP -LocalPort ($p.Ports | ForEach-Object { [int]$_ }) -Action Allow -Profile Any | Out-Null
}
# Hikari's bigger calls (its SFU): media on RTC_MIN_PORT-RTC_MAX_PORT, UDP and TCP.
$hkEnv = Join-Path $Root '..\hikari\server\.env'
if (Test-Path $hkEnv) {
  $rtc = "$(Get-EnvValue $hkEnv 'RTC_MIN_PORT' 40000)-$(Get-EnvValue $hkEnv 'RTC_MAX_PORT' 40100)"
  foreach ($proto in 'UDP', 'TCP') { New-NetFirewallRule -DisplayName "Mirai Hikari calls ($proto)" -Direction Inbound -Protocol $proto -LocalPort $rtc -Action Allow -Profile Any | Out-Null }
}

Unregister-ScheduledTask -TaskName $BackupTask -Confirm:$false -ErrorAction SilentlyContinue
if (-not $NoBackup) {
  $backupLog = Join-Path $Root 'logs\backup.log'
  $bAction = New-ScheduledTaskAction -Execute 'cmd.exe' -Argument "/c `"`"$node`" scripts\backup.mjs --quiet >> `"$backupLog`" 2>&1`"" -WorkingDirectory $Root
  $bTrigger = New-ScheduledTaskTrigger -Daily -At '03:30'
  $bSettings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Hours 6)
  Register-ScheduledTask -TaskName $BackupTask -Action $bAction -Trigger $bTrigger -Settings $bSettings -Principal $runAs `
    -Description 'Daily backup of the Mirai suite (npm run backup)' | Out-Null
}

# HTTPS: setup writes .\Caddyfile when the suite has https:// URLs (npm run setup -- --domain example.com).
Stop-ScheduledTask -TaskName $CaddyTask -ErrorAction SilentlyContinue
Unregister-ScheduledTask -TaskName $CaddyTask -Confirm:$false -ErrorAction SilentlyContinue
$caddyMsg = $null
$caddyFile = Join-Path $Root 'Caddyfile'
if (Test-Path $caddyFile) {
  $caddy = (Get-Command caddy -ErrorAction SilentlyContinue).Source
  if ($caddy) {
    $cAction = New-ScheduledTaskAction -Execute $caddy -Argument "run --config `"$caddyFile`" --adapter caddyfile" -WorkingDirectory $Root
    Register-ScheduledTask -TaskName $CaddyTask -Action $cAction -Trigger (New-ScheduledTaskTrigger -AtStartup) -Settings $settings -Principal $runAs `
      -Description 'HTTPS reverse proxy for the Mirai suite (Caddy)' | Out-Null
    New-NetFirewallRule -DisplayName 'Mirai HTTPS (Caddy)' -Direction Inbound -Protocol TCP -LocalPort 80, 443 -Action Allow -Profile Any | Out-Null
    Start-ScheduledTask -TaskName $CaddyTask
    $caddyMsg = "  HTTPS:    Caddy is running (task '$CaddyTask', config $caddyFile); certificates are automatic"
  } else {
    $caddyMsg = '  HTTPS:    install Caddy (winget install CaddyServer.Caddy), open a new PowerShell, and run this installer again'
  }
}

Start-ScheduledTask -TaskName $TaskName
Write-Host ''
Write-Host 'Installed. The servers are starting now and will start automatically at boot.' -ForegroundColor Green
Write-Host "  Logs:     $log"
Write-Host "  Stop:     Stop-ScheduledTask -TaskName '$TaskName'   (then: taskkill /f /im node.exe if needed)"
Write-Host "  Start:    Start-ScheduledTask -TaskName '$TaskName'"
if ($caddyMsg) { Write-Host $caddyMsg }
if (-not $NoBackup) { Write-Host "  Backups:  daily at 03:30 into $Root\backups (change in backup.json); run now: Start-ScheduledTask -TaskName '$BackupTask'" }
Write-Host "  Remove:   powershell -ExecutionPolicy Bypass -File .\scripts\install-service-windows.ps1 -Remove"
