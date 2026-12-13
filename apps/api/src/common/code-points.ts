/** Length in Unicode code points (an emoji counts as 1), not UTF-16 units. */
export const codePoints = (s: string): number => Array.from(s).length;
