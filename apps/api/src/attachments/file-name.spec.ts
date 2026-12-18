import { sanitizeFileName } from './file-name.js';
import type { AllowedType } from './file-type-policy.js';

const PDF: AllowedType = { contentType: 'application/pdf', canonical: 'pdf', extensions: ['pdf'] };
const PNG: AllowedType = { contentType: 'image/png', canonical: 'png', extensions: ['png'] };
const JPEG: AllowedType = { contentType: 'image/jpeg', canonical: 'jpg', extensions: ['jpg', 'jpeg'] };

describe('sanitizeFileName (CRM-008 AC6, §4.3)', () => {
  it.each<[string, string, AllowedType, string]>([
    ['plain', 'contract.pdf', PDF, 'contract.pdf'],
    ['upper-case extension is kept as sent', 'Contract.PDF', PDF, 'Contract.PDF'],
    ['unix traversal', '../../etc/passwd', PDF, 'passwd.pdf'],
    ['windows path', 'C:\\x\\y.pdf', PDF, 'y.pdf'],
    ['mixed separators', 'a/b\\c.pdf', PDF, 'c.pdf'],
    ['bidi override does not hide an .exe', 'invoice\u202Efdp.exe', PDF, 'invoicefdp.exe.pdf'],
    ['control and zero-width characters', 'a\u0000b\u0007c\u200Bd\uFEFFe.pdf', PDF, 'abcde.pdf'],
    ['soft hyphen and other format characters (Cf)', 'a\u00ADb\u2060c\u061Cd.pdf', PDF, 'abcd.pdf'],
    ['C1 control', 'a\u0085b.pdf', PDF, 'ab.pdf'],
    ['spaces and dots at the edges', ' .hidden.pdf. ', PDF, 'hidden.pdf'],
    ['inner whitespace collapses (also tab and newline)', 'a  b\t\nc.pdf', PDF, 'a b c.pdf'],
    ['extension of another type gets the canonical one', 'x.html', PNG, 'x.html.png'],
    ['pdf name with png bytes', 'scan.pdf', PNG, 'scan.pdf.png'],
    ['no extension', 'report', PDF, 'report.pdf'],
    ['jpeg alias is accepted', 'photo.jpeg', JPEG, 'photo.jpeg'],
    ['jpg for jpeg', 'photo.jpg', JPEG, 'photo.jpg'],
    ['png named jpeg-ish gets canonical', 'photo.png', JPEG, 'photo.png.jpg'],
    ['empty', '', PDF, 'file.pdf'],
    ['only separators and dots', '../..', PDF, 'file.pdf'],
    ['only an extension', '.pdf', PDF, 'pdf.pdf'],
    ['cyrillic is kept', 'Договір №5.pdf', PDF, 'Договір №5.pdf'],
    ['NFC normalisation', 'e\u0301.pdf', PDF, '\u00E9.pdf'],
  ])('%s', (_label, input, type, expected) => {
    expect(sanitizeFileName(input, type)).toBe(expected);
  });

  it('cuts a 300-character stem to 200 code points and keeps the extension', () => {
    const out = sanitizeFileName(`${'я'.repeat(300)}.pdf`, PDF);
    expect(Array.from(out)).toHaveLength(204);
    expect(out.endsWith('.pdf')).toBe(true);
  });

  it('counts code points, not UTF-16 units (emoji)', () => {
    const out = sanitizeFileName(`${'😀'.repeat(250)}.pdf`, PDF);
    expect(Array.from(out)).toHaveLength(204);
  });

  it('is never longer than 255 code points, even when the extension is appended', () => {
    expect(Array.from(sanitizeFileName(`${'a'.repeat(400)}.html`, PNG)).length).toBeLessThanOrEqual(255);
  });
});
