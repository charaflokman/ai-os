/**
 * Phase 3.1 — Dependency-free JSON schema validation for structured output.
 *
 * Deliberately small: object/string/number/integer/boolean/array/null,
 * required, properties, items, enum, string length bounds, numeric bounds.
 * Strictly deterministic — used to gate provider responses before they are
 * accepted as node results.
 */

export interface JsonSchema {
  type: "object" | "string" | "number" | "integer" | "boolean" | "array" | "null";
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema;
  enum?: unknown[];
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
  description?: string;
}

export interface SchemaValidationError {
  path: string;
  message: string;
}

const TYPES = new Set(["object", "string", "number", "integer", "boolean", "array", "null"]);

export function isJsonSchema(value: unknown): value is JsonSchema {
  if (typeof value !== "object" || value === null) return false;
  const schema = value as Record<string, unknown>;
  return typeof schema.type === "string" && TYPES.has(schema.type);
}

export function validateJsonAgainstSchema(value: unknown, schema: JsonSchema): SchemaValidationError[] {
  return validate(value, schema, "$");
}

function validate(value: unknown, schema: JsonSchema, path: string): SchemaValidationError[] {
  const errors: SchemaValidationError[] = [];

  if (schema.enum !== undefined) {
    if (!schema.enum.some((item) => deepEqual(item, value))) {
      errors.push({ path, message: `القيمة غير موجودة في enum` });
      return errors;
    }
  }

  switch (schema.type) {
    case "object": {
      if (typeof value !== "object" || value === null || Array.isArray(value)) {
        errors.push({ path, message: "متوقع object" });
        return errors;
      }
      const record = value as Record<string, unknown>;
      for (const requiredKey of schema.required ?? []) {
        if (!(requiredKey in record)) {
          errors.push({ path: `${path}.${requiredKey}`, message: "حقل مطلوب غير موجود" });
        }
      }
      for (const [key, subSchema] of Object.entries(schema.properties ?? {})) {
        if (key in record) {
          errors.push(...validate(record[key], subSchema, `${path}.${key}`));
        }
      }
      return errors;
    }
    case "array": {
      if (!Array.isArray(value)) {
        errors.push({ path, message: "متوقع array" });
        return errors;
      }
      if (schema.items) {
        value.forEach((item, index) => {
          errors.push(...validate(item, schema.items!, `${path}[${index}]`));
        });
      }
      return errors;
    }
    case "string": {
      if (typeof value !== "string") {
        errors.push({ path, message: "متوقع string" });
        return errors;
      }
      if (schema.minLength !== undefined && value.length < schema.minLength) {
        errors.push({ path, message: `الطول أقل من الحد الأدنى ${schema.minLength}` });
      }
      if (schema.maxLength !== undefined && value.length > schema.maxLength) {
        errors.push({ path, message: `الطول أكبر من الحد الأقصى ${schema.maxLength}` });
      }
      return errors;
    }
    case "number":
    case "integer": {
      if (typeof value !== "number" || !Number.isFinite(value)) {
        errors.push({ path, message: "متوقع رقم" });
        return errors;
      }
      if (schema.type === "integer" && !Number.isInteger(value)) {
        errors.push({ path, message: "متوقع عدد صحيح" });
      }
      if (schema.minimum !== undefined && value < schema.minimum) {
        errors.push({ path, message: `القيمة أقل من الحد الأدنى ${schema.minimum}` });
      }
      if (schema.maximum !== undefined && value > schema.maximum) {
        errors.push({ path, message: `القيمة أكبر من الحد الأقصى ${schema.maximum}` });
      }
      return errors;
    }
    case "boolean": {
      if (typeof value !== "boolean") {
        errors.push({ path, message: "متوقع boolean" });
      }
      return errors;
    }
    case "null": {
      if (value !== null) {
        errors.push({ path, message: "متوقع null" });
      }
      return errors;
    }
    default:
      return errors;
  }
}

/**
 * Extract a JSON object from provider text. Tries a direct parse first, then a
 * balanced-brace scan — deterministic recovery for models that wrap JSON in
 * prose or fences.
 */
export function extractJsonObject(text: string): Record<string, unknown> | null {
  if (typeof text !== "string") return null;
  const trimmed = text.trim();
  if (!trimmed) return null;

  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (isPlainObject(parsed)) return parsed;
  } catch {
    // fall through to brace scan
  }

  const start = trimmed.indexOf("{");
  if (start === -1) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < trimmed.length; i++) {
    const char = trimmed[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (char === "\\") {
        escaped = true;
      } else if (char === '"') {
        inString = false;
      }
      continue;
    }
    if (char === '"') {
      inString = true;
    } else if (char === "{") {
      depth += 1;
    } else if (char === "}") {
      depth -= 1;
      if (depth === 0) {
        try {
          const parsed = JSON.parse(trimmed.slice(start, i + 1)) as unknown;
          if (isPlainObject(parsed)) return parsed;
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a === "number" && typeof b === "number" && Number.isNaN(a) && Number.isNaN(b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, index) => deepEqual(item, b[index]));
  }
  const keysA = Object.keys(a as Record<string, unknown>).sort();
  const keysB = Object.keys(b as Record<string, unknown>).sort();
  if (keysA.length !== keysB.length) return false;
  return keysA.every((key, index) => key === keysB[index] && deepEqual((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]));
}
