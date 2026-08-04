/**
 * Phase 3.1 — Tool registry with allowlist, argument-schema validation,
 * redacted results and hard bounds. The registry itself ships NO tools:
 * applications register only safe, deterministic tools. Shell, filesystem,
 * credential and network tools are deliberately absent.
 */

import { validateJsonAgainstSchema, type JsonSchema } from "./schema.ts";
import { redactSecrets } from "./tracing.ts";
import { estimateTokens } from "./tokenEstimator.ts";

export interface ToolDefinition {
  name: string;
  description: string;
  argsSchema: JsonSchema;
}

export interface ToolCall {
  id: string;
  name: string;
  arguments: unknown;
}

export interface ToolMessage {
  role: "assistant" | "tool";
  content: string;
  toolCallId?: string;
  toolCalls?: ToolCall[];
}

export interface ToolResult {
  toolCallId: string;
  name: string;
  ok: boolean;
  output: string;
  error?: string;
}

export const MAX_TOOL_OUTPUT_CHARS = 2000;

export function formatToolResult(result: ToolResult): string {
  const head = `tool:${result.name}`;
  if (result.ok) {
    const output = result.output.length > MAX_TOOL_OUTPUT_CHARS
      ? `${result.output.slice(0, MAX_TOOL_OUTPUT_CHARS)}…`
      : result.output;
    return `${head}\nok\n${output}`;
  }
  return `${head}\nerror: ${result.error ?? "tool_failed"}`;
}

export class ToolRegistry {
  private readonly tools = new Map<string, { definition: ToolDefinition; handler: (args: unknown) => string | Promise<string> }>();

  register(definition: ToolDefinition, handler: (args: unknown) => string | Promise<string>): void {
    if (this.tools.has(definition.name)) {
      throw new Error(`ToolRegistry: الأداة "${definition.name}" مسجلة مسبقًا.`);
    }
    if (!definition.name || !/^[a-z][a-z0-9._-]*$/u.test(definition.name)) {
      throw new Error(`ToolRegistry: اسم أداة غير صالح "${definition.name}".`);
    }
    this.tools.set(definition.name, { definition, handler });
  }

  has(name: string): boolean {
    return this.tools.has(name);
  }

  get(name: string): ToolDefinition | undefined {
    const entry = this.tools.get(name);
    return entry ? { ...entry.definition, argsSchema: { ...entry.definition.argsSchema } } : undefined;
  }

  list(): ToolDefinition[] {
    return Array.from(this.tools.values()).map((entry) => ({ ...entry.definition, argsSchema: { ...entry.definition.argsSchema } }));
  }

  async execute(name: string, args: unknown, toolCallId: string): Promise<ToolResult> {
    const entry = this.tools.get(name);
    if (!entry) {
      return { toolCallId, name, ok: false, output: "", error: `tool_not_found:${name}` };
    }
    const validationErrors = validateJsonAgainstSchema(args, entry.definition.argsSchema);
    if (validationErrors.length > 0) {
      const detail = validationErrors.slice(0, 3).map((e) => `${e.path}: ${e.message}`).join("; ");
      return { toolCallId, name, ok: false, output: "", error: `schema_validation_failed: ${detail}` };
    }
    try {
      const raw = await entry.handler(args);
      return { toolCallId, name, ok: true, output: redactSecrets(String(raw)) };
    } catch (error) {
      return { toolCallId, name, ok: false, output: "", error: redactSecrets(error instanceof Error ? error.message : String(error)) };
    }
  }
}

// ---------------------------------------------------------------------------
// Safe built-in tools — pure and deterministic, no I/O.
// ---------------------------------------------------------------------------

export const MATH_EVALUATE: ToolDefinition = {
  name: "math.evaluate",
  description: "تقييم تعبير حسابي آمن (+ - * / % ^ والأقواس والأعداد العشرية). لا يقبل متغيرات أو دوال.",
  argsSchema: { type: "object", required: ["expression"], properties: { expression: { type: "string", minLength: 1 } } },
};

export const TEXT_TOKEN_COUNT: ToolDefinition = {
  name: "text.token_count",
  description: "تقدير عدد التوكنات لنص معين (تقدير محلي حتمي).",
  argsSchema: { type: "object", required: ["text"], properties: { text: { type: "string" } } },
};

export function createSafeToolRegistry(): ToolRegistry {
  const registry = new ToolRegistry();
  registry.register(MATH_EVALUATE, (args) => String(evaluateMath(String((args as { expression: string }).expression ?? ""))));
  registry.register(TEXT_TOKEN_COUNT, (args) => String(estimateTokens(String((args as { text: string }).text ?? ""))));
  return registry;
}

function evaluateMath(expression: string): number {
  const tokens = tokenize(expression);
  if (tokens.length === 0) throw new Error("math: تعبير فارغ");
  let position = 0;

  function peek(): string | null {
    return position < tokens.length ? tokens[position] : null;
  }

  function consume(): string {
    return tokens[position++];
  }

  function parseExpression(): number {
    let value = parseTerm();
    for (let op = peek(); op === "+" || op === "-"; op = peek()) {
      consume();
      const right = parseTerm();
      value = op === "+" ? value + right : value - right;
    }
    return value;
  }

  function parseTerm(): number {
    let value = parseFactor();
    for (let op = peek(); op === "*" || op === "/" || op === "%"; op = peek()) {
      consume();
      const right = parseFactor();
      if (op === "*") value *= right;
      else if (op === "/") {
        if (right === 0) throw new Error("math: القسمة على صفر");
        value /= right;
      } else {
        if (right === 0) throw new Error("math: القسمة على صفر");
        value %= right;
      }
    }
    return value;
  }

  function parseFactor(): number {
    const base = parseUnary();
    if (peek() === "^") {
      consume();
      const exponent = parseUnary();
      return base ** exponent;
    }
    return base;
  }

  function parseUnary(): number {
    const token = peek();
    if (token === "-") {
      consume();
      return -parseUnary();
    }
    if (token === "+") {
      consume();
      return parseUnary();
    }
    if (token === "(") {
      consume();
      const inner = parseExpression();
      if (peek() !== ")") throw new Error("math: قوس غير مغلق");
      consume();
      return inner;
    }
    if (token !== null && /^\d/u.test(token)) {
      const value = Number(consume());
      if (!Number.isFinite(value)) throw new Error("math: رقم غير صالح");
      return value;
    }
    throw new Error(`math: رمز غير متوقع "${token ?? "نهاية التعبير"}"`);
  }

  const result = parseExpression();
  if (position !== tokens.length) throw new Error("math: رموز زائدة في التعبير");
  if (!Number.isFinite(result)) throw new Error("math: نتيجة غير محدودة");
  return result;
}

function tokenize(expression: string): string[] {
  const tokens: string[] = [];
  let index = 0;
  while (index < expression.length) {
    const char = expression[index];
    if (/\s/u.test(char)) {
      index += 1;
      continue;
    }
    if (/[+\-*/%^()]/u.test(char)) {
      tokens.push(char);
      index += 1;
      continue;
    }
    if (/[0-9.]/u.test(char)) {
      const match = expression.slice(index).match(/^(?:\d+\.?\d*|\.\d+)/u);
      if (!match) throw new Error("math: رقم غير صالح");
      tokens.push(match[0]);
      index += match[0].length;
      continue;
    }
    throw new Error(`math: رمز غير صالح "${char}"`);
  }
  return tokens;
}
