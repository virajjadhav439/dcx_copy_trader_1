$maxRamMB = 1000
$logPath = "C:\Projects\DCX-Copy-Trader-1\logs\watchdog.log"
$restartNeeded = $false
$reason = ""

try {
    $res = Invoke-RestMethod -Uri "http://localhost:4000/api/status" -TimeoutSec 5
    if (-not $res.state.telegramConnected -or -not $res.state.mongoConnected) {
        $restartNeeded = $true
        $reason = "health_check_false (tg=$($res.state.telegramConnected), mongo=$($res.state.mongoConnected))"
    }
} catch {
    $restartNeeded = $true
    $reason = "status_timeout_or_error"
}

$node = Get-Process node -ErrorAction SilentlyContinue | Sort-Object WorkingSet64 -Descending | Select-Object -First 1
if (-not $node) {
    $restartNeeded = $true
    $reason = if ($reason) { "$reason;no_node" } else { "no_node" }
} else {
    $ramMB = [math]::Round($node.WorkingSet64 / 1MB, 1)
    if ($ramMB -gt $maxRamMB) {
        $restartNeeded = $true
        $reason = if ($reason) { "$reason;ram_${ramMB}MB" } else { "ram_${ramMB}MB" }
    }
}

if ($restartNeeded) {
    $ts = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ")
    Add-Content -Path $logPath -Value "[$ts] RESTART reason=$reason"
    Get-Process node -ErrorAction SilentlyContinue | Stop-Process -Force
    Stop-ScheduledTask -TaskName "DCX-Copy-Trader-1" -ErrorAction SilentlyContinue
    Start-Sleep -Seconds 3
    Start-ScheduledTask -TaskName "DCX-Copy-Trader-1"
}
