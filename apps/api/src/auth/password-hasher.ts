import { Injectable, OnModuleInit } from '@nestjs/common';
import { hash, verify } from '@node-rs/argon2';
import { randomBytes } from 'node:crypto';

/**
 * Argon2id parameters from ADR 0003 (OWASP minimum: 19 MiB, 2 iterations, 1 lane).
 * `algorithm` is deliberately not passed: Argon2id is the default, and `Algorithm` is an ambient
 * `const enum` that cannot be imported under `isolatedModules`.
 */
export const ARGON2_OPTIONS = { memoryCost: 19456, timeCost: 2, parallelism: 1 } as const;

export type Argon2Options = { memoryCost: number; timeCost: number; parallelism: number };

/** Password hashing. Passwords are NFKC-normalized (BR3) but never trimmed. */
@Injectable()
export class PasswordHasher implements OnModuleInit {
  private dummyHash = '';

  constructor(private readonly options: Argon2Options = ARGON2_OPTIONS) {}

  /** Computed once at startup, so the first "unknown email" login costs the same as any other (BR6). */
  async onModuleInit(): Promise<void> {
    this.dummyHash = await hash(randomBytes(32).toString('hex'), this.options);
  }

  hash(password: string): Promise<string> {
    return hash(password.normalize('NFKC'), this.options);
  }

  /**
   * Always performs exactly one Argon2 verification. With `stored === null` (no such user, or a user without
   * a password) it verifies against a dummy hash with the same parameters and the result is always false.
   * A malformed stored hash is false, not an error.
   */
  async verify(stored: string | null, password: string): Promise<boolean> {
    const useDummy = stored === null;
    try {
      const ok = await verify(stored ?? this.dummyHash, password.normalize('NFKC'));
      return ok && !useDummy;
    } catch {
      return false;
    }
  }
}
