import type { MailMessage } from '../../mail/mail.transport.js';

export interface ResetEmailInput {
  to: string;
  /** Opaque stable key of the request (`ResetTokenCodec.messageKeyFor`), not the request id. */
  messageKey: string;
  token: string;
  /** `PASSWORD_RESET_URL` (no fragment). */
  baseUrl: string;
  ttlMinutes: number;
  /** `MAIL_FROM`. */
  from: string;
}

/** D11: the token goes into the URL fragment, which browsers never send to a server, a proxy or a Referer. */
export function resetLink(baseUrl: string, token: string): string {
  return `${baseUrl}#token=${token}`;
}

/** Domain of the `From` address (`CRM <no-reply@crm.local>` or `no-reply@crm.local`), for the Message-ID. */
export function fromDomain(from: string): string {
  const match = /@([A-Za-z0-9.-]+)>?\s*$/.exec(from);
  return match?.[1] ?? 'crm.local';
}

const escapeHtml = (value: string): string =>
  value.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);

/** The reset email. Holds no user data except the recipient; the same `Message-ID` for every retry of one request. */
export function buildResetEmail(input: ResetEmailInput): MailMessage {
  const link = resetLink(input.baseUrl, input.token);
  const minutes = `${input.ttlMinutes} minute${input.ttlMinutes === 1 ? '' : 's'}`;
  const text = [
    'Somebody asked to reset the password of your CRM account.',
    '',
    `Open this link to choose a new password (valid for ${minutes}):`,
    link,
    '',
    'If you did not ask for this, ignore this email: your password stays the same.',
  ].join('\n');
  const html =
    `<p>Somebody asked to reset the password of your CRM account.</p>` +
    `<p><a href="${escapeHtml(link)}">Choose a new password</a> (valid for ${minutes}).</p>` +
    `<p>If you did not ask for this, ignore this email: your password stays the same.</p>`;
  return {
    from: input.from,
    to: input.to,
    subject: 'Reset your CRM password',
    text,
    html,
    messageId: `<pwreset-${input.messageKey}@${fromDomain(input.from)}>`,
  };
}
