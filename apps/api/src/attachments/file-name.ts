import { extensionOf } from './file-type-policy.js';
import type { AllowedType } from './file-type-policy.js';

/** C0 (tab, line breaks and form feed become a space first), DEL, C1, and the invisible / bidirectional controls that disguise a name (RLO...). */
// oxlint-disable-next-line no-control-regex -- the control characters are exactly what is matched (and removed)
const UNSAFE = /[\u0000-\u0008\u000E-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/gu;
const MAX_STEM_CODE_POINTS = 200;

const trimEdges = (s: string): string => s.replace(/^[\s.]+|[\s.]+$/gu, '');

/**
 * The display name of an upload (D5, §4.3). It is never a path: only the part after the last `/` or `\` is used, control and
 * bidirectional characters are removed, whitespace collapses, the stem is cut to 200 code points, and an extension that does
 * not belong to the DETECTED type gets the canonical one appended (`x.html` with PNG bytes -> `x.html.png`).
 * Result: 1..255 code points.
 */
export function sanitizeFileName(raw: string, type: AllowedType): string {
  let name = raw.slice(Math.max(raw.lastIndexOf('/'), raw.lastIndexOf('\\')) + 1);
  name = name.normalize('NFC').replace(UNSAFE, '').replace(/\s+/gu, ' ');
  name = trimEdges(name);
  const keep = type.extensions.includes(extensionOf(name));
  const dot = name.lastIndexOf('.');
  const stemRaw = keep ? name.slice(0, dot) : name;
  const ext = keep ? name.slice(dot + 1) : type.canonical;
  const stem = trimEdges(Array.from(stemRaw).slice(0, MAX_STEM_CODE_POINTS).join(''));
  return `${stem === '' ? 'file' : stem}.${ext}`;
}
