# Lab 4 (AI systems), step 2: benchmark "before" and "after", quality check on 10 emails, then start the app.
# Run from the lab4_local folder (2_zapusk.cmd does that). Results go to lab4_local\out.
param(
  [string]$BeforeModel = "qwen3:4b-instruct-2507-q8_0",
  [string]$AfterModel  = "qwen3:4b-instruct-2507-q4_K_M",
  [string]$BeforeEnv   = "OLLAMA_CONTEXT_LENGTH=4096",
  [string]$AfterEnv    = "OLLAMA_CONTEXT_LENGTH=4096;OLLAMA_NUM_PARALLEL=4;OLLAMA_FLASH_ATTENTION=1;OLLAMA_KV_CACHE_TYPE=q8_0",
  [string]$Reasoning   = "",                 # "none" for hybrid thinking models
  [switch]$SkipMiddle                        # skip the extra run "q4_only" (after-model with before-settings)
)
$ErrorActionPreference = "Continue"
$ProgressPreference = "SilentlyContinue"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$env:PYTHONIOENCODING = "utf-8"
$root  = Split-Path -Parent $MyInvocation.MyCommand.Path      # ...\lab4_local\app\tools
$app   = Split-Path -Parent $root                              # ...\lab4_local\app
$here  = Split-Path -Parent $app                               # ...\lab4_local
$out   = Join-Path $here "out"
New-Item -ItemType Directory -Force -Path $out | Out-Null
Start-Transcript -Path (Join-Path $out "step2_log.txt") -Force | Out-Null
$api = "http://127.0.0.1:11434"

function Section($t) { Write-Host ""; Write-Host "==== $t ====" -ForegroundColor Cyan }
# Python: the "py" launcher if present, otherwise python.exe (full paths, so nothing here can shadow them)
$pyExe = (Get-Command py.exe -ErrorAction SilentlyContinue | Select-Object -First 1).Source
$pyPre = @("-3")
if (-not $pyExe) { $pyExe = (Get-Command python.exe -ErrorAction SilentlyContinue | Select-Object -First 1).Source; $pyPre = @() }
function Invoke-Python { & $pyExe @pyPre @args }

$ollamaExe = "$env:LOCALAPPDATA\Programs\Ollama\ollama.exe"
if (-not (Test-Path $ollamaExe)) { $c = Get-Command ollama -ErrorAction SilentlyContinue; if ($c) { $ollamaExe = $c.Source } }
if (-not (Test-Path $ollamaExe)) { Write-Host "Ollama not found, run 1_zapusk.cmd first" -ForegroundColor Red; Stop-Transcript | Out-Null; exit 1 }
$smi = (Get-Command nvidia-smi -ErrorAction SilentlyContinue).Source
if (-not $smi -and (Test-Path "$env:SystemRoot\System32\nvidia-smi.exe")) { $smi = "$env:SystemRoot\System32\nvidia-smi.exe" }

function Gpu-Used {
  if (-not $smi) { return $null }
  try { return [int](& $smi '--query-gpu=memory.used' '--format=csv,noheader,nounits' | Select-Object -First 1) } catch { return $null }
}

function Stop-Ollama {
  Get-Process -Name "ollama*" -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
  Start-Sleep 3
}

function Start-Ollama([string]$envSpec, [string]$logName) {
  Stop-Ollama
  $names = @("OLLAMA_NUM_PARALLEL", "OLLAMA_FLASH_ATTENTION", "OLLAMA_KV_CACHE_TYPE", "OLLAMA_CONTEXT_LENGTH", "OLLAMA_MAX_LOADED_MODELS", "OLLAMA_KEEP_ALIVE")
  foreach ($n in $names) { Remove-Item "Env:$n" -ErrorAction SilentlyContinue }
  if ($envSpec) {
    foreach ($pair in $envSpec.Split(";")) {
      if ($pair -match "^\s*([A-Z_]+)\s*=\s*(.*)$") { Set-Item "Env:$($Matches[1])" $Matches[2]; Write-Host "  $($Matches[1])=$($Matches[2])" }
    }
  }
  $env:OLLAMA_KEEP_ALIVE = "30m"
  $log = Join-Path $out $logName
  Start-Process -FilePath "cmd.exe" -ArgumentList "/c `"`"$ollamaExe`" serve > `"$log`" 2>&1`"" -WindowStyle Hidden
  $up = $false
  for ($i = 0; $i -lt 60 -and -not $up; $i++) { Start-Sleep 1; try { $v = Invoke-RestMethod "$api/api/version" -TimeoutSec 2; Write-Host "  server $($v.version) is up"; $up = $true } catch {} }
  if (-not $up) { Write-Host "  server did not start, see $log" -ForegroundColor Red; return $false }
  # GPU discovery is logged at start-up; the "vram-based default context" line comes after all devices are listed
  for ($i = 0; $i -lt 30; $i++) {
    if (Select-String -Path $log -Pattern "vram-based default context" -Quiet) { break }
    Start-Sleep 1
  }
  $compute = @(Get-Content $log -ErrorAction SilentlyContinue | Select-String "inference compute|vram-based default context")
  $compute | ForEach-Object { $_.Line } | Out-File -Encoding utf8 (Join-Path $out "gpu_$logName.txt")
  $compute | ForEach-Object { Write-Host "  $($_.Line)" }
  return $true
}

function Measure-Phase([string]$label, [string]$model, [string]$envSpec) {
  Section "$label : $model  [$envSpec]"
  $gpuIdle = Gpu-Used
  if (-not (Start-Ollama $envSpec "ollama_$label.log")) { return }
  & $ollamaExe pull $model
  & $ollamaExe show $model | Out-File -Encoding utf8 (Join-Path $out "model_$label.txt")

  # VRAM sampler in the background while the benchmark runs
  $peakFile = Join-Path $out "vram_$label.txt"
  $job = $null
  if ($smi) {
    $job = Start-Job -ArgumentList $smi, $peakFile -ScriptBlock {
      param($smi, $file)
      $peak = 0
      while ($true) {
        try { $v = [int](& $smi '--query-gpu=memory.used' '--format=csv,noheader,nounits' | Select-Object -First 1) } catch { $v = 0 }
        if ($v -gt $peak) { $peak = $v; "$peak" | Set-Content $file }
        Start-Sleep -Milliseconds 500
      }
    }
  }

  $benchArgs = @((Join-Path $root "bench.py"), "--base-url", "$api/v1", "--model", $model, "--label", $label, "--output", (Join-Path $out "bench_results.csv"))
  if ($Reasoning) { $benchArgs += @("--reasoning-effort", $Reasoning) }
  Invoke-Python @benchArgs 2>&1 | Tee-Object -FilePath (Join-Path $out "bench_$label.txt")

  # what is loaded and where (GPU/CPU), right after the load test
  & $ollamaExe ps 2>&1 | Out-File -Encoding utf8 (Join-Path $out "ollama_ps_$label.txt")
  try { Invoke-RestMethod "$api/api/ps" | ConvertTo-Json -Depth 6 | Out-File -Encoding utf8 (Join-Path $out "api_ps_$label.json") } catch {}
  $ram = (Get-Process -Name "ollama*" -ErrorAction SilentlyContinue | Measure-Object -Property WorkingSet64 -Sum).Sum
  "gpu_idle_MiB=$gpuIdle`r`nollama_processes_RAM_MiB=$([math]::Round($ram / 1MB))" | Out-File -Encoding utf8 (Join-Path $out "memory_$label.txt")

  $qArgs = @((Join-Path $app "eval\quality_eval.py"), "--base-url", "$api/v1", "--model", $model, "--label", $label, "--out-dir", $out)
  if ($Reasoning) { $qArgs += @("--reasoning-effort", $Reasoning) }
  Invoke-Python @qArgs 2>&1 | Tee-Object -FilePath (Join-Path $out "quality_$label.txt")

  if ($job) { Stop-Job $job; Remove-Job $job }
  Write-Host "  peak VRAM (MiB): $(Get-Content $peakFile -ErrorAction SilentlyContinue), idle before start: $gpuIdle"
}

Section "Versions"
& $ollamaExe --version
Invoke-Python -c "import sys, openai; print(sys.version.split()[0], 'openai', openai.__version__)"

Section "GPU"
if ($smi) { & $smi 2>&1 | Out-File -Encoding utf8 (Join-Path $out "nvidia_smi.txt"); Get-Content (Join-Path $out "nvidia_smi.txt") | Select-Object -First 20 | Write-Host }
if (-not (Start-Ollama "" "ollama_gpucheck.log")) { Stop-Transcript | Out-Null; exit 1 }
if (-not (Select-String -Path (Join-Path $out "ollama_gpucheck.log") -Pattern "inference compute.*(CUDA|NVIDIA)" -Quiet)) {
  Write-Host ""
  Write-Host "Ollama does not see the NVIDIA GPU. Restart the laptop (or enable the GPU) and run 2_zapusk.cmd again." -ForegroundColor Red
  "NO_GPU" | Set-Content (Join-Path $out "step2_no_gpu.txt")
  Stop-Transcript | Out-Null
  exit 2
}
Remove-Item (Join-Path $out "step2_no_gpu.txt") -ErrorAction SilentlyContinue

if (Test-Path (Join-Path $out "bench_results.csv")) { Rename-Item (Join-Path $out "bench_results.csv") ("bench_results_old_" + (Get-Date -Format "HHmmss") + ".csv") }

Measure-Phase "before" $BeforeModel $BeforeEnv
if (-not $SkipMiddle) { Measure-Phase "q4_only" $AfterModel $BeforeEnv }
Measure-Phase "after"  $AfterModel  $AfterEnv

Section "App"
# Ollama stays running with the "after" settings; start a local web server for the app
Get-CimInstance Win32_Process -Filter "Name like 'py%.exe'" | Where-Object { $_.CommandLine -match "http.server 8000" } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
$pyArgs = (@($pyPre) + @("-m", "http.server", "8000", "--bind", "127.0.0.1")) -join " "
Start-Process -FilePath $pyExe -ArgumentList $pyArgs -WorkingDirectory $app -WindowStyle Hidden
Start-Sleep 2
try { Invoke-WebRequest "http://127.0.0.1:8000/" -UseBasicParsing -TimeoutSec 5 | Out-Null; Write-Host "App: http://127.0.0.1:8000/" -ForegroundColor Green } catch { Write-Host "App server did not start" -ForegroundColor Yellow }
"done" | Set-Content (Join-Path $out "step2_done.txt")
Section "Done"
Stop-Transcript | Out-Null
