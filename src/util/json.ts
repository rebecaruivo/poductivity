export function extractJsonValue(text: string): unknown {
  const cleaned = text
    .replace(/```(?:json)?/gi, "")
    .replace(/```/g, "")
    .trim();

  const starts = [cleaned.indexOf("["), cleaned.indexOf("{")].filter((i) => i >= 0);
  if (starts.length === 0) throw new Error("No JSON found in response");
  const start = Math.min(...starts);

  const open = cleaned[start];
  const close = open === "[" ? "]" : "}";
  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = start; i < cleaned.length; i += 1) {
    const ch = cleaned[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === open) depth += 1;
    else if (ch === close) {
      depth -= 1;
      if (depth === 0) {
        const candidate = cleaned.slice(start, i + 1);
        return JSON.parse(candidate) as unknown;
      }
    }
  }
  throw new Error("Unbalanced JSON in response");
}

export function extractJsonArray(text: string): unknown[] {
  const value = extractJsonValue(text);
  if (Array.isArray(value)) return value;
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    for (const key of ["results", "items", "scores", "data"]) {
      if (Array.isArray(record[key])) return record[key] as unknown[];
    }
  }
  throw new Error("Expected a JSON array of scores");
}
