# AI OS — create a Windows Desktop shortcut for the packaged application.
#
# Usage:
#   powershell -ExecutionPolicy Bypass -File desktop/shortcut/create-shortcut.ps1
#       -TargetPath "C:\path\AI-OS-Desktop-win32-x64\AI-OS-Desktop.exe"
#       [-IconLocation "C:\path\icon.ico|exe"]
#       [-WorkingDirectory "C:\path\AI-OS-Desktop-win32-x64"]
#       [-Name "AI OS"]
#       [-DesktopPath "C:\Users\...\Desktop"]   (defaults to the real Desktop,
#                                                resolved for the current user)
#
# No admin rights required; the Desktop path is resolved, never hardcoded;
# paths containing spaces are supported (COM handles them natively).

param(
    [Parameter(Mandatory = $true)]
    [string]$TargetPath,
    [string]$IconLocation = "",
    [string]$WorkingDirectory = "",
    [string]$Name = "AI OS",
    [string]$DesktopPath = ""
)

$ErrorActionPreference = "Stop"

if (-not $DesktopPath) {
    $DesktopPath = [Environment]::GetFolderPath("Desktop")
}
if (-not (Test-Path -LiteralPath $DesktopPath)) {
    throw "Desktop directory not found: $DesktopPath"
}
if (-not (Test-Path -LiteralPath $TargetPath)) {
    throw "Target executable not found: $TargetPath"
}
if ($IconLocation -and -not (Test-Path -LiteralPath $IconLocation)) {
    throw "Icon location not found: $IconLocation"
}

$shortcutPath = Join-Path $DesktopPath "$Name.lnk"
$shell = New-Object -ComObject WScript.Shell
$shortcut = $shell.CreateShortcut($shortcutPath)
$shortcut.TargetPath = $TargetPath
$shortcut.WorkingDirectory = $WorkingDirectory
if ($IconLocation) { $shortcut.IconLocation = "$IconLocation,0" }
$shortcut.WindowStyle = 1
$shortcut.Description = "AI OS Desktop"
$shortcut.Save()
[System.Runtime.Interopservices.Marshal]::ReleaseComObject($shell) | Out-Null

Write-Output "SHORTCUT_CREATED $shortcutPath"
Write-Output "SHORTCUT_TARGET $TargetPath"
Write-Output "SHORTCUT_ICON $IconLocation"
Write-Output "SHORTCUT_WORKDIR $WorkingDirectory"
