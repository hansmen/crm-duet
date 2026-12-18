import { createHmac } from 'node:crypto';

const TOKEN_LABEL = 'crm/password-reset/token/v1';
const HASH_LABEL = 'crm/password-reset/hash/v1';
const MESSAGE_LABEL = 'crm/password-reset/message-id/v1';

/** A reset token as it appears in the link: base64url of a 32-byte HMAC, 43 characters. */
export const RESET_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

const hmac = (key: Buffer | string, data: string): Buffer => createHmac('sha256', key).update(data).digest();

/**
 * Design D2. The token is a pure function of the request id: `base64url(HMAC(K_tok, requestId))`, so a retried job
 * sends the same link and the raw token never has to be stored or put in the queue (the payload holds only the
 * request id). The database keeps `HMAC(K_hash, token)`. The keys derive from one secret (PASSWORD_RESET_SECRET, or JWT_REFRESH_SECRET when it is not set) with distinct
 * labels, so the stored hash cannot be turned back into a token and a token cannot be computed from a hash.
 */
export class ResetTokenCodec {
  private readonly tokenKey: Buffer;
  private readonly hashKey: Buffer;
  private readonly messageKey: Buffer;

  constructor(secret: string) {
    this.tokenKey = hmac(secret, TOKEN_LABEL);
    this.hashKey = hmac(secret, HASH_LABEL);
    this.messageKey = hmac(secret, MESSAGE_LABEL);
  }

  tokenFor(requestId: string): string {
    return hmac(this.tokenKey, requestId).toString('base64url');
  }

  /**
   * Opaque, stable value for the email's `Message-ID` header: the same for every retry of one request, but it does not
   * reveal the request id (headers travel through third-party mail servers; the request id is the input of the token).
   */
  messageKeyFor(requestId: string): string {
    return hmac(this.messageKey, requestId).toString('hex').slice(0, 32);
  }

  /** What the database stores: 64 hex characters. */
  hash(token: string): string {
    return hmac(this.hashKey, token).toString('hex');
  }
}
