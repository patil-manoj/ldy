const MISSING_COLUMN_CODES = new Set(["42703", "PGRST204"]);

export function isMissingPaymentsStatusColumn(error) {
  const parts = [];
  const seen = new Set();
  let current = error;

  for (let depth = 0; current && depth < 4 && !seen.has(current); depth += 1) {
    seen.add(current);

    for (const field of ["code", "message", "details", "hint"]) {
      const value = current[field];
      if (value === undefined || value === null) continue;
      parts.push(String(value));
    }

    current = current.cause;
  }

  const code = parts.find((part) => MISSING_COLUMN_CODES.has(part));
  if (code) return true;

  const message = parts.join(" ").toLowerCase();
  const referencesStatus = /payments\s*\.\s*status/.test(message)
    || (/payments/.test(message) && /status/.test(message));
  const indicatesMissing = /does not exist|could not find|not found|unknown column|schema cache/.test(message);

  return referencesStatus && indicatesMissing;
}
