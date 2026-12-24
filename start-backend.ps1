$logDir = "C:\Projects\DCX-Copy-Trader-1\logs"
$stamp = Get-Date -Format "yyyy-MM-dd"
$logFile = Join-Path $logDir "backend-$stamp.log"

# Keep logs from the last 14 days
Get-ChildItem $logDir -Filter "backend-*.log" | Where-Object { $_.LastWriteTime -lt (Get-Date).AddDays(-14) } | Remove-Item -Force

Set-Location "C:\Projects\DCX-Copy-Trader-1\apps\backend"
node src\server.js *>&1 | Tee-Object -FilePath $logFile -Append
