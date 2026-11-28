import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'crypto';
import * as dns from 'node:dns';
import * as https from 'node:https';

interface PostFormResult {
  ok: boolean;
  status: number;
  jsonData: any;
}

const publicDnsResolver = new dns.Resolver();
publicDnsResolver.setServers(['1.1.1.1', '8.8.8.8']);

function ipv4LookupFallback(
  hostname: string,
  _opts: dns.LookupOptions,
  cb: (err: NodeJS.ErrnoException | null, address: string, family: number) => void,
) {
  dns.lookup(hostname, { family: 4 }, (err, address, family) => {
    if (!err && address) return cb(null, address, family || 4);
    publicDnsResolver.resolve4(hostname, (err2, addresses) => {
      if (err2 || !addresses?.length) return cb(err || err2, '', 4);
      cb(null, addresses[0], 4);
    });
  });
}

/**
 * Optional SMS delivery for phone-number OTP authentication.
 *
 * Supports Twilio Programmable Messaging (`TWILIO_ACCOUNT_SID`,
 * `TWILIO_AUTH_TOKEN` or `TWILIO_API_KEY_SID`/`TWILIO_API_KEY_SECRET`,
 * and `TWILIO_FROM_NUMBER` or `TWILIO_MESSAGING_SERVICE_SID`)
 * as well as Termii (`SMS_ENABLED=true` + `SMS_API_KEY`). When no SMS gateway
 * is configured (or `SMS_ENABLED=false`), phone OTPs use the email fallback.
 * No lookup of the NFSG database happens before the OTP is sent, so the
 * delivery path never reveals whether a number exists.
 */
@Injectable()
export class SmsService {
  private readonly logger = new Logger(SmsService.name);
  private readonly twilioAccountSid?: string;
  private readonly twilioAuthToken?: string;
  private readonly twilioApiKeySid?: string;
  private readonly twilioApiKeySecret?: string;
  private readonly twilioFromNumber?: string;
  private readonly twilioMessagingServiceSid?: string;
  private readonly twilioVerifyServiceSid?: string;
  private readonly apiUrl: string;
  private readonly apiKey?: string;
  private readonly senderId: string;
  private readonly channel: string;
  private readonly sendlyApiKey?: string;
  private readonly sendlyApiUrl: string;
  private readonly sendlySenderId: string;

  constructor(private config: ConfigService) {
    this.twilioAccountSid = config.get<string>('TWILIO_ACCOUNT_SID')?.trim();
    this.twilioAuthToken = config.get<string>('TWILIO_AUTH_TOKEN')?.trim();
    this.twilioApiKeySid = config.get<string>('TWILIO_API_KEY_SID')?.trim();
    this.twilioApiKeySecret = config.get<string>('TWILIO_API_KEY_SECRET')?.trim();
    this.twilioFromNumber = config.get<string>('TWILIO_FROM_NUMBER')?.trim();
    this.twilioMessagingServiceSid = config.get<string>('TWILIO_MESSAGING_SERVICE_SID')?.trim();
    this.twilioVerifyServiceSid = config.get<string>('TWILIO_VERIFY_SERVICE_SID')?.trim();
    this.apiUrl = (config.get('SMS_API_URL') || 'https://api.ng.termii.com/api/sms/send').trim();
    this.apiKey = config.get('SMS_API_KEY')?.trim();
    this.senderId = (config.get('SMS_SENDER_ID') || 'NFSG').trim();
    this.channel = (config.get('SMS_CHANNEL') || 'dnd').trim();
    this.sendlyApiKey = config.get<string>('SENDLY_API_KEY')?.trim();
    this.sendlyApiUrl = (config.get('SENDLY_API_URL') || 'https://www.sendly.ng/api/v1/messages/send').trim();
    this.sendlySenderId = (config.get('SENDLY_SENDER_ID') || 'Sendly').trim();
  }

  private get hasTwilioAuth(): boolean {
    return !!this.twilioAccountSid && (!!this.twilioAuthToken || (!!this.twilioApiKeySid && !!this.twilioApiKeySecret));
  }

  get sendlyConfigured(): boolean {
    return !!this.sendlyApiKey;
  }

  get verifyConfigured(): boolean {
    return this.hasTwilioAuth && !!this.twilioVerifyServiceSid;
  }

  get twilioConfigured(): boolean {
    return this.hasTwilioAuth && !!(this.twilioFromNumber || this.twilioMessagingServiceSid || this.twilioVerifyServiceSid);
  }

  /** True when Sendly, Twilio, or Termii is configured and not explicitly disabled. */
  get enabled(): boolean {
    if (this.config.get('SMS_ENABLED') === 'false') return false;
    if (this.sendlyConfigured) return true;
    if (this.twilioConfigured) return true;
    return this.config.get('SMS_ENABLED') === 'true' && !!this.apiKey;
  }

  private twilioAuthHeader(): string {
    const creds = this.twilioAuthToken
      ? `${this.twilioAccountSid}:${this.twilioAuthToken}`
      : `${this.twilioApiKeySid}:${this.twilioApiKeySecret}`;
    return `Basic ${Buffer.from(creds).toString('base64')}`;
  }

  private formatTwilioError(data: any): string {
    return data?.message ? ` (code ${data.code ?? 'n/a'}: ${data.message})` : '';
  }

  private async postForm(url: string, params: Record<string, string>): Promise<PostFormResult> {
    const body = new URLSearchParams(params).toString();
    const headers = {
      Authorization: this.twilioAuthHeader(),
      'Content-Type': 'application/x-www-form-urlencoded',
    };
    try {
      const response = await fetch(url, { method: 'POST', headers, body });
      let jsonData: any = null;
      try {
        jsonData = await response.json();
      } catch {
        jsonData = null;
      }
      return { ok: response.ok, status: response.status, jsonData };
    } catch (fetchErr) {
      // Windows dual-stack DNS lookups in undici can fail intermittently with
      // ENOTFOUND on lookupall; retry cleanly over explicit IPv4 + 1.1.1.1/8.8.8.8 DNS fallback.
      return await new Promise<PostFormResult>((resolve, reject) => {
        const req = https.request(
          url,
          {
            method: 'POST',
            family: 4,
            lookup: ipv4LookupFallback as NonNullable<https.RequestOptions['lookup']>,
            headers,
          },
          (res) => {
            let raw = '';
            res.on('data', (chunk) => (raw += chunk));
            res.on('end', () => {
              let jsonData: any = null;
              try {
                jsonData = raw ? JSON.parse(raw) : null;
              } catch {
                jsonData = null;
              }
              const status = res.statusCode ?? 0;
              resolve({ ok: status >= 200 && status < 300, status, jsonData });
            });
          },
        );
        req.on('error', () => reject(fetchErr));
        req.write(body);
        req.end();
      });
    }
  }

  private async sendTwilioMessage(to: string, bodyText: string): Promise<PostFormResult | null> {
    try {
      const params: Record<string, string> = { To: to, Body: bodyText };
      if (this.twilioMessagingServiceSid) {
        params.MessagingServiceSid = this.twilioMessagingServiceSid;
      } else {
        params.From = this.twilioFromNumber!;
      }
      return await this.postForm(
        `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(this.twilioAccountSid!)}/Messages.json`,
        params,
      );
    } catch (error) {
      this.logger.error(`Twilio SMS error: ${(error as Error).message}`);
      return null;
    }
  }

  async sendVerifyOtp(phoneE164: string): Promise<boolean> {
    if (!this.verifyConfigured) return false;
    try {
      const res = await this.postForm(
        `https://verify.twilio.com/v2/Services/${encodeURIComponent(this.twilioVerifyServiceSid!)}/Verifications`,
        { To: phoneE164, Channel: 'sms' },
      );
      if (!res.ok) {
        this.logger.warn(`Twilio Verify rejected OTP SMS (HTTP ${res.status})${this.formatTwilioError(res.jsonData)}`);
        return false;
      }
      this.logger.log(`Twilio Verify dispatched OTP SMS to ${phoneE164} (status=${res.jsonData?.status ?? 'pending'})`);
      return true;
    } catch (error) {
      this.logger.error(`Twilio Verify error: ${(error as Error).message}`);
      return false;
    }
  }

  async checkVerifyOtp(phoneE164: string, code: string): Promise<boolean> {
    if (!this.verifyConfigured) return false;
    try {
      const res = await this.postForm(
        `https://verify.twilio.com/v2/Services/${encodeURIComponent(this.twilioVerifyServiceSid!)}/VerificationCheck`,
        { To: phoneE164, Code: code },
      );
      if (!res.ok) {
        this.logger.warn(`Twilio Verify check failed (HTTP ${res.status})${this.formatTwilioError(res.jsonData)}`);
        return false;
      }
      return res.jsonData?.status === 'approved' || res.jsonData?.valid === true;
    } catch (error) {
      this.logger.error(`Twilio Verify check error: ${(error as Error).message}`);
      return false;
    }
  }

  async sendOtp(phoneE164: string, code: string, expiresInMinutes: number): Promise<boolean | string> {
    if (!this.enabled) return false;

    const message = `Your NFSG verification code is ${code}. It expires in ${expiresInMinutes} minutes. Never share this code.`;

    if (this.sendlyConfigured) {
      try {
        const response = await fetch(this.sendlyApiUrl, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${this.sendlyApiKey}`,
            'Idempotency-Key': randomUUID(),
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            channel: 'sms',
            senderId: this.sendlySenderId,
            route: 'TRANSACTIONAL',
            recipient: phoneE164,
            content: message,
          }),
        });
        if (response.ok) {
          this.logger.log(`Sendly dispatched OTP SMS to ${phoneE164}`);
          return true;
        }
        const errBody = await response.text().catch(() => '');
        this.logger.warn(`Sendly rejected OTP SMS (HTTP ${response.status}): ${errBody.slice(0, 200)}`);
      } catch (error) {
        this.logger.error(`Sendly SMS error: ${(error as Error).message}`);
      }
      if (!this.twilioConfigured && !this.apiKey) return false;
    }

    if (this.twilioConfigured) {
      if (this.twilioFromNumber || this.twilioMessagingServiceSid) {
        const res = await this.sendTwilioMessage(phoneE164, message);
        if (res?.ok) return true;
        if (res) {
          this.logger.warn(`Twilio rejected OTP SMS (HTTP ${res.status})${this.formatTwilioError(res.jsonData)}`);
          const errCode = Number(res.jsonData?.code);
          if (errCode === 572006 || errCode === 572002 || res.status === 400 || res.status === 422) {
            const trunkCandidate = phoneE164.replace(/^\+234([789]\d{9})$/, '+2340$1');
            const recipients = trunkCandidate !== phoneE164 ? [phoneE164, trunkCandidate] : [phoneE164];
            for (const to of recipients) {
              const trialRes = await this.sendTwilioMessage(to, 'sms_2fa');
              if (trialRes?.ok) {
                const twilioCode =
                  typeof trialRes.jsonData?.body === 'string'
                    ? trialRes.jsonData.body.match(/\b(\d{6})\b/)?.[1]
                    : undefined;
                this.logger.log(
                  `Twilio Trial sms_2fa dispatched OTP SMS to ${to} (sid=${trialRes.jsonData?.sid ?? 'ok'})`,
                );
                return twilioCode || true;
              }
              if (trialRes) {
                this.logger.warn(
                  `Twilio sms_2fa rejected for ${to} (HTTP ${trialRes.status})${this.formatTwilioError(trialRes.jsonData)}`,
                );
              }
            }
          }
        }
      }

      if (this.verifyConfigured) {
        return await this.sendVerifyOtp(phoneE164);
      }
      return false;
    }

    try {
      const response = await fetch(this.apiUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          api_key: this.apiKey,
          to: phoneE164,
          from: this.senderId,
          sms: message,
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
