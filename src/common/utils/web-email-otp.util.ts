import { BadRequestException } from '@nestjs/common';
import { createHmac, timingSafeEqual } from 'crypto';

const DEFAULT_TTL_MS = 30 * 60_000; // 30 minutes

function getSecret(): string {
  return (
    process.env.MOBILE_JWT_SECRET ||
    process.env.JWT_SECRET ||
    'nfsg-email-otp-fallback-secret'
  );
}

/**
 * Signs a short-lived token proving the caller verified ownership of `email`
 * via a 6-digit Email OTP before submitting a public registration form.
 */
export function signWebEmailOtpToken(email: string, ttlMs = DEFAULT_TTL_MS): string {
  const cleanEmail = email.trim().toLowerCase();
  const payload = {
    purpose: 'web_email_verified',
    email: cleanEmail,
    exp: Date.now() + ttlMs,
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = createHmac('sha256', getSecret()).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

/**
 * Verifies a web registration Email OTP token and ensures it matches `expectedEmail`.
 * Throws BadRequestException if missing, invalid, expired, or issued for another email.
 */
export function verifyWebEmailOtpToken(
  token: string | undefined | null,
  expectedEmail: string | undefined | null,
): string {
  const cleanExpected = (expectedEmail || '').trim().toLowerCase();
  if (!cleanExpected || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanExpected)) {
    throw new BadRequestException(
      'Enter a valid email address and verify it with the 6-digit OTP code before registering.',
    );
  }
  const raw = (token || '').trim();
  if (!raw || !raw.includes('.')) {
    throw new BadRequestException(
      'Email verification is required. Verify your email with the 6-digit OTP code before creating your profile.',
    );
  }
  const [encoded, sig] = raw.split('.');
  if (!encoded || !sig) {
    throw new BadRequestException('Invalid email verification token. Please verify your email again.');
  }
  const expectedSig = createHmac('sha256', getSecret()).update(encoded).digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !timingSafeEqual(sigBuf, expBuf)) {
    throw new BadRequestException('Invalid email verification token. Please verify your email again.');
  }

  let payload: { purpose?: string; email?: string; exp?: number };
  try {
    payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
  } catch {
    throw new BadRequestException('Invalid email verification token. Please verify your email again.');
  }

  if (payload.purpose !== 'web_email_verified' || !payload.exp || payload.exp < Date.now()) {
    throw new BadRequestException(
      'Your email verification code has expired. Please request a fresh 6-digit OTP code.',
    );
  }
  if ((payload.email || '').trim().toLowerCase() !== cleanExpected) {
    throw new BadRequestException(
      'The verified email does not match the email on this form. Please verify the current email address.',
    );
  }
  return cleanExpected;
}
