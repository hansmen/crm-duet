import { EventEmitter } from 'node:events';
import { HttpException } from '@nestjs/common';
import type { ExecutionContext } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { describe, expect, it, vi } from 'vitest';
import type { Env } from '../config/env.schema.js';
import type { StorageOptions } from '../storage/storage.driver.js';
import { UPLOAD_BODY_TIMEOUT_MS, UploadSlotsGuard } from './upload-slots.guard.js';

const limits: Record<string, number> = { ATTACHMENT_UPLOADS_PER_USER: 2, ATTACHMENT_UPLOADS_PER_INSTANCE: 8 };
const config = { get: (key: string) => limits[key] } as unknown as ConfigService<Env, true>;
const storage = { maxBytes: 1024 } as StorageOptions;

function request(state: { resClosed?: boolean; socketDestroyed?: boolean } = {}) {
  const res = Object.assign(new EventEmitter(), { destroyed: false, closed: state.resClosed ?? false, setHeader: vi.fn() });
  const req = Object.assign(new EventEmitter(), {
    headers: { 'content-length': '100' },
    auth: { userId: 'u1' },
    socket: { destroyed: state.socketDestroyed ?? false },
    destroy: vi.fn(),
  });
  const context = { switchToHttp: () => ({ getRequest: () => req, getResponse: () => res }) } as unknown as ExecutionContext;
  return { req, res, context };
}

describe('UploadSlotsGuard (CRM-008 security re-review M1-r2)', () => {
  it('refuses a request whose connection closed while the earlier guards ran, and takes no slot', () => {
    const guard = new UploadSlotsGuard(config, storage);
    for (const state of [{ resClosed: true }, { socketDestroyed: true }]) {
      const { context } = request(state);
      expect(() => guard.canActivate(context)).toThrow(HttpException);
    }
    expect(guard.inFlight).toBe(0);
  });

  it('destroys a request whose body did not arrive by the absolute deadline, and releases the slot exactly once on close', () => {
    vi.useFakeTimers();
    try {
      const guard = new UploadSlotsGuard(config, storage);
      const { req, res, context } = request();
      expect(guard.canActivate(context)).toBe(true);
      expect(guard.inFlight).toBe(1);
      vi.advanceTimersByTime(UPLOAD_BODY_TIMEOUT_MS - 1);
      expect(req.destroy).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(req.destroy).toHaveBeenCalledOnce();
      res.emit('close');
      res.emit('close');
      expect(guard.inFlight).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('clears the deadline once the body has arrived: a slow handler after that is never cut off', () => {
    vi.useFakeTimers();
    try {
      const guard = new UploadSlotsGuard(config, storage);
      const { req, res, context } = request();
      guard.canActivate(context);
      req.emit('end');
      vi.advanceTimersByTime(UPLOAD_BODY_TIMEOUT_MS * 5);
      expect(req.destroy).not.toHaveBeenCalled();
      expect(guard.inFlight).toBe(1);
      res.emit('close');
      expect(guard.inFlight).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
