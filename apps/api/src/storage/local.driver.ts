import { randomUUID } from 'node:crypto';
import { constants, createReadStream, type Stats } from 'node:fs';
import { access, mkdir, open, readdir, realpath, rename, stat, unlink } from 'node:fs/promises';
import path from 'node:path';
import { assertStorageKey, KEY_PATTERN, StorageError, StorageObjectNotFoundError, type StorageDriver, type StorageObjectMeta, type StoredObjectPage } from './storage.driver.js';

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
    // Fail at boot, not at the first upload, when the directory exists but cannot be written (CRM-048 D7).
    await access(absolute, constants.W_OK | constants.X_OK);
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
    try {
      await this.write(file, body);
    } catch (err) {
      throw fsError('put', err); // the original error carries absolute paths: reduced to the error code
    }
  }

  private async write(file: string, body: Buffer): Promise<void> {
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
      throw fsError('get', err);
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
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw fsError('delete', err);
    }
  }

  /** Walks `ws/<workspace>/<attachment>` in key order; the cursor is the last key of the previous page. Local disk = dev / single node, so a plain walk is enough. */
  async list(prefix: string, options: { limit: number; cursor?: string }): Promise<StoredObjectPage> {
    try {
      const objects: StoredObjectPage['objects'] = [];
      const workspaces = (await readdirOrEmpty(path.join(this.root, 'ws'))).sort();
      for (const w of workspaces) {
        if (!`ws/${w}/`.startsWith(prefix) && !prefix.startsWith(`ws/${w}/`)) continue;
        if (options.cursor !== undefined && `ws/${w}/` < options.cursor.slice(0, options.cursor.lastIndexOf('/') + 1)) continue;
        for (const name of (await readdirOrEmpty(path.join(this.root, 'ws', w))).sort()) {
          const key = `ws/${w}/${name}`;
          if (!KEY_PATTERN.test(key) || !key.startsWith(prefix) || (options.cursor !== undefined && key <= options.cursor)) continue;
          let info;
          try {
            info = await stat(path.join(this.root, key));
          } catch {
            continue; // removed meanwhile
          }
          if (!info.isFile()) continue;
          if (objects.length === options.limit) return { objects, nextCursor: objects[objects.length - 1]!.key };
          objects.push({ key, lastModified: info.mtime });
        }
      }
      return { objects };
    } catch (err) {
      throw fsError('list', err);
    }
  }
}

async function readdirOrEmpty(dir: string): Promise<string[]> {
  try {
    return await readdir(dir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT' || (err as NodeJS.ErrnoException).code === 'ENOTDIR') return [];
    throw err;
  }
}

/** A file-system error reduced to its code (`ENOSPC`, `EACCES`...): messages and stacks hold absolute paths. */
function fsError(operation: string, err: unknown): StorageError {
  const code = (err as { code?: unknown } | null)?.code;
  return new StorageError(operation, typeof code === 'string' && /^[A-Z0-9_]{1,32}$/.test(code) ? code : 'Error');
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
