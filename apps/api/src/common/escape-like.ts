/**
 * Escapes `\`, `%` and `_` so that a user string is matched literally by Prisma `contains`/`startsWith`/`endsWith`
 * (they compile to LIKE/ILIKE and Prisma does NOT escape the wildcards, CRM-007 spike S4). The backslash is
 * PostgreSQL's default LIKE escape character.
 */
export const escapeLike = (s: string): string => s.replace(/[\\%_]/g, (c) => `\\${c}`);
