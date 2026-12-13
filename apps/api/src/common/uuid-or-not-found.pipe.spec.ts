import { NotFoundException, type PipeTransform } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { UuidOrNotFoundPipe } from './uuid-or-not-found.pipe.js';

describe('UuidOrNotFoundPipe', () => {
  const pipe: PipeTransform<unknown, string> = new UuidOrNotFoundPipe('Member not found', ['me']);

  it('passes a UUID through in lower case', () => {
    const id = randomUUID();
    expect(pipe.transform(id, { type: 'param' })).toBe(id);
    expect(pipe.transform(id.toUpperCase(), { type: 'param' })).toBe(id);
  });

  it('passes an alias through as is (exact match only)', () => {
    expect(pipe.transform('me', { type: 'param' })).toBe('me');
  });

  it.each(['ME', 'Me', 'me ', ' me', 'abc', '123', '', "'; DROP TABLE x;--", `${randomUUID()}x`, 'null', '../auth/me', '\u0000'])(
    'answers 404 with the given message for %j',
    (value) => {
      expect(() => pipe.transform(value, { type: 'param' })).toThrow(new NotFoundException('Member not found'));
    },
  );

  it('answers 404 for a non-string value', () => {
    expect(() => pipe.transform(undefined, { type: 'param' })).toThrow(NotFoundException);
    expect(() => pipe.transform(['a'], { type: 'param' })).toThrow(NotFoundException);
  });

  it('works without aliases: "me" is then not found', () => {
    const plain = new UuidOrNotFoundPipe('Contact not found');
    expect(() => plain.transform('me')).toThrow('Contact not found');
  });
});
