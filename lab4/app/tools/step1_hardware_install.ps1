# Lab 4 (AI systems), step 1: collect hardware info, install Ollama (winget) and the openai package.
# Everything is written to the "out" folder next to this script.
$ErrorActionPreference = "Continue"
$ProgressPreference = "SilentlyContinue"
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$out = Join-Path $here "out"
New-Item -ItemType Directory -Force -Path $out | Out-Null
Start-Transcript -Path (Join-Path $out "step1_log.txt") -Force | Out-Null

function Section($t) { Write-Host ""; Write-Host "==== $t ====" -ForegroundColor Cyan }

Section "Hardware"
$cs  = Get-CimInstance Win32_ComputerSystem
$cpu = Get-CimInstance Win32_Processor
$os  = Get-CimInstance Win32_OperatingSystem
$mem = Get-CimInstance Win32_PhysicalMemory
$arr = Get-CimInstance Win32_PhysicalMemoryArray
$vc  = Get-CimInstance Win32_VideoController
$bat = Get-CimInstance Win32_Battery -ErrorAction SilentlyContinue
$bios = Get-CimInstance Win32_BIOS
$base = Get-CimInstance Win32_BaseBoard
$disk = Get-PSDrive -Name C

$vram = @()
Get-ChildItem "HKLM:\SYSTEM\ControlSet001\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}" -ErrorAction SilentlyContinue |
  Where-Object { $_.PSChildName -match '^\d{4}$' } | ForEach-Object {
    $p = Get-ItemProperty $_.PSPath -ErrorAction SilentlyContinue
    if ($p.DriverDesc) {
      $vram += [pscustomobject]@{ DriverDesc = $p.DriverDesc; qwMemorySize = $p.'HardwareInformation.qwMemorySize'; MemorySize = $p.'HardwareInformation.MemorySize' }
    }
  }

$smi = $null; $smiQ = $null
$smiPath = (Get-Command nvidia-smi -ErrorAction SilentlyContinue).Source
if (-not $smiPath -and (Test-Path "$env:SystemRoot\System32\nvidia-smi.exe")) { $smiPath = "$env:SystemRoot\System32\nvidia-smi.exe" }
if ($smiPath) {
  $smi = & $smiPath '--query-gpu=name,memory.total,memory.used,driver_version,clocks.max.memory,clocks.max.graphics,pcie.link.gen.max,pcie.link.width.max,power.limit' '--format=csv' 2>&1 | Out-String
  $smiQ = & $smiPath -q 2>&1 | Out-String
  $smiQ | Set-Content -Encoding UTF8 (Join-Path $out "nvidia_smi_q.txt")
}

$info = [ordered]@{
  collected_at = (Get-Date).ToString("s")
  computer = [ordered]@{ Manufacturer = $cs.Manufacturer; Model = $cs.Model; SystemSKU = $cs.SystemSKUNumber; BaseBoard = "$($base.Manufacturer) $($base.Product)"; BIOS = $bios.SMBIOSBIOSVersion; TotalPhysicalMemoryBytes = $cs.TotalPhysicalMemory }
  os = [ordered]@{ Caption = $os.Caption; Version = $os.Version; Build = $os.BuildNumber }
  cpu = @($cpu | ForEach-Object { [ordered]@{ Name = $_.Name.Trim(); Cores = $_.NumberOfCores; Threads = $_.NumberOfLogicalProcessors; MaxClockMHz = $_.MaxClockSpeed; L2KB = $_.L2CacheSize; L3KB = $_.L3CacheSize } })
  memory_modules = @($mem | ForEach-Object { [ordered]@{ Bank = $_.BankLabel; Slot = $_.DeviceLocator; CapacityBytes = $_.Capacity; SpeedMTs = $_.Speed; ConfiguredMTs = $_.ConfiguredClockSpeed; SMBIOSMemoryType = $_.SMBIOSMemoryType; FormFactor = $_.FormFactor; DataWidth = $_.DataWidth; Manufacturer = "$($_.Manufacturer)".Trim(); PartNumber = "$($_.PartNumber)".Trim() } })
  memory_slots_total = ($arr | Measure-Object -Property MemoryDevices -Sum).Sum
  video_controllers = @($vc | ForEach-Object { [ordered]@{ Name = $_.Name; AdapterRAM = $_.AdapterRAM; DriverVersion = $_.DriverVersion; PNPDeviceID = $_.PNPDeviceID } })
  vram_registry = $vram
  nvidia_smi = $smi
  battery = @($bat | ForEach-Object { [ordered]@{ Name = $_.Name; BatteryStatus = $_.BatteryStatus; Charge = $_.EstimatedChargeRemaining } })
  disk_C_free_GB = [math]::Round($disk.Free / 1GB, 1)
}
$info | ConvertTo-Json -Depth 6 | Set-Content -Encoding UTF8 (Join-Path $out "hardware.json")
$info | ConvertTo-Json -Depth 6 | Write-Host
if ($smi) { Write-Host $smi }

Section "Python"
$pyKind = $null
if (Get-Command py -ErrorAction SilentlyContinue) { $v = & py -3 --version 2>&1; if ("$v" -match "Python 3") { $pyKind = "py"; Write-Host "py -3 -> $v" } }
if (-not $pyKind -and (Get-Command python -ErrorAction SilentlyContinue)) { $v = & python --version 2>&1; if ("$v" -match "Python 3") { $pyKind = "python"; Write-Host "python -> $v" } }
$check = "import sys, openai; print(sys.executable); print('python', sys.version.split()[0], 'openai', openai.__version__)"
if ($pyKind -eq "py") {
  & py -3 -m pip install --user --upgrade --disable-pip-version-check openai 2>&1 | Select-Object -Last 3 | Write-Host
  $res = & py -3 -c $check 2>&1 | Out-String
} elseif ($pyKind -eq "python") {
  & python -m pip install --user --upgrade --disable-pip-version-check openai 2>&1 | Select-Object -Last 3 | Write-Host
  $res = & python -c $check 2>&1 | Out-String
} else {
  $res = "Python 3 not found"
}
Write-Host $res
"$pyKind`r`n$res" | Set-Content -Encoding UTF8 (Join-Path $out "python.txt")

Section "Ollama"
$ollamaExe = "$env:LOCALAPPDATA\Programs\Ollama\ollama.exe"
if (-not (Test-Path $ollamaExe)) {
  $c = Get-Command ollama -ErrorAction SilentlyContinue
  if ($c) { $ollamaExe = $c.Source }
}
if (-not (Test-Path $ollamaExe)) {
  Write-Host "Installing Ollama with winget..."
  winget install -e --id Ollama.Ollama --accept-package-agreements --accept-source-agreements --disable-interactivity 2>&1 | Select-Object -Last 5 | Write-Host
  if (-not (Test-Path $ollamaExe)) {
    Write-Host "winget did not install Ollama, downloading the official installer from ollama.com..."
    $setup = Join-Path $env:TEMP "OllamaSetup.exe"
    Invoke-WebRequest -Uri "https://ollama.com/download/OllamaSetup.exe" -OutFile $setup -UseBasicParsing
    Start-Process -FilePath $setup -ArgumentList "/VERYSILENT", "/NORESTART" -Wait
  }
}
if (Test-Path $ollamaExe) {
  & $ollamaExe --version 2>&1 | Write-Host
  $ok = $false
  try { $r = Invoke-RestMethod "http://127.0.0.1:11434/api/version" -TimeoutSec 3; $ok = $true } catch {}
  if (-not $ok) {
    $app = Join-Path (Split-Path $ollamaExe) "ollama app.exe"
    if (Test-Path $app) { Start-Process $app } else { Start-Process $ollamaExe -ArgumentList "serve" -WindowStyle Hidden }
    for ($i = 0; $i -lt 30 -and -not $ok; $i++) { Start-Sleep 1; try { $r = Invoke-RestMethod "http://127.0.0.1:11434/api/version" -TimeoutSec 2; $ok = $true } catch {} }
  }
  if ($ok) { Write-Host "Ollama server version: $($r.version)" -ForegroundColor Green; "ollama $($r.version) at $ollamaExe" | Set-Content (Join-Path $out "ollama.txt") }
  else { Write-Host "Ollama server is not responding" -ForegroundColor Yellow; "installed at $ollamaExe, server not responding" | Set-Content (Join-Path $out "ollama.txt") }
} else {
  Write-Host "Ollama is not installed" -ForegroundColor Red
  "not installed" | Set-Content (Join-Path $out "ollama.txt")
}

Section "Done"
Write-Host "Results are in $out" -ForegroundColor Green
"done" | Set-Content (Join-Path $out "step1_done.txt")
Stop-Transcript | Out-Null
