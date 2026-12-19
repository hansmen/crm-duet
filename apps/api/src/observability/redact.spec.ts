import { maskEmails, redact, REDACTED } from './redact.js';

describe('redact (CRM-048 AC9)', () => {
  it('masks values under sensitive keys, whatever their case or position', () => {
    const out = redact({
      password: 'p1',
      newPassword: 'p2',
      refresh_token: 't',
      Authorization: 'Bearer x',
      cookie: 'a=b',
      'set-cookie': 'c=d',
      apiKey: 'k',
      'api-key': 'k',
      JWT_SECRET: 's',
      keep: 'visible',
    });
    expect(out).toEqual({
      password: REDACTED,
      newPassword: REDACTED,
      refresh_token: REDACTED,
      Authorization: REDACTED,
      cookie: REDACTED,
      'set-cookie': REDACTED,
      apiKey: REDACTED,
      'api-key': REDACTED,
      JWT_SECRET: REDACTED,
      keep: 'visible',
    });
  });

  it('works at any depth up to 5 and inside arrays, and cuts deeper levels', () => {
    const out = redact({ a: { b: [{ c: { password: 'x', ok: 1 } }] } }) as { a: { b: [{ c: Record<string, unknown> }] } };
    expect(out.a.b[0].c).toEqual({ password: REDACTED, ok: 1 });
    const deep = redact({ l1: { l2: { l3: { l4: { l5: { password: 'x' } } } } } });
    expect(JSON.stringify(deep)).toContain('[Truncated]');
    expect(JSON.stringify(deep)).not.toContain('"x"');
  });

  it('masks e-mail values and e-mail addresses inside text', () => {
    expect(redact({ email: 'alice@acme.test', note: 'sent to bob.smith@mail.example.com today' })).toEqual({
      email: 'a***@acme.test',
      note: 'sent to b***@mail.example.com today',
    });
    expect(maskEmails('no address here')).toBe('no address here');
  });

  it('leaves other values and non-plain objects (Error, Date) alone and does not mutate the input', () => {
    const err = new Error('boom');
    const date = new Date(0);
    const input = { n: 1, b: true, nil: null, err, date, password: 'x' };
    const out = redact(input) as Record<string, unknown>;
    expect(out['n']).toBe(1);
    expect(out['nil']).toBeNull();
    expect(out['err']).toBe(err);
    expect(out['date']).toBe(date);
    expect(input.password).toBe('x');
  });
});
