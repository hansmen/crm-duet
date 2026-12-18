import { Global, Module } from '@nestjs/common';
import { MAIL_TRANSPORT } from './mail.transport.js';
import { SmtpMailTransport } from './smtp-mail.transport.js';

@Global()
@Module({
  providers: [SmtpMailTransport, { provide: MAIL_TRANSPORT, useExisting: SmtpMailTransport }],
  exports: [MAIL_TRANSPORT],
})
export class MailModule {}
