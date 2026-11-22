import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

/**
 * Optional SMS delivery for phone-number OTP authentication.
 *
 * The NFSG deployment currently sends mobile OTPs by email (Resend) because no
 * SMS gateway is provisioned. When `SMS_ENABLED=true` and the Termii-compatible
 * credentials are present, phone authentication switches to a real SMS to the
 * number being authenticated. No lookup of the NFSG database happens before the
 * OTP is sent, so the delivery path never reveals whether a number exists.
 */
@Injectable()
export class SmsService {
  private readonly logger = new Logger(SmsService.name);
  private readonly apiUrl: string;
  private readonly apiKey?: string;
  private readonly senderId: string;
  private readonly channel: string;

  constructor(private config: ConfigService) {
    this.apiUrl = (config.get('SMS_API_URL') || 'https://api.ng.termii.com/api/sms/send').trim();
    this.apiKey = config.get('SMS_API_KEY')?.trim();
    this.senderId = (config.get('SMS_SENDER_ID') || 'NFSG').trim();
    this.channel = (config.get('SMS_CHANNEL') || 'dnd').trim();
  }

  /** True only when a provider is fully configured and explicitly enabled. */
  get enabled(): boolean {
    return this.config.get('SMS_ENABLED') === 'true' && !!this.apiKey;
  }

  async sendOtp(phoneE164: string, code: string, expiresInMinutes: number): Promise<boolean> {
    if (!this.enabled) return false;

    try {
      const response = await fetch(this.apiUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          api_key: this.apiKey,
          to: phoneE164,
          from: this.senderId,
          sms: `Your NFSG verification code is ${code}. It expires in ${expiresInMinutes} minutes. Never share this code.`,
          type: 'plain',
          channel: this.channel,
        }),
      });

      if (!response.ok) {
        this.logger.warn(`SMS gateway rejected an OTP (HTTP ${response.status})`);
        return false;
      }
      return true;
    } catch (error) {
      this.logger.error(`SMS gateway error: ${(error as Error).message}`);
      return false;
    }
  }
}
