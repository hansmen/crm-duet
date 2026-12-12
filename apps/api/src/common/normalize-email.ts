/**
 * BR2: the one email normalization used before storing an email and before any lookup by email.
 * Trims surrounding whitespace and lowercases the whole address locale-independently.
 * Nothing else changes: dots, +tags and IDN/punycode are kept as they are.
 */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}
