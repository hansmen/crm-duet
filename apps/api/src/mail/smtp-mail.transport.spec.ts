import { ConfigService } from '@nestjs/config';
import { createTransport } from 'nodemailer';
import type { Env } from '../config/env.schema.js';
import { SmtpMailTransport } from './smtp-mail.transport.js';

vi.mock('nodemailer', () => ({ createTransport: vi.fn(() => ({ sendMail: vi.fn(), close: vi.fn() })) }));

const build = (env: Partial<Env>) =>
  new SmtpMailTransport(new ConfigService<Env, true>({ SMTP_HOST: 'smtp.example.com', SMTP_PORT: 587, SMTP_SECURE: false, ...env }));
const lastOptions = () => vi.mocked(createTransport).mock.calls.at(-1)![0] as { requireTLS?: boolean; secure?: boolean };

describe('SmtpMailTransport TLS (CRM-024 security review)', () => {
  it('requires STARTTLS in production when the connection is not already TLS', () => {
    build({ NODE_ENV: 'production', SMTP_SECURE: false });
    expect(lastOptions()).toMatchObject({ secure: false, requireTLS: true });
  });

  it('does not force it for implicit TLS in production, nor outside production (Mailpit has no TLS)', () => {
    build({ NODE_ENV: 'production', SMTP_SECURE: true });
    expect(lastOptions()).toMatchObject({ secure: true, requireTLS: false });
    build({ NODE_ENV: 'development', SMTP_SECURE: false });
    expect(lastOptions()).toMatchObject({ secure: false, requireTLS: false });
    build({ NODE_ENV: 'test', SMTP_SECURE: false });
    expect(lastOptions().requireTLS).toBe(false);
  });
});
