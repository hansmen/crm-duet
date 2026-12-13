import { NotFoundException, type PipeTransform } from '@nestjs/common';
import { isUuidShaped } from './uuid.js';

/**
 * Path parameter that must be a UUID, or else is "not found" (404, never 400): a malformed id of a resource gives the
 * same answer as an unknown or foreign one (tenant-isolation, point 5; no enumeration oracle, ADR 0004).
 * A UUID is returned in lower case (the canonical form PostgreSQL returns, so comparisons and lock keys agree).
 * `aliases` are literal values accepted as they are (exact, case-sensitive match), e.g. `['me']`.
 * Put it BEFORE `@Body()` in the handler's parameter list so that a malformed id wins over a body validation error.
 */
export class UuidOrNotFoundPipe implements PipeTransform<unknown, string> {
  constructor(
    private readonly message: string,
    private readonly aliases: readonly string[] = [],
  ) {}

  transform(value: unknown): string {
    if (typeof value === 'string') {
      if (this.aliases.includes(value)) return value;
      if (isUuidShaped(value)) return value.toLowerCase();
    }
    throw new NotFoundException(this.message);
  }
}
