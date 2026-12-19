import { logBootWarnings } from './boot-checks.js';

describe('logBootWarnings (CRM-048 AC20)', () => {
  it.each(['development', 'test'] as const)('warns once when NODE_ENV is %s', (NODE_ENV) => {
    const warn = vi.fn();
    logBootWarnings({ NODE_ENV }, { warn });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]![0]).toMatch(/not Secure/);
  });

  it('is silent in production', () => {
    const warn = vi.fn();
    logBootWarnings({ NODE_ENV: 'production' }, { warn });
    expect(warn).not.toHaveBeenCalled();
  });
});
