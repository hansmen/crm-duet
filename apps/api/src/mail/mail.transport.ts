/** Injection token of the mail transport; tests replace it with a fake. */
export const MAIL_TRANSPORT = Symbol('MAIL_TRANSPORT');

export interface MailMessage {
  /** Full `From` header, e.g. `CRM <no-reply@crm.local>`. */
  from: string;
  to: string;
  subject: string;
  text: string;
  html: string;
  /** Value of the `Message-ID` header, with angle brackets. */
  messageId: string;
}

export interface MailTransport {
  /** Resolves when the SMTP server accepted the message; rejects otherwise (the job is retried). */
  send(message: MailMessage): Promise<void>;
}
