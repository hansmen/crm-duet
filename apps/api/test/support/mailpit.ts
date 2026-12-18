// Helpers for tests that read the mail Mailpit captured (CRM-024). Always filter by the unique recipient: other
// tests (and other people's runs) share the same Mailpit.
import { sleep } from './db.js';

const apiUrl = (): string => (process.env['MAILPIT_API_URL'] ?? 'http://127.0.0.1:8025').replace(/\/$/, '');

export interface MailpitSummary {
  ID: string;
  MessageID: string;
  Subject: string;
  To: { Address: string }[];
}

export interface MailpitMessage extends MailpitSummary {
  Text: string;
  HTML: string;
  From: { Address: string };
}

const toQuery = (address: string): string => `query=${encodeURIComponent(`to:"${address}"`)}`;

/** A unique address, so a test only ever sees its own mail. */
export const uniqueAddress = (label = 'reset'): string =>
  `${label}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}@example.test`;

export async function mailsTo(address: string): Promise<MailpitSummary[]> {
  const res = await fetch(`${apiUrl()}/api/v1/search?${toQuery(address)}`);
  if (!res.ok) throw new Error(`Mailpit search failed: ${res.status}`);
  return ((await res.json()) as { messages: MailpitSummary[] }).messages;
}

export async function readMail(id: string): Promise<MailpitMessage> {
  const res = await fetch(`${apiUrl()}/api/v1/message/${id}`);
  if (!res.ok) throw new Error(`Mailpit message failed: ${res.status}`);
  return (await res.json()) as MailpitMessage;
}

/** Polls (no fixed sleeps) until at least `count` mails to `address` arrived, then returns them; fails at the deadline. */
export async function waitForMails(address: string, count = 1, timeoutMs = 10_000): Promise<MailpitSummary[]> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const found = await mailsTo(address);
    if (found.length >= count) return found;
    if (Date.now() >= deadline) throw new Error(`Expected ${count} mail(s) to ${address}, found ${found.length}`);
    await sleep(100);
  }
}

/** Proves that nothing arrives: waits `graceMs` and then expects no mail at all (use sparingly; it costs `graceMs`). */
export async function expectNoMail(address: string, graceMs = 1500): Promise<void> {
  await sleep(graceMs);
  const found = await mailsTo(address);
  if (found.length > 0) throw new Error(`Expected no mail to ${address}, found ${found.length}`);
}

export async function deleteMailsTo(address: string): Promise<void> {
  await fetch(`${apiUrl()}/api/v1/search?${toQuery(address)}`, { method: 'DELETE' });
}

/** The reset token from the link `…#token=<43 chars>` in a mail body. */
export function tokenFromMail(body: string): string {
  const match = /#token=([A-Za-z0-9_-]{43})(?![A-Za-z0-9_-])/.exec(body);
  if (!match) throw new Error('No reset token in the mail');
  return match[1]!;
}
