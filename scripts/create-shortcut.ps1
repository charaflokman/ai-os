$ErrorActionPreference = "Stop"

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$ProjectRoot = Resolve-Path (Join-Path $ScriptDir "..")
$Launcher = Join-Path $ProjectRoot "Start-AI-OS.ps1"

if (-not (Test-Path $Launcher)) {
  Write-Host "لم يتم العثور على ملف التشغيل: $Launcher"
  exit 1
}

$Desktop = [Environment]::GetFolderPath("DesktopDirectory")
$ShortcutPath = Join-Path $Desktop "AI OS.lnk"

Write-Host "سيتم إنشاء اختصار على سطح المكتب:"
Write-Host $ShortcutPath
Write-Host "إذا كنت لا تريد ذلك، أغلق النافذة الآن. للمتابعة اضغط Enter."
Read-Host | Out-Null

$Shell = New-Object -ComObject WScript.Shell
$Shortcut = $Shell.CreateShortcut($ShortcutPath)
$Shortcut.TargetPath = "powershell.exe"
$Shortcut.Arguments = "-NoProfile -ExecutionPolicy Bypass -File `"$Launcher`""
$Shortcut.WorkingDirectory = $ProjectRoot
$Shortcut.IconLocation = "powershell.exe"
$Shortcut.Save()

Write-Host "تم إنشاء الاختصار بنجاح."
