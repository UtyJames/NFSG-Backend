import test from 'node:test';
import assert from 'node:assert/strict';
import { ConfigService } from '@nestjs/config';
import { EmailProviderService } from '../dist/mail/email-provider.service.js';

function makeConfig(overrides = {}) {
  const values = {
    RESEND_API_KEY: 're_test_123',
    RESEND_FROM_EMAIL: 'NFSG Platform <noreply@farmerssupportgroup.com>',
    CLOUDFLARE_ACCOUNT_ID: 'cf_acc_123',
    CLOUDFLARE_EMAIL_API_TOKEN: 'cf_tok_123',
    CLOUDFLARE_FROM_EMAIL: 'NFSG Platform <noreply@farmerssupportgroup.com>',
    EMAIL_PROVIDER_TIMEOUT_MS: '150',
    ...overrides,
  };
  return new ConfigService(values);
}

test('1. Primary (Resend) succeeds -> Cloudflare is NOT called', async () => {
  let resendCalls = 0;
  let cfCalls = 0;

  const svc = new EmailProviderService(makeConfig(), {
    resendSend: async () => {
      resendCalls += 1;
      return { data: { id: 're_msg_1' }, error: null };
    },
    fetchFn: async () => {
      cfCalls += 1;
      throw new Error('Should not call Cloudflare');
    },
  });

  const res = await svc.sendTransactionalOtp({
    to: 'farmer@gmail.com',
    subject: '482910 is your NFSG verification code',
    html: '<p>482910</p>',
    text: '482910',
    challengeId: 'ch_1',
    purpose: 'AUTH',
  });

  assert.equal(res.ok, true);
  assert.equal(res.provider, 'RESEND');
  assert.equal(res.status, 'SENT');
  assert.equal(resendCalls, 1);
  assert.equal(cfCalls, 0);
  assert.equal(res.attempts.length, 1);
});

test('2. Primary (Resend) confirmed failure -> Cloudflare fallback succeeds with exact same OTP', async () => {
  const events = [];
  let cfBody = null;
  let cfUrl = null;
  let cfAuth = null;

  const svc = new EmailProviderService(makeConfig(), {
    resendSend: async () => {
      events.push('resend_start');
      return {
        error: { statusCode: 403, message: 'Domain not verified for 482910' },
      };
    },
    fetchFn: async (url, init) => {
      events.push('cloudflare_start');
      cfUrl = String(url);
      cfAuth = init.headers.Authorization;
      cfBody = JSON.parse(init.body);
      return new Response(JSON.stringify({ success: true, result: { id: 'cf_msg_1' } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    },
  });

  const res = await svc.sendTransactionalOtp({
    to: 'farmer@gmail.com',
    subject: '482910 is your NFSG verification code',
    html: '<div>482910</div>',
    text: 'Your code is 482910',
    challengeId: 'ch_2',
    purpose: 'AUTH',
  });

  assert.equal(res.ok, true);
  assert.equal(res.provider, 'CLOUDFLARE');
  assert.equal(res.status, 'FALLBACK_SENT');
  assert.deepEqual(events, ['resend_start', 'cloudflare_start']);
  assert.equal(
    cfUrl,
    'https://api.cloudflare.com/client/v4/accounts/cf_acc_123/email/sending/send',
  );
  assert.equal(cfAuth, 'Bearer cf_tok_123');
  assert.equal(cfBody.to, 'farmer@gmail.com');
  assert.match(cfBody.html, /482910/);
  assert.match(cfBody.text, /482910/);
  // Verify OTP code is scrubbed from tracked error string
  assert.doesNotMatch(res.error || '', /482910/);
  assert.match(res.error || '', /\[REDACTED_CODE\]/);
});

test('3. Both Resend and Cloudflare fail -> status FAILED, both errors tracked', async () => {
  const svc = new EmailProviderService(makeConfig(), {
    resendSend: async () => ({
      error: { statusCode: 500, message: 'Resend outage' },
    }),
    fetchFn: async () =>
      new Response(
        JSON.stringify({ success: false, errors: [{ code: 10001, message: 'CF rejected' }] }),
        { status: 502, headers: { 'Content-Type': 'application/json' } },
      ),
  });

  const res = await svc.sendTransactionalOtp({
    to: 'farmer@gmail.com',
    subject: '123456 is your NFSG verification code',
    html: '<p>123456</p>',
    text: '123456',
    challengeId: 'ch_3',
    purpose: 'REGISTER',
  });

  assert.equal(res.ok, false);
  assert.equal(res.status, 'FAILED');
  assert.equal(res.attempts.length, 2);
  assert.match(res.error || '', /RESEND: 500: Resend outage/);
  assert.match(res.error || '', /CLOUDFLARE: 10001: CF rejected/);
});

test('4. Ambiguous timeout on Resend -> Cloudflare is NOT called (prevents duplicate OTP)', async () => {
  let cfCalls = 0;

  const svc = new EmailProviderService(makeConfig({ EMAIL_PROVIDER_TIMEOUT_MS: '40' }), {
    timeoutMs: 40,
    resendSend: () => new Promise(() => {}), // hangs beyond timeout
    fetchFn: async () => {
      cfCalls += 1;
      return new Response('{}', { status: 200 });
    },
  });

  const res = await svc.sendTransactionalOtp({
    to: 'farmer@gmail.com',
    subject: '654321 is your NFSG verification code',
    html: '<p>654321</p>',
    text: '654321',
    challengeId: 'ch_4',
    purpose: 'AUTH',
  });

  assert.equal(res.ok, false);
  assert.equal(res.provider, 'RESEND');
  assert.equal(res.status, 'AMBIGUOUS_TIMEOUT');
  assert.equal(cfCalls, 0);
  assert.equal(res.attempts.length, 1);
  assert.equal(res.attempts[0].status, 'AMBIGUOUS_TIMEOUT');
});
