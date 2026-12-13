import { AuthResult, LoginBody, RegisterBody, codePoints } from './auth.schemas.js';

const PW = 'correct horse battery';
const fields = (result: { success: boolean; error?: { issues: { path: PropertyKey[] }[] } }) =>
  new Set(result.error?.issues.map((i) => String(i.path[0])));

describe('codePoints', () => {
  it('counts an emoji as one', () => {
    expect(codePoints('🔑🔑')).toBe(2);
    expect('🔑🔑'.length).toBe(4);
    expect(codePoints('')).toBe(0);
  });
});

describe('RegisterBody', () => {
  it('AC1.7 normalizes the email (trim + lowercase)', () => {
    const parsed = RegisterBody.parse({ email: '  Alice@ACME.test ', password: PW });
    expect(parsed).toEqual({ email: 'alice@acme.test', password: PW });
  });

  it('accepts plus-addresses and dots', () => {
    expect(RegisterBody.parse({ email: 'john.doe+crm@acme.test', password: PW }).email).toBe(
      'john.doe+crm@acme.test',
    );
  });

  it.each(['', '   ', 'not-an-email', 'a@', 'a b@acme.test', 'x@localhost', 'élodie@example.test', 123, null, ['a@b.test'], {}, undefined])(
    'AC1.14 rejects email %j with an issue on email',
    (email) => {
      const result = RegisterBody.safeParse({ email, password: PW });
      expect(result.success).toBe(false);
      expect(fields(result)).toEqual(new Set(['email']));
    },
  );

  it('security #1 rejects a raw email over 320 characters even if it trims to a valid address', () => {
    const padded = `${' '.repeat(400)}victim@example.com`;
    expect(LoginBody.safeParse({ email: padded, password: 'x' }).success).toBe(false);
    expect(RegisterBody.safeParse({ email: padded, password: PW }).success).toBe(false);
    expect(LoginBody.safeParse({ email: `${' '.repeat(300)}victim@example.com`, password: 'x' }).success).toBe(true);
  });

  it('AC1.14 rejects an email longer than 254 characters after normalization (255) and accepts 254', () => {
    const local = 'a'.repeat(64);
    const domain = (n: number) => `${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(n - 128)}`;
    const mk = (total: number) => `${local}@${domain(total - 65)}`;
    // build exact lengths: 255 and 254
    const e255 = `${mk(255)}`;
    const e254 = `${mk(254)}`;
    expect(e255.length).toBe(255);
    expect(e254.length).toBe(254);
    expect(RegisterBody.safeParse({ email: e255.replace(/^a/, 'A'), password: PW }).success).toBe(false);
    expect(RegisterBody.safeParse({ email: e254, password: PW }).success).toBe(true);
  });

  it.each([undefined, null, 123, ['x'], {}, true, '123456789', 'a'.repeat(9), ''])(
    'AC1.15 rejects password %j with an issue on password',
    (password) => {
      const result = RegisterBody.safeParse({ email: 'a@acme.test', password });
      expect(result.success).toBe(false);
      expect(fields(result)).toEqual(new Set(['password']));
    },
  );

  it('AC1.16 accepts 10 and 128 code points, rejects 129', () => {
    expect(RegisterBody.safeParse({ email: 'a@acme.test', password: 'x'.repeat(10) }).success).toBe(true);
    expect(RegisterBody.safeParse({ email: 'a@acme.test', password: 'x'.repeat(128) }).success).toBe(true);
    expect(RegisterBody.safeParse({ email: 'a@acme.test', password: 'x'.repeat(129) }).success).toBe(false);
  });

  it('AC1.17 never trims the password', () => {
    expect(RegisterBody.parse({ email: 'a@acme.test', password: '  pass phrase 12  ' }).password).toBe(
      '  pass phrase 12  ',
    );
    expect(RegisterBody.safeParse({ email: 'a@acme.test', password: '    short  ' }).success).toBe(true);
  });

  it('AC1.18 counts code points, not UTF-16 units', () => {
    const nine = '🔑'.repeat(5) + 'abcd'; // 9 code points, 14 UTF-16 units
    expect(nine.length).toBeGreaterThanOrEqual(10);
    expect(RegisterBody.safeParse({ email: 'a@acme.test', password: nine }).success).toBe(false);
    expect(RegisterBody.safeParse({ email: 'a@acme.test', password: 'pässwörd-日本語-🔑🔑' }).success).toBe(true);
    expect(RegisterBody.safeParse({ email: 'a@acme.test', password: '🔑'.repeat(128) }).success).toBe(true);
    expect(RegisterBody.safeParse({ email: 'a@acme.test', password: '🔑'.repeat(129) }).success).toBe(false);
  });

  it('AC1.20 rejects a 10 000 character password', () => {
    expect(RegisterBody.safeParse({ email: 'a@acme.test', password: 'x'.repeat(10_000) }).success).toBe(false);
  });

  it('AC1.12 an absent or empty body names both fields', () => {
    for (const body of [undefined, {}]) {
      const result = RegisterBody.safeParse(body);
      expect(result.success).toBe(false);
      expect(fields(result)).toEqual(new Set(['email', 'password']));
    }
    expect(RegisterBody.safeParse(null).success).toBe(false);
  });

  it('AC1.21 strips unknown keys (mass assignment)', () => {
    const parsed = RegisterBody.parse({
      email: 'a@acme.test',
      password: PW,
      id: 'x',
      role: 'admin',
      workspaceId: 'w',
      passwordHash: 'h',
      name: 'Evil',
    });
    expect(Object.keys(parsed).sort()).toEqual(['email', 'password']);
  });
});

describe('LoginBody', () => {
  it('AC2.2 normalizes the email', () => {
    expect(LoginBody.parse({ email: '  ALICE@Acme.Test ', password: 'x' }).email).toBe('alice@acme.test');
  });

  it('AC2.7 a short password is valid shape (it will be a 401, not a 400)', () => {
    expect(LoginBody.safeParse({ email: 'a@acme.test', password: 'short' }).success).toBe(true);
    expect(LoginBody.safeParse({ email: 'a@acme.test', password: 'x' }).success).toBe(true);
  });

  it.each([undefined, null, 5, ['x'], {}, '', 'x'.repeat(129), 'x'.repeat(10_000), '🔑'.repeat(129)])(
    'AC2.7 rejects password %j',
    (password) => {
      const result = LoginBody.safeParse({ email: 'a@acme.test', password });
      expect(result.success).toBe(false);
      expect(fields(result)).toEqual(new Set(['password']));
    },
  );

  it('AC2.7 accepts exactly 128 code points', () => {
    expect(LoginBody.safeParse({ email: 'a@acme.test', password: '🔑'.repeat(128) }).success).toBe(true);
  });

  it.each([undefined, {}])('AC2.7 body %j names both fields', (body) => {
    const result = LoginBody.safeParse(body);
    expect(fields(result)).toEqual(new Set(['email', 'password']));
  });

  it('AC2.8 the same malformed shape gives the same issues regardless of the email being registered', () => {
    const a = LoginBody.safeParse({ email: 'known@acme.test', password: '' });
    const b = LoginBody.safeParse({ email: 'unknown@acme.test', password: '' });
    expect(a.error?.issues).toEqual(b.error?.issues);
  });
});

describe('AuthResult', () => {
  it('describes the response shape', () => {
    const ok = {
      user: { id: '0b6f4f2e-6d0b-4b8e-9d0a-1a2b3c4d5e6f', email: 'a@acme.test', createdAt: new Date().toISOString() },
      workspaces: [{ id: '7c1e4f2e-6d0b-4b8e-9d0a-1a2b3c4d5e6f', name: 'Personal workspace', role: 'owner' }],
    };
    expect(AuthResult.safeParse(ok).success).toBe(true);
    expect(AuthResult.safeParse({ ...ok, workspaces: [{ ...ok.workspaces[0], role: 'god' }] }).success).toBe(false);
  });
});
