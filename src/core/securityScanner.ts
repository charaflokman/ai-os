import { readFile, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { redactSecrets } from "./tracing.ts";

export interface ScanFinding {
  filePath: string;
  lineNumber: number;
  pattern: string;
  severity: "low" | "medium" | "high";
  snippet: string;
}

const IGNORE_DIRS = new Set(["node_modules", ".git", "workspace", "private", ".research"]);

const SCAN_PATTERNS: { pattern: RegExp; severity: "low" | "medium" | "high"; name: string }[] = [
  { pattern: /sk-[A-Za-z0-9_-]{20,}/g, severity: "high", name: "OpenAI-format API key" },
  { pattern: /AIza[0-9A-Za-z_-]{20,}/g, severity: "high", name: "Gemini API key" },
  { pattern: /-----BEGIN (?:RSA |OPENSSH |EC |)PRIVATE KEY-----/g, severity: "high", name: "Private key" },
  { pattern: /ghp_[A-Za-z0-9_-]{20,}/g, severity: "high", name: "GitHub personal access token" },
  { pattern: /gho_[A-Za-z0-9_-]{20,}/g, severity: "high", name: "GitHub OAuth token" },
  { pattern: /xox[baprs]-[A-Za-z0-9_-]{10,}/g, severity: "high", name: "Slack token" },
  { pattern: /AKIA[0-9A-Z]{16}/g, severity: "high", name: "AWS access key" },
  { pattern: /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, severity: "high", name: "JWT token" },
  { pattern: /(?:api[_-]?key|apikey|api_key)["'\s:=]+['"][A-Za-z0-9._~+/=-]{8,}['"]/gi, severity: "high", name: "API key assignment" },
  { pattern: /(?:password|passwd|pwd)["'\s:=]+['"][^'"]{6,}['"]/gi, severity: "high", name: "Password assignment" },
  { pattern: /(?<!\.)(?:token|secret|auth)["'\s:=]+['"][A-Za-z0-9._~+/=-]{8,}['"]/gi, severity: "medium", name: "Token/secret assignment" },
  { pattern: /(?:bearer|basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, severity: "high", name: "Inline auth header" },
];

export class SecurityScanner {
  scanContent(content: string, source: string): ScanFinding[] {
    const findings: ScanFinding[] = [];
    const lines = content.split("\n");
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      for (const entry of SCAN_PATTERNS) {
        entry.pattern.lastIndex = 0;
        const match = entry.pattern.exec(line);
        if (match) {
          let snippet = redactSecrets(line.substring(0, 80).trim());
          snippet = snippet.replace(match[0], () => "[REDACTED]");
          findings.push({
            filePath: source,
            lineNumber: i + 1,
            pattern: entry.name,
            severity: entry.severity,
            snippet,
          });
        }
      }
    }
    return findings;
  }

  async scanFile(filePath: string): Promise<ScanFinding[]> {
    const content = await readFile(filePath, "utf8").catch(() => "");
    if (!content) return [];
    return this.scanContent(content, filePath);
  }

  async scanDirectory(dirPath: string): Promise<ScanFinding[]> {
    const findings: ScanFinding[] = [];
    for await (const filePath of this.walkFiles(dirPath)) {
      const fileFindings = await this.scanFile(filePath);
      findings.push(...fileFindings);
    }
    return findings;
  }

  private async *walkFiles(dir: string): AsyncGenerator<string> {
    const entries = await readdir(dir).catch(() => []);
    for (const entry of entries) {
      if (IGNORE_DIRS.has(entry)) continue;
      const full = join(dir, entry);
      const info = await stat(full).catch(() => null);
      if (!info) continue;
      if (info.isDirectory()) {
        yield* this.walkFiles(full);
      } else {
        yield full;
      }
    }
  }
}
