import { detectAllowedType } from './file-type-policy.js';
import { DOCX, ELF, HTML, JPEG, PNG, SVG, ZIP, PDF, GIF, WEBP, PPTX, XLSX } from '../../test/support/attachments.js';

describe('detectAllowedType (CRM-008 AC5, D4): the content decides, not the name', () => {
  it.each([
    ['pdf', PDF, 'a.pdf', 'application/pdf'],
    ['png', PNG, 'a.png', 'image/png'],
    ['png named .pdf', PNG, 'scan.pdf', 'image/png'],
    ['jpeg', JPEG, 'a.jpg', 'image/jpeg'],
    ['gif', GIF, 'a.gif', 'image/gif'],
    ['webp', WEBP, 'a.webp', 'image/webp'],
    ['docx', DOCX, 'a.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
    ['xlsx', XLSX, 'a.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
    ['pptx', PPTX, 'a.pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation'],
  ])('%s', async (_n, bytes, name, mime) => {
    expect((await detectAllowedType(bytes, name))?.contentType).toBe(mime);
  });

  it.each([
    ['html named .png', HTML, 'a.png'],
    ['svg named .png', SVG, 'a.png'],
    ['svg named .svg', SVG, 'a.svg'],
    ['html named .html', HTML, 'a.html'],
    ['html named .pdf', HTML, 'a.pdf'],
    ['zip', ZIP, 'a.zip'],
    ['zip named .docx (no OOXML structure)', ZIP, 'a.docx'],
    ['elf', ELF, 'a.pdf'],
    ['binary without magic named .txt', Buffer.from([0x01, 0x02, 0xff, 0xfe, 0x00, 0x03]), 'a.txt'],
    ['empty-ish random binary', Buffer.from([0xc3, 0x28]), 'a.csv'],
    ['text with NUL', Buffer.from('abc\0def'), 'a.txt'],
    ['invalid UTF-8 text', Buffer.from([0x61, 0xc3, 0x28, 0x62]), 'a.txt'],
    ['plain text named .html', Buffer.from('<script>1</script>'), 'a.html'],
    ['plain text without extension', Buffer.from('hello'), 'readme'],
  ])('refuses %s', async (_n, bytes, name) => {
    expect(await detectAllowedType(bytes, name)).toBeNull();
  });

  it('text: .txt and .csv by name, only when the bytes are UTF-8 without NUL', async () => {
    expect((await detectAllowedType(Buffer.from('Привіт, світе'), 'n.txt'))?.contentType).toBe('text/plain; charset=utf-8');
    expect((await detectAllowedType(Buffer.from('a,b\n1,2\n'), 'n.CSV'))?.contentType).toBe('text/csv; charset=utf-8');
  });

  it('a .txt that is really a PNG is a PNG', async () => {
    expect((await detectAllowedType(PNG, 'a.txt'))?.contentType).toBe('image/png');
  });
});
