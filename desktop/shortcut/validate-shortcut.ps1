# AI OS — validate a Windows Desktop shortcut created by create-shortcut.ps1.
#
# Real validation via COM (WScript.Shell): the .lnk must parse, the target
# must be the packaged executable (not node/npm/powershell/cmd), the icon
# location must resolve, the working directory must exist, and no
# development-only command may be referenced.
#
# Usage:
#   powershell -ExecutionPolicy Bypass -File desktop/shortcut/validate-shortcut.ps1
#       -ShortcutPath "C:\Users\...\Desktop\AI OS.lnk"
#       -ExpectedExeName "AI-OS-Desktop.exe"
#
# Prints VALID_* lines and exits 0 on success, 1 on any failure.

param(
    [Parameter(Mandatory = $true)]
    [string]$ShortcutPath,
    [string]$ExpectedExeName = "AI-OS-Desktop.exe"
)

$ErrorActionPreference = "Stop"
$failures = 0

function Fail([string]$message) {
    $script:failures += 1
    Write-Output "FAIL $message"
}

if (-not (Test-Path -LiteralPath $ShortcutPath)) {
    Write-Output "FAIL shortcut file does not exist: $ShortcutPath"
    exit 1
}
if ([System.IO.Path]::GetExtension($ShortcutPath) -ne ".lnk") {
    Fail "shortcut must have a .lnk extension"
}

$shell = New-Object -ComObject WScript.Shell
$shortcut = $shell.CreateShortcut($ShortcutPath)

$target = $shortcut.TargetPath
if (-not $target) { Fail "target path is empty" }
else {
    if ([System.IO.Path]::GetFileName($target) -ne $ExpectedExeName) {
        Fail "target must be $ExpectedExeName (got: $target)"
    }
    if (-not (Test-Path -LiteralPath $target)) { Fail "target executable does not exist: $target" }
    foreach ($bad in @("node", "npm", "powershell", "pwsh", "cmd", "electron", "wscript", "cscript")) {
        if ($target -match "(^|[\\/])$bad\.exe$") { Fail "target must not be a development shell ($bad): $target" }
    }
}

$args = $shortcut.Arguments
if ($args -and $args -match "smoke|--test|node|npm|install") {
    Fail "shortcut must not carry development arguments (got: $args)"
}

$workdir = $shortcut.WorkingDirectory
if ($workdir -and -not (Test-Path -LiteralPath $workdir)) { Fail "working directory does not exist: $workdir" }

$icon = $shortcut.IconLocation
if ($icon) {
    $iconPath = ($icon -replace ",\s*\d+\s*$", "").Trim()
    if (-not $iconPath) {
        Fail "shortcut has no icon location"
    } elseif (-not (Test-Path -LiteralPath $iconPath)) {
        Fail "icon location does not exist: $iconPath"
    }
} else {
    Fail "shortcut has no icon location"
}

$name = [System.IO.Path]::GetFileNameWithoutExtension($ShortcutPath)
if ($name -ne "AI OS") { Fail "shortcut name must be 'AI OS' (got: $name)" }

[System.Runtime.Interopservices.Marshal]::ReleaseComObject($shell) | Out-Null

if ($failures -gt 0) {
    Write-Output "SHORTCUT_INVALID ($failures failure(s))"
    exit 1
}
Write-Output "SHORTCUT_VALID $ShortcutPath -> $target"
