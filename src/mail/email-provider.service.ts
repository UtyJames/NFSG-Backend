import { Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Resend } from 'resend';

export type EmailProviderName = 'RESEND' | 'CLOUDFLARE';
export type EmailDeliveryStatus = 'SENT' | 'FALLBACK_SENT' | 'FAILED' | 'AMBIGUOUS_TIMEOUT';

export interface EmailAttemptRecord {
  provider: EmailProviderName;
  status: 'SENT' | 'CONFIRMED_FAILURE' | 'AMBIGUOUS_TIMEOUT' | 'NOT_CONFIGURED';
  errorCode?: string;
  errorMessage?: string;
  attemptedAt: string;
  completedAt: string;
  durationMs: number;
}

export interface EmailDeliveryResult {
  ok: boolean;
  provider: EmailProviderName;
  status: EmailDeliveryStatus;
  error?: string;
  attemptedAt: Date;
  completedAt: Date;
  attempts: EmailAttemptRecord[];
}

export interface SendTransactionalOtpEmailInput {
  to: string;
  subject: string;
  html: string;
  text: string;
  challengeId?: string;
  purpose?: string;
}

export interface EmailProviderTestOverrides {
  resendSend?: (payload: {
    from: string;
    to: string;
    subject: string;
    html: string;
    text: string;
  }) => Promise<{ data?: unknown; error?: unknown }>;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_FROM = 'NFSG Platform <admin@farmerssupportgroup.com>';

@Injectable()
export class EmailProviderService {
  private readonly logger = new Logger(EmailProviderService.name);
  private readonly resend: Resend | null;
  private readonly resendFrom: string;
  private readonly cloudflareAccountId: string;
  private readonly cloudflareApiToken: string;
  private readonly cloudflareFrom: string;
  private readonly timeoutMs: number;
  private readonly resendSendOverride?: EmailProviderTestOverrides['resendSend'];
  private readonly fetchFn: typeof fetch;

  constructor(
    private readonly config: ConfigService,
    @Optional() overrides?: EmailProviderTestOverrides,
  ) {
    const resendKey = (this.config.get<string>('RESEND_API_KEY') || '').trim();
    this.resend = resendKey ? new Resend(resendKey) : null;
    this.resendFrom = (this.config.get<string>('RESEND_FROM_EMAIL') || DEFAULT_FROM).trim();

    this.cloudflareAccountId = (this.config.get<string>('CLOUDFLARE_ACCOUNT_ID') || '').trim();
    this.cloudflareApiToken = (this.config.get<string>('CLOUDFLARE_EMAIL_API_TOKEN') || '').trim();
    this.cloudflareFrom = (
      this.config.get<string>('CLOUDFLARE_FROM_EMAIL') ||
      this.resendFrom ||
      DEFAULT_FROM
    ).trim();

    const envTimeout = Number(this.config.get<string>('EMAIL_PROVIDER_TIMEOUT_MS') || DEFAULT_TIMEOUT_MS);
    this.timeoutMs =
      overrides?.timeoutMs ??
      (Number.isFinite(envTimeout) && envTimeout > 0 ? envTimeout : DEFAULT_TIMEOUT_MS);
    this.resendSendOverride = overrides?.resendSend;
    this.fetchFn = overrides?.fetchFn ?? globalThis.fetch;
  }

  async sendTransactionalOtp(input: SendTransactionalOtpEmailInput): Promise<EmailDeliveryResult> {
    const overallStart = new Date();
    const attempts: EmailAttemptRecord[] = [];
    const recipientDomain = this.extractDomain(input.to);

    // 1. Always attempt Resend (primary) first.
    const primaryAttempt = await this.attemptResend(input);
    attempts.push(primaryAttempt);

    if (primaryAttempt.status === 'SENT') {
      const completedAt = new Date(primaryAttempt.completedAt);
      this.logOutcome('otp_email_sent', {
        challengeId: input.challengeId,
        purpose: input.purpose,
        recipientDomain,
        provider: 'RESEND',
        status: 'SENT',
        durationMs: primaryAttempt.durationMs,
      });
      return {
        ok: true,
        provider: 'RESEND',
        status: 'SENT',
        attemptedAt: overallStart,
        completedAt,
        attempts,
      };
    }

    // 2. If Resend timed out or had an ambiguous network outcome, do NOT fire
    //    Cloudflare concurrently/speculatively, to avoid duplicate OTP emails.
    if (primaryAttempt.status === 'AMBIGUOUS_TIMEOUT') {
      const completedAt = new Date(primaryAttempt.completedAt);
      const error = this.formatAttemptError(primaryAttempt);
      this.logOutcome('otp_email_ambiguous_timeout', {
        challengeId: input.challengeId,
        purpose: input.purpose,
        recipientDomain,
        provider: 'RESEND',
        status: 'AMBIGUOUS_TIMEOUT',
        durationMs: primaryAttempt.durationMs,
        errorCode: primaryAttempt.errorCode,
        errorMessage: primaryAttempt.errorMessage,
      });
      return {
        ok: false,
        provider: 'RESEND',
        status: 'AMBIGUOUS_TIMEOUT',
        error,
        attemptedAt: overallStart,
        completedAt,
        attempts,
      };
    }

    // 3. Primary returned a confirmed sending failure (or is unconfigured):
    //    attempt Cloudflare Email Service sequentially as fallback.
    this.logOutcome('otp_email_primary_failed_fallback_starting', {
      challengeId: input.challengeId,
      purpose: input.purpose,
      recipientDomain,
      provider: 'RESEND',
      status: primaryAttempt.status,
      durationMs: primaryAttempt.durationMs,
      errorCode: primaryAttempt.errorCode,
      errorMessage: primaryAttempt.errorMessage,
    });

    const fallbackAttempt = await this.attemptCloudflare(input);
    attempts.push(fallbackAttempt);
    const completedAt = new Date(fallbackAttempt.completedAt);

    if (fallbackAttempt.status === 'SENT') {
      this.logOutcome('otp_email_fallback_sent', {
        challengeId: input.challengeId,
        purpose: input.purpose,
        recipientDomain,
        provider: 'CLOUDFLARE',
        status: 'FALLBACK_SENT',
        durationMs: fallbackAttempt.durationMs,
        primaryError: this.formatAttemptError(primaryAttempt),
      });
      return {
        ok: true,
        provider: 'CLOUDFLARE',
        status: 'FALLBACK_SENT',
        error: `Primary(RESEND): ${this.formatAttemptError(primaryAttempt)}`,
        attemptedAt: overallStart,
        completedAt,
        attempts,
      };
    }

    const combinedError = attempts
      .map((a) => `${a.provider}: ${this.formatAttemptError(a)}`)
      .join(' | ');

    this.logOutcome('otp_email_all_providers_failed', {
      challengeId: input.challengeId,
      purpose: input.purpose,
      recipientDomain,
      provider: fallbackAttempt.status === 'NOT_CONFIGURED' ? 'RESEND' : 'CLOUDFLARE',
      status: 'FAILED',
      durationMs: completedAt.getTime() - overallStart.getTime(),
      errorMessage: combinedError,
    });

    return {
      ok: false,
      provider: fallbackAttempt.status === 'NOT_CONFIGURED' ? 'RESEND' : 'CLOUDFLARE',
      status: 'FAILED',
      error: combinedError,
      attemptedAt: overallStart,
      completedAt,
      attempts,
    };
  }

  private async attemptResend(input: SendTransactionalOtpEmailInput): Promise<EmailAttemptRecord> {
    const start = Date.now();
    const attemptedAt = new Date(start).toISOString();

    if (!this.resend && !this.resendSendOverride) {
      return {
        provider: 'RESEND',
        status: 'NOT_CONFIGURED',
        errorCode: 'NOT_CONFIGURED',
        errorMessage: 'RESEND_API_KEY is not configured',
        attemptedAt,
        completedAt: new Date().toISOString(),
        durationMs: Date.now() - start,
      };
    }

    try {
      const payload = {
        from: this.resendFrom,
        to: input.to,
        subject: input.subject,
        html: input.html,
        text: input.text,
      };

      const sendPromise = this.resendSendOverride
        ? this.resendSendOverride(payload)
        : this.resend!.emails.send(payload);

      const response = await this.withTimeout(sendPromise, this.timeoutMs, 'RESEND_TIMEOUT');

      if (response && typeof response === 'object' && 'error' in response && response.error) {
        const errObj = response.error as Record<string, unknown>;
        const statusCode = errObj.statusCode ? String(errObj.statusCode) : 'RESEND_API_ERROR';
        const message = this.sanitizeError(
          typeof errObj.message === 'string' ? errObj.message : JSON.stringify(errObj),
        );
        return {
          provider: 'RESEND',
          status: 'CONFIRMED_FAILURE',
          errorCode: statusCode,
          errorMessage: message,
          attemptedAt,
          completedAt: new Date().toISOString(),
          durationMs: Date.now() - start,
        };
      }

      return {
        provider: 'RESEND',
        status: 'SENT',
        attemptedAt,
        completedAt: new Date().toISOString(),
        durationMs: Date.now() - start,
      };
    } catch (err) {
      const classified = this.classifyThrownError(err);
      return {
        provider: 'RESEND',
        status: classified.ambiguous ? 'AMBIGUOUS_TIMEOUT' : 'CONFIRMED_FAILURE',
        errorCode: classified.code,
        errorMessage: classified.message,
        attemptedAt,
        completedAt: new Date().toISOString(),
        durationMs: Date.now() - start,
      };
    }
  }

  private async attemptCloudflare(input: SendTransactionalOtpEmailInput): Promise<EmailAttemptRecord> {
    const start = Date.now();
    const attemptedAt = new Date(start).toISOString();

    if (!this.cloudflareAccountId || !this.cloudflareApiToken) {
      return {
        provider: 'CLOUDFLARE',
        status: 'NOT_CONFIGURED',
        errorCode: 'NOT_CONFIGURED',
        errorMessage: 'CLOUDFLARE_ACCOUNT_ID or CLOUDFLARE_EMAIL_API_TOKEN is not configured',
        attemptedAt,
        completedAt: new Date().toISOString(),
        durationMs: Date.now() - start,
      };
    }

    const endpoint = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(
      this.cloudflareAccountId,
    )}/email/sending/send`;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error('CLOUDFLARE_TIMEOUT')), this.timeoutMs);

    try {
      const res = await this.fetchFn(endpoint, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.cloudflareApiToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          to: input.to,
          from: this.cloudflareFrom,
          subject: input.subject,
          html: input.html,
          text: input.text,
        }),
        signal: controller.signal,
      });

      const rawText = await res.text().catch(() => '');
      let parsed: any = null;
      try {
        parsed = rawText ? JSON.parse(rawText) : null;
      } catch {
        parsed = null;
      }

      if (!res.ok || (parsed && parsed.success === false)) {
        const cfErr = parsed?.errors?.[0];
        const code = cfErr?.code ? String(cfErr.code) : `HTTP_${res.status}`;
        const msg = this.sanitizeError(cfErr?.message || rawText || `Cloudflare HTTP ${res.status}`);
        return {
          provider: 'CLOUDFLARE',
          status: 'CONFIRMED_FAILURE',
          errorCode: code,
          errorMessage: msg,
          attemptedAt,
          completedAt: new Date().toISOString(),
          durationMs: Date.now() - start,
        };
      }

      return {
        provider: 'CLOUDFLARE',
        status: 'SENT',
        attemptedAt,
        completedAt: new Date().toISOString(),
        durationMs: Date.now() - start,
      };
    } catch (err) {
      const classified = this.classifyThrownError(err);
      return {
        provider: 'CLOUDFLARE',
        status: classified.ambiguous ? 'AMBIGUOUS_TIMEOUT' : 'CONFIRMED_FAILURE',
        errorCode: classified.code,
        errorMessage: classified.message,
        attemptedAt,
        completedAt: new Date().toISOString(),
        durationMs: Date.now() - start,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  private withTimeout<T>(promise: Promise<T>, ms: number, timeoutCode: string): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        const err = new Error(`Request timed out after ${ms}ms`);
        err.name = 'TimeoutError';
        (err as Error & { code?: string }).code = timeoutCode;
        reject(err);
      }, ms);

      promise
        .then((value) => {
          clearTimeout(timer);
          resolve(value);
        })
        .catch((err) => {
          clearTimeout(timer);
          reject(err);
        });
    });
  }

  private classifyThrownError(err: unknown): { ambiguous: boolean; code: string; message: string } {
    const e = err as { name?: string; code?: string; message?: string; cause?: { code?: string } };
    const code = String(e?.code || e?.cause?.code || e?.name || 'NETWORK_ERROR');
    const message = this.sanitizeError(e?.message || String(err));

    const isTimeoutOrAmbiguous =
      e?.name === 'AbortError' ||
      e?.name === 'TimeoutError' ||
      code === 'ETIMEDOUT' ||
      code === 'ESOCKETTIMEDOUT' ||
      code === 'ECONNRESET' ||
      code === 'UND_ERR_HEADERS_TIMEOUT' ||
      code === 'UND_ERR_BODY_TIMEOUT' ||
      code === 'RESEND_TIMEOUT' ||
      code === 'CLOUDFLARE_TIMEOUT' ||
      /timed?\s*out/i.test(message);

    return {
      ambiguous: isTimeoutOrAmbiguous,
      code,
      message,
    };
  }

  private formatAttemptError(attempt: EmailAttemptRecord): string {
    return [attempt.errorCode, attempt.errorMessage].filter(Boolean).join(': ') || 'Unknown error';
  }

  private extractDomain(email: string): string {
    const at = email.lastIndexOf('@');
    return at >= 0 ? email.slice(at + 1).toLowerCase() : 'unknown';
  }

  private sanitizeError(raw: string): string {
    return raw
      .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
      .replace(/\bre_[A-Za-z0-9_]+\b/g, '[REDACTED_RESEND_KEY]')
      .replace(/\b\d{6}\b/g, '[REDACTED_CODE]')
      .slice(0, 400);
  }

  private logOutcome(event: string, data: Record<string, unknown>) {
    const payload = JSON.stringify({ event, ...data });
    if (event === 'otp_email_sent' || event === 'otp_email_fallback_sent') {
      this.logger.log(payload);
    } else {
      this.logger.warn(payload);
    }
  }
}
