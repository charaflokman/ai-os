/**
 * AI OS Desktop — Windows shortcut regression tests (headless, COM-based).
 *
 * Creates real .lnk files through the same scripts used in production
 * (desktop/shortcut/*.ps1) and validates them through the same validator,
 * including a target path containing spaces. Hermetic: all artifacts live
 * under a temp dir, never the user's real Desktop.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdir, writeFile, rm } from "node:fs/promises";

const exec = promisify(execFile);
const ROOT = join(tmpdir(), `aios_shortcut_${Date.now().toString(36)}`);
const CREATE = join(process.cwd(), "desktop", "shortcut", "create-shortcut.ps1");
const VALIDATE = join(process.cwd(), "desktop", "shortcut", "validate-shortcut.ps1");

async function ps(file: string, args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  try {
    const { stdout, stderr } = await exec("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", file, ...args], { cwd: process.cwd() });
    return { code: 0, stdout, stderr };
  } catch (error) {
    const e = error as { code?: number; stdout?: string; stderr?: string };
    return { code: e.code ?? 1, stdout: e.stdout ?? "", stderr: e.stderr ?? "" };
  }
}

describe("desktop shortcut — creation and validation", () => {
  it("creates a valid .lnk for a target path containing spaces", async () => {
    const appDir = join(ROOT, "AI OS Test Dir");
    await mkdir(appDir, { recursive: true });
    const exe = join(appDir, "AI-OS-Desktop.exe");
    await writeFile(exe, "dummy");
    const icon = join(appDir, "ai-os.ico");
    await writeFile(icon, "dummy-ico");
    const desktop = join(ROOT, "Desktop");
    await mkdir(desktop, { recursive: true });

    const created = await ps(CREATE, ["-TargetPath", exe, "-IconLocation", icon, "-WorkingDirectory", appDir, "-Name", "AI OS", "-DesktopPath", desktop]);
    assert.equal(created.code, 0, created.stderr || created.stdout);
    assert.match(created.stdout, /SHORTCUT_CREATED/);

    const lnk = join(desktop, "AI OS.lnk");
    const validated = await ps(VALIDATE, ["-ShortcutPath", lnk, "-ExpectedExeName", "AI-OS-Desktop.exe"]);
    assert.equal(validated.code, 0, validated.stdout || validated.stderr);
    assert.match(validated.stdout, /SHORTCUT_VALID/);
  });

  it("rejects a shortcut whose target is a development shell (node.exe)", async () => {
    const desktop = join(ROOT, "Desktop2");
    await mkdir(desktop, { recursive: true });
    const exe = join(ROOT, "node.exe");
    await writeFile(exe, "dummy");
    await ps(CREATE, ["-TargetPath", exe, "-Name", "AI OS", "-DesktopPath", desktop]);
    const validated = await ps(VALIDATE, ["-ShortcutPath", join(desktop, "AI OS.lnk")]);
    assert.equal(validated.code, 1);
    assert.match(validated.stdout, /FAIL target/);
  });

  it("refuses to create a shortcut whose target executable is missing", async () => {
    const desktop = join(ROOT, "Desktop3");
    await mkdir(desktop, { recursive: true });
    const created = await ps(CREATE, ["-TargetPath", join(ROOT, "Does Not Exist Dir", "AI-OS-Desktop.exe"), "-Name", "AI OS", "-DesktopPath", desktop]);
    assert.equal(created.code, 1, "creation must refuse a missing target");
    assert.match(created.stdout + created.stderr, /Target executable not found/);
  });

  it("rejects a shortcut carrying development arguments", async () => {
    const appDir = join(ROOT, "App");
    await mkdir(appDir, { recursive: true });
    const exe = join(appDir, "AI-OS-Desktop.exe");
    await writeFile(exe, "dummy");
    const icon = join(appDir, "ai-os.ico");
    await writeFile(icon, "dummy-ico");
    const desktop = join(ROOT, "Desktop4");
    await mkdir(desktop, { recursive: true });
    await ps(CREATE, ["-TargetPath", exe, "-IconLocation", icon, "-WorkingDirectory", appDir, "-Name", "AI OS", "-DesktopPath", desktop]);
    const lnk = join(desktop, "AI OS.lnk");
    const shell = "powershell";
    const tamper = join(ROOT, "tamper.ps1");
    await writeFile(tamper, `$s = (New-Object -ComObject WScript.Shell).CreateShortcut("${lnk}"); $s.Arguments = "--smoke"; $s.Save()`);
    await ps(tamper, []);
    void shell;
    const validated = await ps(VALIDATE, ["-ShortcutPath", lnk]);
    assert.equal(validated.code, 1);
    assert.match(validated.stdout, /FAIL shortcut must not carry development arguments/);
  });

  it("refuses to create a shortcut with a missing icon location", async () => {
    const desktop = join(ROOT, "Desktop5");
    await mkdir(desktop, { recursive: true });
    const exe = join(ROOT, "AI-OS-Desktop.exe");
    await writeFile(exe, "dummy");
    const created = await ps(CREATE, ["-TargetPath", exe, "-IconLocation", join(ROOT, "missing-icon.ico"), "-Name", "AI OS", "-DesktopPath", desktop]);
    assert.equal(created.code, 1, "creation must refuse a missing icon");
    assert.match(created.stdout + created.stderr, /Icon location not found/);
  });

  it("rejects a shortcut that is not named AI OS", async () => {
    const desktop = join(ROOT, "Desktop6");
    await mkdir(desktop, { recursive: true });
    const exe = join(ROOT, "AI-OS-Desktop.exe");
    await writeFile(exe, "dummy");
    await ps(CREATE, ["-TargetPath", exe, "-Name", "Wrong Name", "-DesktopPath", desktop]);
    const validated = await ps(VALIDATE, ["-ShortcutPath", join(desktop, "Wrong Name.lnk")]);
    assert.equal(validated.code, 1);
    assert.match(validated.stdout, /FAIL shortcut name/);
  });
});
