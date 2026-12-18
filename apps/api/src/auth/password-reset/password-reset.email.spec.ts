import { buildResetEmail, fromDomain, resetLink } from './password-reset.email.js';

const TOKEN = 'A'.repeat(43);
const base = {
  to: 'alice@acme.test',
  messageKey: 'abc123def456abc123def456abc123de',
  token: TOKEN,
  baseUrl: 'https://crm.example.com/reset-password',
  ttlMinutes: 30,
  from: 'CRM <no-reply@crm.local>',
};

describe('password reset email', () => {
  it('AC-S2 puts the token in the URL fragment, never in the query', () => {
    expect(resetLink(base.baseUrl, TOKEN)).toBe(`https://crm.example.com/reset-password#token=${TOKEN}`);
    const mail = buildResetEmail(base);
    expect(mail.text).toContain(`https://crm.example.com/reset-password#token=${TOKEN}`);
    expect(mail.html).toContain(`reset-password#token=${TOKEN}`);
    expect(mail.text).not.toMatch(/\?token=|\?.*token/);
  });

  it('is addressed to the user with a stable Message-ID and the configured From', () => {
    const mail = buildResetEmail(base);
    expect(mail).toMatchObject({
      from: 'CRM <no-reply@crm.local>',
      to: 'alice@acme.test',
      subject: 'Reset your CRM password',
      messageId: '<pwreset-abc123def456abc123def456abc123de@crm.local>',
    });
    expect(buildResetEmail(base).messageId).toBe(mail.messageId);
    expect(mail.text).toContain('valid for 30 minutes');
    expect(mail.text).not.toContain('alice');
  });

  it.each([
    ['CRM <no-reply@crm.local>', 'crm.local'],
    ['no-reply@mail.example.com', 'mail.example.com'],
    ['garbage', 'crm.local'],
  ])('takes the Message-ID domain from %j', (from, domain) => {
    expect(fromDomain(from)).toBe(domain);
  });
});
