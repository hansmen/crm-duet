import { isIsoCurrency } from './currency.js';

describe('isIsoCurrency (D7)', () => {
  it.each(['USD', 'EUR', 'UAH', 'JPY', 'GBP'])('%s is an ISO 4217 code', (code) => {
    expect(isIsoCurrency(code)).toBe(true);
  });

  it.each(['ABC', 'usd', 'US', 'USDX', '', 'U1D', 'XXXX'])('%j is not', (code) => {
    expect(isIsoCurrency(code)).toBe(false);
  });
});
