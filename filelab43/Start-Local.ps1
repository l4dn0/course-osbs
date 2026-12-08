# Run in PowerShell on the Windows computer hosting Ubuntu WSL.
$ErrorActionPreference = 'Stop'
try {
    $health = Invoke-RestMethod -Uri 'http://127.0.0.1/api/health' -TimeoutSec 2
} catch { $health = $null }
if ($health.topic -ne '43') {
    # A running systemd service alone does not keep a WSL distribution alive.
    Start-Process -FilePath 'wsl.exe' -ArgumentList @('-d', 'Ubuntu', '--exec', 'sleep', 'infinity') -WindowStyle Hidden
    for ($attempt = 0; $attempt -lt 120; $attempt++) {
        try {
            $health = Invoke-RestMethod -Uri 'http://127.0.0.1/api/health' -TimeoutSec 2
            if ($health.topic -eq '43') { break }
        } catch { }
        Start-Sleep -Seconds 1
    }
}
if ($health.topic -ne '43') { throw 'WSL service did not become ready. Check Ubuntu and systemctl status filelab-api filelab-worker nginx.' }
Write-Host 'Filelab43 is available: http://127.0.0.1/'
Write-Host 'Ubuntu WSL remains running in the background. Stop explicitly with: wsl --terminate Ubuntu'
