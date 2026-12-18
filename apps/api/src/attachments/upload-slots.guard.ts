import { CanActivate, ExecutionContext, HttpException, HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Response } from 'express';
import type { AuthenticatedRequest } from '../auth/current-auth.decorator.js';
import type { Env } from '../config/env.schema.js';
import { STORAGE_OPTIONS, type StorageOptions } from '../storage/storage.driver.js';

/** Multipart framing (boundary, part headers) allowed on top of the largest file. */
export const MULTIPART_OVERHEAD_BYTES = 64 * 1024;
const RETRY_AFTER_SECONDS = 5;
/** A slot is held at most this long: a client that sends the body slower is cut off (slowloris, ADR 0012 point 8). */
export const UPLOAD_BODY_TIMEOUT_MS = 60_000;

/**
 * Protects the memory of the instance (CRM-008 security fix, ADR 0012 point 8): an upload is buffered in memory by multer, so the
 * number of uploads being READ at the same moment is bounded per user (429) and per instance (503 + `Retry-After`). It runs
 * as a route guard, i.e. BEFORE the multer interceptor reads the body (and after authentication, the membership check and
 * the write rate limit). Before a slot is taken, `Content-Length` is checked: missing -> 411, not a number -> 400,
 * larger than the file limit + multipart overhead -> 413, all without reading the body. The slot is released when the
 * response is finished OR the connection closes (`close` fires for both, also for an aborted request), exactly once. A
 * connection that closed while the earlier (async) guards ran never emits `close` again, so it is refused before a slot is
 * taken, and checked once more after the listener is attached (no event can fire in between: the code is synchronous).
 */
@Injectable()
export class UploadSlotsGuard implements CanActivate {
  private readonly logger = new Logger(UploadSlotsGuard.name);
  private readonly perUser = new Map<string, number>();
  private total = 0;

  constructor(
    private readonly config: ConfigService<Env, true>,
    @Inject(STORAGE_OPTIONS) private readonly storage: StorageOptions,
  ) {}

  canActivate(context: ExecutionContext): boolean {
    const http = context.switchToHttp();
    const req = http.getRequest<AuthenticatedRequest>();
    const res = http.getResponse<Response>();

    const header = req.headers['content-length'];
    if (header === undefined) throw new HttpException('Content-Length is required', HttpStatus.LENGTH_REQUIRED);
    if (!/^\d+$/.test(header)) throw new HttpException('Invalid Content-Length', HttpStatus.BAD_REQUEST);
    if (Number(header) > this.storage.maxBytes + MULTIPART_OVERHEAD_BYTES) throw new HttpException('File is too large', HttpStatus.PAYLOAD_TOO_LARGE);

    if (res.destroyed || res.closed || req.socket.destroyed) throw new HttpException('Connection closed', HttpStatus.BAD_REQUEST);
    const userId = req.auth?.userId;
    if (!userId) return true; // the access token guard answers 401 before this one; fail open here is never reached
    const perUserMax = this.config.get('ATTACHMENT_UPLOADS_PER_USER', { infer: true });
    const perInstanceMax = this.config.get('ATTACHMENT_UPLOADS_PER_INSTANCE', { infer: true });
    if ((this.perUser.get(userId) ?? 0) >= perUserMax) {
      res.setHeader('Retry-After', String(RETRY_AFTER_SECONDS));
      throw new HttpException('Too many uploads in progress, try again later', HttpStatus.TOO_MANY_REQUESTS);
    }
    if (this.total >= perInstanceMax) {
      res.setHeader('Retry-After', String(RETRY_AFTER_SECONDS));
      this.logger.warn(`Upload refused: ${this.total} uploads in progress on this instance`);
      throw new HttpException('The server is busy, try again later', HttpStatus.SERVICE_UNAVAILABLE);
    }
    this.perUser.set(userId, (this.perUser.get(userId) ?? 0) + 1);
    this.total += 1;
    let released = false;
    const release = (): void => {
      if (released) return;
      released = true;
      this.total -= 1;
      const left = (this.perUser.get(userId) ?? 1) - 1;
      if (left <= 0) this.perUser.delete(userId);
      else this.perUser.set(userId, left);
    };
    // Absolute deadline for receiving the body (not an idle timeout): cleared once the body has arrived, so a slow
    // storage write or DB call after that never cuts the request off. Destroying the request fires `close` -> release.
    const deadline = setTimeout(() => req.destroy(), UPLOAD_BODY_TIMEOUT_MS);
    deadline.unref();
    const clear = (): void => clearTimeout(deadline);
    req.once('end', clear);
    res.once('close', () => {
      clear();
      release();
    });
    if (res.destroyed || res.closed || req.socket.destroyed) {
      clear();
      release();
    }
    return true;
  }

  /** Uploads being read right now (tests). */
  get inFlight(): number {
    return this.total;
  }
}
