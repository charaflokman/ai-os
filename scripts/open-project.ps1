$ErrorActionPreference = "Stop"

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$ProjectRoot = Resolve-Path (Join-Path $ScriptDir "..")

if (Get-Command code -ErrorAction SilentlyContinue) {
  Write-Host "سيتم فتح المشروع في VS Code..."
  code $ProjectRoot
} else {
  Write-Host "لم يتم العثور على VS Code من خلال الأمر code."
  Write-Host "يمكنك فتح المجلد يدويا أو تفعيل أمر code من VS Code."
}
