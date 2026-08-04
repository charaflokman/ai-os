/**
 * Phase 3.1 — Deterministic, bounded, token-aware execution context assembly.
 *
 * Sections are rendered in a fixed priority order and included while they fit
 * the model budget (derived from the model context window minus the expected
 * output and a safety reserve). Every section is redacted before assembly.
 * The result is fully deterministic: same inputs, same prompt.
 */

import { estimateTokens } from "./tokenEstimator.ts";
import { redactSecrets } from "./tracing.ts";

export interface ContextSection {
  name: string;
  content: string;
  priority: number;
}

export interface AssembledContext {
  prompt: string;
  totalTokens: number;
  budget: number;
  truncated: boolean;
  includedSections: string[];
  droppedSections: string[];
}

export const DEFAULT_SAFETY_RESERVE = 512;

export function budgetForModel(
  contextWindowTokens: number,
  expectedOutputTokens: number,
  options: { safetyReserve?: number; maxInputTokens?: number } = {}
): number {
  const safetyReserve = options.safetyReserve ?? DEFAULT_SAFETY_RESERVE;
  return Math.max(1, contextWindowTokens - expectedOutputTokens - safetyReserve);
}

export class ContextAssembler {
  assemble(sections: ContextSection[], budget: number): AssembledContext {
    const ordered = [...sections]
      .filter((section) => typeof section.content === "string" && section.content.trim().length > 0)
      .sort((a, b) => b.priority - a.priority || a.name.localeCompare(b.name));

    const parts: string[] = [];
    let totalTokens = 0;
    let truncated = false;
    const includedSections: string[] = [];
    const droppedSections: string[] = [];

    for (const section of ordered) {
      const content = redactSecrets(section.content.trim());
      if (!content) {
        droppedSections.push(section.name);
        continue;
      }
      const rendered = `## ${section.name}\n${content}`;
      const tokens = estimateTokens(rendered);
      if (totalTokens + tokens <= budget) {
        parts.push(rendered);
        totalTokens += tokens;
        includedSections.push(section.name);
        continue;
      }
      if (totalTokens === 0) {
        const prefix = fitPrefix(content, budget, section.name);
        if (prefix.length > 0) {
          parts.push(`## ${section.name}\n${prefix}`);
          totalTokens = estimateTokens(parts[parts.length - 1]);
          includedSections.push(section.name);
          truncated = true;
        } else {
          droppedSections.push(section.name);
        }
        continue;
      }
      droppedSections.push(section.name);
      truncated = true;
    }

    return {
      prompt: parts.join("\n\n"),
      totalTokens,
      budget,
      truncated,
      includedSections,
      droppedSections,
    };
  }
}

function fitPrefix(content: string, budget: number, name: string): string {
  const words = content.split(/\s+/u);
  const marker = "… (تم اقتطاع السياق لتجاوز حد التوكنات)";
  let prefix = "";
  const fits = (candidate: string): boolean =>
    estimateTokens(`## ${name}\n${candidate}`) <= budget;
  for (const word of words) {
    const candidate = prefix ? `${prefix} ${word}` : word;
    if (!fits(`${candidate} ${marker}`)) break;
    prefix = candidate;
  }
  return prefix ? `${prefix} ${marker}` : "";
}
