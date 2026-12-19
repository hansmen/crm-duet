import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, stat, symlink, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { LocalDriver } from './local.driver.js';
import { attachmentKey, StorageError, StorageObjectNotFoundError } from './storage.driver.js';

const read = async (stream: NodeJS.ReadableStream) => {
  const chunks: Buffer[] = [];
  for await (const c of stream) chunks.push(Buffer.from(c as Buffer));
  return Buffer.concat(chunks);
};

describe('LocalDriver (CRM-008 AC27, ADR 0012)', () => {
  let root: string;
  let driver: LocalDriver;
  const ws = randomUUID();
  const meta = (b: Buffer) => ({ contentType: 'application/pdf', sha256: createHash('sha256').update(b).digest('hex') });

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'crm-local-driver-'));
    driver = await LocalDriver.create(root);
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('put -> get round trip, size, mode 0600 and directory 0700', async () => {
    const key = attachmentKey(ws, randomUUID());
    const body = Buffer.from('hello world');
    await driver.put(key, body, meta(body));
    const out = await driver.get(key);
    expect(out.size).toBe(body.length);
    expect(await read(out.stream)).toEqual(body);
    expect((await stat(path.join(root, key))).mode & 0o777).toBe(0o600);
    expect((await stat(path.join(root, 'ws', ws))).mode & 0o777).toBe(0o700);
  });

  it('delete removes the object and a missing one is a success', async () => {
    const key = attachmentKey(ws, randomUUID());
    await driver.put(key, Buffer.from('x'), meta(Buffer.from('x')));
    await driver.delete(key);
    await expect(driver.get(key)).rejects.toBeInstanceOf(StorageObjectNotFoundError);
    await expect(driver.delete(key)).resolves.toBeUndefined();
  });

  it('get of a missing object is StorageObjectNotFoundError', async () => {
    await expect(driver.get(attachmentKey(ws, randomUUID()))).rejects.toBeInstanceOf(StorageObjectNotFoundError);
  });

  it.each([
    '../x',
    '/etc/passwd',
    'ws/../../x',
    'ws/a/b',
    'ws\\a\\b',
    '%2e%2e/x',
    '',
    `ws/${randomUUID()}/../${randomUUID()}`,
    `ws/${randomUUID()}/${randomUUID()}/extra`,
    `ws/${randomUUID()}/${randomUUID()}\0`,
    `WS/${randomUUID()}/${randomUUID()}`,
  ])('rejects the key %j before any filesystem operation', async (key) => {
    const before = await readdir(root, { recursive: true });
    await expect(driver.put(key, Buffer.from('x'), meta(Buffer.from('x')))).rejects.toThrow('Invalid storage key');
    await expect(driver.get(key)).rejects.toThrow('Invalid storage key');
    await expect(driver.delete(key)).rejects.toThrow('Invalid storage key');
    expect(await readdir(root, { recursive: true })).toEqual(before);
  });

  it('a symlink in place of the file is not followed (O_NOFOLLOW)', async () => {
    const key = attachmentKey(ws, randomUUID());
    const secret = path.join(root, '..', `secret-${randomUUID()}`);
    await writeFile(secret, 'secret');
    await mkdir(path.join(root, 'ws', ws), { recursive: true });
    await symlink(secret, path.join(root, key));
    await expect(driver.get(key)).rejects.toBeInstanceOf(StorageObjectNotFoundError);
    await rm(secret);
  });

  it('a failed put leaves no .tmp file (the final path is a directory)', async () => {
    const key = attachmentKey(ws, randomUUID());
    await mkdir(path.join(root, key), { recursive: true }); // rename onto a non-empty directory fails
    await writeFile(path.join(root, key, 'f'), 'x');
    await expect(driver.put(key, Buffer.from('new'), meta(Buffer.from('new')))).rejects.toThrow();
    const files = await readdir(path.join(root, 'ws', ws));
    expect(files.filter((f) => f.endsWith('.tmp'))).toEqual([]);
  });

  it('overwrites atomically and keeps the content of a finished put', async () => {
    const key = attachmentKey(ws, randomUUID());
    await driver.put(key, Buffer.from('one'), meta(Buffer.from('one')));
    await driver.put(key, Buffer.from('two'), meta(Buffer.from('two')));
    expect((await readFile(path.join(root, key))).toString()).toBe('two');
  });
});

describe('attachmentKey', () => {
  it('builds ws/<ws>/<id> and refuses anything that is not a UUID', () => {
    const a = randomUUID();
    const b = randomUUID();
    expect(attachmentKey(a, b)).toBe(`ws/${a}/${b}`);
    expect(() => attachmentKey('../x', b)).toThrow('Invalid storage key');
    expect(() => attachmentKey(a, 'file.pdf')).toThrow('Invalid storage key');
  });
});

describe('LocalDriver errors and list (CRM-042)', () => {
  let root: string;
  let driver: LocalDriver;
  const meta = { contentType: 'application/pdf', sha256: 'a'.repeat(64) };
  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'crm-local-driver-'));
    driver = await LocalDriver.create(root);
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('a file-system error of put becomes a StorageError with the error code only: no path anywhere', async () => {
    const ws = randomUUID();
    await mkdir(path.join(root, 'ws'), { recursive: true });
    await writeFile(path.join(root, 'ws', ws), 'a FILE where the workspace directory must be'); // mkdir -> ENOTDIR / EEXIST
    const err = await driver.put(attachmentKey(ws, randomUUID()), Buffer.from('x'), meta).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(StorageError);
    expect(String((err as Error).message) + String((err as Error).stack)).not.toContain(root);
    expect((err as Error).message).toMatch(/^Storage put failed: [A-Z]+$/);
  });

  it('list: only keys of the pattern, ascending, pages with a cursor, lastModified = mtime; stray and temporary files are skipped', async () => {
    const ws = randomUUID();
    const ids = [randomUUID(), randomUUID(), randomUUID()];
    for (const id of ids) await driver.put(attachmentKey(ws, id), Buffer.from('x'), meta);
    await writeFile(path.join(root, 'ws', ws, `${ids[0]}.${randomUUID()}.tmp`), 'x');
    await writeFile(path.join(root, 'ws', ws, 'notes.txt'), 'x');
    const keys = ids.map((id) => attachmentKey(ws, id)).sort();
    const first = await driver.list('ws/', { limit: 2 });
    expect(first.objects.map((o) => o.key)).toEqual(keys.slice(0, 2));
    expect(first.nextCursor).toBe(keys[1]);
    expect(first.objects[0]!.lastModified).toBeInstanceOf(Date);
    const second = await driver.list('ws/', { limit: 2, cursor: first.nextCursor });
    expect(second.objects.map((o) => o.key)).toEqual([keys[2]]);
    expect(second.nextCursor).toBeUndefined();
    expect((await driver.list(`ws/${randomUUID()}/`, { limit: 5 })).objects).toEqual([]);
  });

  it('list of an empty store is empty, and the cursor skips earlier workspaces', async () => {
    expect(await driver.list('ws/', { limit: 5 })).toEqual({ objects: [] });
    const [w1, w2] = [randomUUID(), randomUUID()].sort() as [string, string];
    await driver.put(attachmentKey(w1, randomUUID()), Buffer.from('x'), meta);
    const k2 = attachmentKey(w2, randomUUID());
    await driver.put(k2, Buffer.from('x'), meta);
    const page = await driver.list('ws/', { limit: 5, cursor: `ws/${w1}/ffffffff-ffff-ffff-ffff-ffffffffffff` });
    expect(page.objects.map((o) => o.key)).toEqual([k2]);
  });
});
