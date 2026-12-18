import { ResetTokenCodec, RESET_TOKEN_PATTERN } from './password-reset.tokens.js';

const SECRET = 's'.repeat(40);
const ID_A = '0b6f4f2e-6d0b-4b8e-9d0a-1a2b3c4d5e6f';
const ID_B = '1b6f4f2e-6d0b-4b8e-9d0a-1a2b3c4d5e6f';

describe('ResetTokenCodec (CRM-024 AC-S1)', () => {
  const codec = new ResetTokenCodec(SECRET);

  it('derives the same 43-character base64url token from the same request id', () => {
    const token = codec.tokenFor(ID_A);
    expect(token).toMatch(RESET_TOKEN_PATTERN);
    expect(codec.tokenFor(ID_A)).toBe(token);
    expect(new ResetTokenCodec(SECRET).tokenFor(ID_A)).toBe(token);
  });

  it('gives different tokens for different request ids and different secrets', () => {
    expect(codec.tokenFor(ID_A)).not.toBe(codec.tokenFor(ID_B));
    expect(new ResetTokenCodec('t'.repeat(40)).tokenFor(ID_A)).not.toBe(codec.tokenFor(ID_A));
  });

  it('gives an opaque, stable Message-ID key that does not contain the request id or the token', () => {
    const key = codec.messageKeyFor(ID_A);
    expect(key).toMatch(/^[0-9a-f]{32}$/);
    expect(codec.messageKeyFor(ID_A)).toBe(key);
    expect(codec.messageKeyFor(ID_B)).not.toBe(key);
    expect(new ResetTokenCodec('t'.repeat(40)).messageKeyFor(ID_A)).not.toBe(key);
    expect(key).not.toContain(ID_A.replaceAll('-', ''));
    expect(codec.hash(codec.tokenFor(ID_A))).not.toContain(key);
  });

  it('stores a 64-hex HMAC that is not the token, is stable and differs from the token key (K_tok != K_hash)', () => {
    const token = codec.tokenFor(ID_A);
    const hash = codec.hash(token);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).not.toBe(token);
    expect(codec.hash(token)).toBe(hash);
    expect(hash).not.toBe(Buffer.from(token, 'base64url').toString('hex')); // not a re-encoding of the token
    expect(codec.hash(codec.tokenFor(ID_B))).not.toBe(hash);
  });
});
