import { z } from 'zod';
import { codePoints } from './code-points.js';

/** Unicode Cf except ZWNJ (U+200C) and ZWJ (U+200D), which emoji sequences and Persian/Indic scripts need (security review #3 of CRM-006). */
export const CF_EXCEPT_JOINERS = /(?![\u200C\u200D])\p{Cf}/u;
const CC = /\p{Cc}/u;
const CC_EXCEPT_LINE_BREAKS = /(?![\t\n\r])\p{Cc}/u;

/**
 * Plain-text field of a body (BR1, BR4-BR6): trim, 1..max code points, no Cc (multiline: \t \n \r allowed inside),
 * no Cf except ZWJ/ZWNJ. Stored verbatim after trim. The raw bound before trim is 4 x max UTF-16 units (max code points
 * are at most 2 x max units; the rest leaves room for whitespace that trim removes). Every message is a field-path
 * suffix, so 400s start with the field name. The messages are exactly those of the former `WorkspaceName`.
 */
export function plainText({ max, multiline = false }: { max: number; multiline?: boolean }) {
  return z
    .string()
    .max(max * 4, `must be at most ${max} characters`)
    .trim()
    .refine((s) => codePoints(s) >= 1, 'must not be empty')
    .refine((s) => codePoints(s) <= max, `must be at most ${max} characters`)
    .refine((s) => !(multiline ? CC_EXCEPT_LINE_BREAKS : CC).test(s), 'must not contain control characters')
    .refine((s) => !CF_EXCEPT_JOINERS.test(s), 'must not contain invisible or bidirectional control characters');
}

/** Free-text query filter (BR7, BR11): trim; empty becomes `undefined` (no filter); at most `max` code points; no Cc. A repeated parameter (array) is a 400. */
export function queryText(max: number) {
  return z
    .string()
    .max(max * 4, `must be at most ${max} characters`)
    .trim()
    .refine((s) => codePoints(s) <= max, `must be at most ${max} characters`)
    .refine((s) => !CC.test(s), 'must not contain control characters')
    .transform((s) => (s === '' ? undefined : s))
    .optional();
}

/** Free-form notes of a record (contacts, deals): up to 5000 code points, line breaks and tabs allowed (BR6). */
export const Notes = plainText({ max: 5000, multiline: true });
