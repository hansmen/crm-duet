import { PasswordHasher, ARGON2_OPTIONS } from './password-hasher.js';

describe('PasswordHasher', () => {
  const hasher = new PasswordHasher();

  beforeAll(async () => {
    await hasher.onModuleInit();
  });

  it('AC1.4 produces an Argon2id PHC string with the ADR 0003 parameters', async () => {
    const hash = await hasher.hash('correct horse battery');
    expect(hash.startsWith('$argon2id$v=19$m=19456,t=2,p=1$')).toBe(true);
    expect(hash).not.toContain('correct horse battery');
    expect(ARGON2_OPTIONS).toEqual({ memoryCost: 19456, timeCost: 2, parallelism: 1 });
  });

  it('salts: the same password hashes differently each time', async () => {
    expect(await hasher.hash('correct horse battery')).not.toBe(await hasher.hash('correct horse battery'));
  });

  it('verifies the right password and rejects a wrong one', async () => {
    const hash = await hasher.hash('correct horse battery');
    expect(await hasher.verify(hash, 'correct horse battery')).toBe(true);
    expect(await hasher.verify(hash, 'correct horse batterY')).toBe(false);
    expect(await hasher.verify(hash, '')).toBe(false);
  });

  it('AC1.19 NFC and NFD forms of the same password are equivalent (NFKC)', async () => {
    const nfc = 'pässwörd-long'; // precomposed
    const nfd = nfc.normalize('NFD');
    expect(nfc).not.toBe(nfd);
    const hash = await hasher.hash(nfc);
    expect(await hasher.verify(hash, nfd)).toBe(true);
  });

  it('does not trim the password', async () => {
    const hash = await hasher.hash('  spaced out pw  ');
    expect(await hasher.verify(hash, '  spaced out pw  ')).toBe(true);
    expect(await hasher.verify(hash, 'spaced out pw')).toBe(false);
  });

  it('AC2.6 verify(null, ...) runs against a dummy hash with the same parameters and is never true', async () => {
    expect(await hasher.verify(null, 'anything at all')).toBe(false);
    const dummy = (hasher as unknown as { dummyHash: string }).dummyHash;
    expect(dummy.startsWith('$argon2id$v=19$m=19456,t=2,p=1$')).toBe(true);
  });

  it('a corrupted stored hash verifies as false instead of throwing', async () => {
    expect(await hasher.verify('not-a-hash', 'whatever')).toBe(false);
    expect(await hasher.verify('', 'whatever')).toBe(false);
  });

  it('accepts custom (cheap) options for tests', async () => {
    const cheap = new PasswordHasher({ memoryCost: 8, timeCost: 1, parallelism: 1 });
    const hash = await cheap.hash('correct horse battery');
    expect(hash).toContain('m=8,t=1,p=1');
    expect(await cheap.verify(hash, 'correct horse battery')).toBe(true);
  });
});
