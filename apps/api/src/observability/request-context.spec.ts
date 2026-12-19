import { getRequestId, REQUEST_ID_PATTERN, resolveRequestId, runWithRequestId } from './request-context.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

describe('request IDs (CRM-048)', () => {
  it('AC4 keeps a well-formed inbound ID', () => {
    for (const id of ['abc', 'req-123', 'a.b_c:d-e', 'x'.repeat(128), '0f8fad5b-d9cb-469f-a165-70867728950e']) {
      expect(resolveRequestId(id)).toBe(id);
    }
  });

  it('AC5 replaces a missing or malformed inbound ID by a UUID', () => {
    for (const bad of [undefined, '', 'x'.repeat(129), 'has space', 'a\r\nSet-Cookie: x=y', 'a\nb', 'semi;colon', 'a,b', 'ünï', ['a', 'b']]) {
      expect(resolveRequestId(bad)).toMatch(UUID);
    }
    expect(REQUEST_ID_PATTERN.test('abc\n')).toBe(false); // `$` must not accept a trailing newline
  });

  it('AC8 concurrent requests keep their own ID across awaits', async () => {
    const seen = await Promise.all(
      Array.from({ length: 50 }, (_, i) =>
        runWithRequestId(`req-${i}`, async () => {
          const before = getRequestId();
          await new Promise((resolve) => setTimeout(resolve, Math.random() * 10));
          await Promise.resolve();
          return [before, getRequestId()];
        }),
      ),
    );
    seen.forEach(([before, after], i) => {
      expect(before).toBe(`req-${i}`);
      expect(after).toBe(`req-${i}`);
    });
    expect(getRequestId()).toBeUndefined();
  });
});
