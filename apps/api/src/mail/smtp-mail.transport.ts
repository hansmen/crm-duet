import { Injectable, OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createTransport, type Transporter } from 'nodemailer';
import type { Env } from '../config/env.schema.js';
import type { MailMessage, MailTransport } from './mail.transport.js';

const TIMEOUT_MS = 10_000;

/** SMTP through nodemailer (Mailpit locally and in CI). */
@Injectable()
export class SmtpMailTransport implements MailTransport, OnApplicationShutdown {
  private readonly transporter: Transporter;

  constructor(config: ConfigService<Env, true>) {
    const secure = config.get('SMTP_SECURE', { infer: true });
    const user = config.get('SMTP_USER', { infer: true });
    const pass = config.get('SMTP_PASS', { infer: true });
    this.transporter = createTransport({
      host: config.get('SMTP_HOST', { infer: true }),
      port: config.get('SMTP_PORT', { infer: true }),
      secure,
      // Production never sends a reset link over plain SMTP: with SMTP_SECURE=false the connection must upgrade (STARTTLS).
      requireTLS: !secure && config.get('NODE_ENV', { infer: true }) === 'production',
      auth: user !== undefined && pass !== undefined ? { user, pass } : undefined,
      connectionTimeout: TIMEOUT_MS,
      greetingTimeout: TIMEOUT_MS,
      socketTimeout: TIMEOUT_MS,
    });
  }

  async send(message: MailMessage): Promise<void> {
    await this.transporter.sendMail(message);
  }

  /** After the queue worker (closed in onModuleDestroy) has finished its job, which may still be sending. */
  onApplicationShutdown(): void {
    this.transporter.close();
  }
}
