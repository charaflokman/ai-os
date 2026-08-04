export function stableHash(input: string): string {
  let hash = 2166136261;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

export function makeId(prefix: string, seed: string): string {
  return `${prefix}_${stableHash(seed)}`;
}

export function nowIso(): string {
  return new Date().toISOString();
}
