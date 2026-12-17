// Node's ICU knows the active ISO 4217 codes; no hand-kept list and no dependency (CRM-040 D7).
const CURRENCIES: ReadonlySet<string> = new Set(Intl.supportedValuesOf('currency'));

/** True for an upper-case ISO 4217 code known to the runtime (`USD`, `EUR`, `UAH`, `JPY`); false for `usd`, `ABC`, `US`. */
export const isIsoCurrency = (code: string): boolean => CURRENCIES.has(code);
