/** Keys whose values are never logged (CRM-048 D5). */
export const SENSITIVE_KEY = /pass(word)?|secret|token|authorization|cookie|api[-_]?key|set-cookie/i;

export const REDACTED = '[REDACTED]';
const MAX_DEPTH = 5;
const EMAIL = /([A-Za-z0-9._%+-])[A-Za-z0-9._%+-]*@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)/g;

/** `alice@acme.test` -> `a***@acme.test`, wherever an address appears inside the text. */
export function maskEmails(text: string): string {
  return text.replace(EMAIL, '$1***@$2');
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) return false;
  const proto = Object.getPrototypeOf(value) as unknown;
  return proto === Object.prototype || proto === null;
}

/**
 * A copy of `value` that is safe to log: values under sensitive keys become `[REDACTED]`, e-mail addresses in strings
 * are masked, and anything deeper than 5 levels is cut. Only plain objects and arrays are walked; other values
 * (Error, Date, Buffer...) are returned as they are, their content is the caller's business (see describeForLog).
 */
export function redact(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') return maskEmails(value);
  if (Array.isArray(value)) return depth >= MAX_DEPTH ? '[Truncated]' : value.map((item) => redact(item, depth + 1));
  if (isPlainObject(value)) {
    if (depth >= MAX_DEPTH) return '[Truncated]';
    const copy: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      copy[key] = SENSITIVE_KEY.test(key) ? REDACTED : redact(item, depth + 1);
    }
    return copy;
  }
  return value;
}
