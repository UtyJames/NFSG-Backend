import { Global, Module } from '@nestjs/common';
import { EmailProviderService } from './email-provider.service';
import { MailService } from './mail.service';

@Global()
@Module({
  providers: [EmailProviderService, MailService],
  exports: [EmailProviderService, MailService],
})
export class MailModule {}
