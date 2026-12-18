import { createHash } from 'node:crypto';
import { crc32 as zlibCrc32 } from 'node:zlib';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import type { PrismaService } from '../../src/prisma/prisma.service.js';

/** Minimal real files for the attachment tests (CRM-008): file-type decides by magic bytes, so the headers are genuine. */
export const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
export const PDF = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n');
export const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]), Buffer.from('JFIF\0\x01\x01\0\0\x01\0\x01\0\0'), Buffer.alloc(32), Buffer.from([0xff, 0xd9])]);
export const GIF = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
export const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.from([0x1a, 0, 0, 0]), Buffer.from('WEBPVP8 '), Buffer.from([0x0e, 0, 0, 0]), Buffer.alloc(14)]);
export const HTML = Buffer.from('<!doctype html><html><body><script>alert(1)</script></body></html>');
export const SVG = Buffer.from('<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(1)</script></svg>');
export const ZIP = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0, 0, 0, 0, 0]), Buffer.alloc(40)]);
export const ELF = Buffer.concat([Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01, 0x01, 0x00]), Buffer.alloc(56)]);

export const sha256Hex = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');

/** Every file under a storage root, relative paths with `/` (sorted); `[]` when the root is empty. */
export async function filesIn(root: string): Promise<string[]> {
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  return entries
    .filter((e) => e.isFile())
    .map((e) => path.relative(root, path.join(e.parentPath, e.name)).split(path.sep).join('/'))
    .sort();
}

export const readStored = (root: string, key: string): Promise<Buffer> => readFile(path.join(root, key));

/** Every INSERT into `attachments` fails inside PostgreSQL (D8 compensation, AC11). Test database only; `resetDatabase` also removes it. */
export async function installAttachmentFault(prisma: PrismaService): Promise<void> {
  await prisma.$executeRawUnsafe(`CREATE OR REPLACE FUNCTION crm_test_attachment_fault() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'injected fault'; END $$ LANGUAGE plpgsql`);
  await prisma.$executeRawUnsafe('DROP TRIGGER IF EXISTS crm_test_attachment_fault ON attachments');
  await prisma.$executeRawUnsafe('CREATE TRIGGER crm_test_attachment_fault BEFORE INSERT ON attachments FOR EACH ROW EXECUTE FUNCTION crm_test_attachment_fault()');
}

export async function uninstallAttachmentFault(prisma: PrismaService): Promise<void> {
  await prisma.$executeRawUnsafe('DROP TRIGGER IF EXISTS crm_test_attachment_fault ON attachments');
  await prisma.$executeRawUnsafe('DROP FUNCTION IF EXISTS crm_test_attachment_fault()');
}

/** A zip (stored, no compression) with the given entries: enough for file-type to recognise OOXML (docx/xlsx/pptx) by the entry names. */
export function zipOf(entries: { name: string; data?: string }[]): Buffer {
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const { name, data = '' } of entries) {
    const n = Buffer.from(name);
    const d = Buffer.from(data);
    const crc = crc32(d);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(d.length, 18);
    local.writeUInt32LE(d.length, 22);
    local.writeUInt16LE(n.length, 26);
    parts.push(local, n, d);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(20, 4);
    c.writeUInt16LE(20, 6);
    c.writeUInt32LE(crc, 16);
    c.writeUInt32LE(d.length, 20);
    c.writeUInt32LE(d.length, 24);
    c.writeUInt16LE(n.length, 28);
    c.writeUInt32LE(offset, 42);
    central.push(c, n);
    offset += local.length + n.length + d.length;
  }
  const dir = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, dir, end]);
}
const crc32 = (b: Buffer): number => zlibCrc32(b);
const ooxml = (dir: string, part: string, mainType: string) =>
  zipOf([
    { name: '[Content_Types].xml', data: `<Types><Override PartName="/${dir}/${part}" ContentType="application/vnd.openxmlformats-officedocument.${mainType}.main+xml"/></Types>` },
    { name: `${dir}/${part}`, data: '<x/>' },
  ]);
export const DOCX = ooxml('word', 'document.xml', 'wordprocessingml.document');
export const XLSX = ooxml('xl', 'workbook.xml', 'spreadsheetml.sheet');
export const PPTX = ooxml('ppt', 'presentation.xml', 'presentationml.presentation');
