import { randomUUID } from 'node:crypto';
import { constants, createReadStream, type Stats } from 'node:fs';
import { mkdir, open, realpath, rename, unlink } from 'node:fs/promises';
import path from 'node:path';
import { assertStorageKey, StorageObjectNotFoundError, type StorageDriver, type StorageObjectMeta } from './storage.driver.js';

/**
 * Files on a local disk (dev, tests, single node). Defence in depth against path traversal (ADR 0012 point 3):
 * the key must match the strict pattern, the resolved path must stay under the real root, reads refuse symlinks
 * (`O_NOFOLLOW`), writes are atomic (temporary file, `fsync`, `rename`), files are 0600 and directories 0700.
 */
export class LocalDriver implements StorageDriver {
  private constructor(private readonly root: string) {}

  /** Creates the root (0700) and resolves it ONCE; every later path is checked against this real path. */
  static async create(dir: string): Promise<LocalDriver> {
    const absolute = path.resolve(dir);
    await mkdir(absolute, { recursive: true, mode: 0o700 });
    return new LocalDriver(await realpath(absolute));
  }

  private resolve(key: string): string {
    assertStorageKey(key);
    const resolved = path.resolve(this.root, key);
    if (!resolved.startsWith(this.root + path.sep)) throw new Error('Invalid storage key');
    return resolved;
  }

  async put(key: string, body: Buffer, _meta: StorageObjectMeta): Promise<void> {
    const file = this.resolve(key);
    await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.${randomUUID()}.tmp`;
    let created = false;
    try {
      const handle = await open(tmp, 'wx', 0o600);
      created = true;
      try {
        await handle.writeFile(body);
        await handle.sync();
      } finally {
        await handle.close();
      }
      await rename(tmp, file);
      await syncDirectory(path.dirname(file));
    } catch (err) {
      if (created) await unlink(tmp).catch(() => undefined);
      throw err;
    }
  }

  async get(key: string) {
    const file = this.resolve(key);
    let handle;
    try {
      handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || code === 'ELOOP' || code === 'ENOTDIR') throw new StorageObjectNotFoundError();
      throw err;
    }
    let stat: Stats;
    try {
      stat = await handle.stat();
      if (!stat.isFile()) throw new StorageObjectNotFoundError();
    } catch (err) {
      await handle.close();
      throw err;
    }
    return { stream: createReadStream(file, { fd: handle, autoClose: true }), size: stat.size };
  }

  async delete(key: string): Promise<void> {
    const file = this.resolve(key);
    try {
      await unlink(file);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
  }
}

/** Makes the rename durable: the directory entry is flushed too (best effort where a directory cannot be opened for fsync). */
async function syncDirectory(dir: string): Promise<void> {
  let handle;
  try {
    handle = await open(dir, constants.O_RDONLY | constants.O_DIRECTORY);
    await handle.sync();
  } catch {
    // not supported on this platform / file system: the rename itself already succeeded
  } finally {
    await handle?.close();
  }
}
