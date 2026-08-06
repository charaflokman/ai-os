import { test } from "node:test";
import { strict as assert } from "node:assert";
import * as fs from "node:fs";
import * as path from "node:path";

test("Website Layout & Files Structural Integrity Assertions", () => {
  const websiteDir = path.resolve("website");
  const htmlPath = path.join(websiteDir, "index.html");
  const cssPath = path.join(websiteDir, "styles.css");
  const jsPath = path.join(websiteDir, "app.js");
  const jsonPath = path.join(websiteDir, "releases.json");

  // Assert vital static assets exist on disk
  assert.ok(fs.existsSync(htmlPath), "index.html must exist.");
  assert.ok(fs.existsSync(cssPath), "styles.css must exist.");
  assert.ok(fs.existsSync(jsPath), "app.js must exist.");
  assert.ok(fs.existsSync(jsonPath), "releases.json must exist.");

  const htmlContent = fs.readFileSync(htmlPath, "utf8");
  const cssContent = fs.readFileSync(cssPath, "utf8");
  const jsContent = fs.readFileSync(jsPath, "utf8");
  const jsonContent = JSON.parse(fs.readFileSync(jsonPath, "utf8"));

  // Check script and style connections are wired cleanly
  assert.ok(htmlContent.includes('href="styles.css"'), "index.html must correctly load styles.css");
  assert.ok(htmlContent.includes('src="app.js"'), "index.html must correctly load app.js");

  // Verify presence of all 8 mandatory JARVIS modes inside index.html triggers
  const expectedModes = ["GENERAL", "AUTOMATION", "DEVELOPMENT", "RESEARCH", "COMMUNICATION", "FILES", "SYSTEM", "PROJECT"];
  for (const mode of expectedModes) {
    assert.ok(htmlContent.includes(`data-mode-id="${mode}"`), `index.html triggers must carry data-mode-id="${mode}"`);
    assert.ok(jsContent.includes(`${mode}:`), `app.js catalog must carry properties for "${mode}"`);
  }

  // Assert GitHub core project references exist
  assert.ok(htmlContent.includes("https://github.com/charaflokman/ai-os"), "index.html must refer to the correct GitHub repo.");

  // Check releases config details are structured cleanly
  assert.strictEqual(jsonContent.version, "0.1.0", "releases.json version must match core engine v0.1.0");
  assert.ok(jsonContent.targets.win32_x64, "releases.json must contain win32_x64 target configurations");
});
