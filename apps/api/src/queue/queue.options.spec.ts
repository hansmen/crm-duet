import { buildJobOptions, REMOVE_ON_FAIL_AGE_SECONDS } from './queue.options.js';

describe('buildJobOptions (CRM-024 AC-J8, D10)', () => {
  it('retries with exponential backoff, drops completed jobs and keeps failed ones for at most a day', () => {
    expect(buildJobOptions({ attempts: 5, backoffMs: 5000 })).toEqual({
      attempts: 5,
      backoff: { type: 'exponential', delay: 5000 },
      removeOnComplete: true,
      removeOnFail: { age: 86_400 },
    });
    expect(REMOVE_ON_FAIL_AGE_SECONDS).toBe(86_400);
  });
});
