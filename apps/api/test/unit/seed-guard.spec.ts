import { assertSeedAllowed } from '../../prisma/seed-data.js';

describe('assertSeedAllowed', () => {
  it('AC3.9 refuses to seed when NODE_ENV=production', () => {
    expect(() => assertSeedAllowed({ NODE_ENV: 'production' })).toThrow(/production/);
  });

  it.each([undefined, 'development', 'test'])('allows NODE_ENV=%s', (NODE_ENV) => {
    expect(() => assertSeedAllowed({ NODE_ENV })).not.toThrow();
  });
});
