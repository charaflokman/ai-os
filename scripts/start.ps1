$ErrorActionPreference = "Stop"

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$ProjectRoot = Resolve-Path (Join-Path $ScriptDir "..")
Set-Location $ProjectRoot

Write-Host "AI OS"
Write-Host "----------------------------"

function Pass($name) {
  Write-Host "[OK] $name"
}

function Fail($name, $message) {
  Write-Host "[FAIL] $name"
  Write-Host $message
  exit 1
}

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Fail "Node.js" "Node.js غير موجود. يرجى تثبيت Node.js ثم إعادة المحاولة."
}
Pass "Node.js"

if (-not (Get-Command npm -ErrorAction SilentlyContinue)) {
  Fail "npm" "npm غير موجود. يرجى تثبيت Node.js مع npm ثم إعادة المحاولة."
}
Pass "npm"

$requiredFiles = @("package.json", "src\cli\index.ts", ".env.example", ".gitignore")
foreach ($file in $requiredFiles) {
  if (-not (Test-Path (Join-Path $ProjectRoot $file))) {
    Fail "Project files" "الملف المطلوب غير موجود: $file"
  }
}
Pass "Project files"

if (-not (Test-Path (Join-Path $ProjectRoot "private"))) {
  New-Item -ItemType Directory -Path (Join-Path $ProjectRoot "private") | Out-Null
}
if (-not (Test-Path (Join-Path $ProjectRoot "workspace"))) {
  New-Item -ItemType Directory -Path (Join-Path $ProjectRoot "workspace") | Out-Null
}
Pass "Local directories"

node src/cli/index.ts doctor
if ($LASTEXITCODE -ne 0) {
  Fail "Security checks" "فشل فحص البيئة. أصلح الرسائل أعلاه ثم أعد المحاولة."
}
Pass "Security checks"

Write-Host ""
Write-Host "Starting AI OS..."
node src/cli/index.ts start
