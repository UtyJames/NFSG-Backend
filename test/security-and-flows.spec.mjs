import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(import.meta.dirname, '..');

// Load compiled NestJS modules from dist/
const { RateLimitGuard } = require(path.join(ROOT, 'dist/common/guards/rate-limit.guard.js'));
const { resolveSafeUploadExt } = require(path.join(ROOT, 'dist/upload/upload.service.js'));
const { HttpExceptionFilter } = require(path.join(ROOT, 'dist/common/filters/http-exception.filter.js'));
const { buildAllowedOrigins, isAllowedOrigin } = require(path.join(ROOT, 'dist/main.js'));
const { authoritativeRole, effectiveStatus } = require(path.join(ROOT, 'dist/mobile/common/mobile-auth.guard.js'));
const { resolveStaticOtpOverride } = require(path.join(ROOT, 'dist/mobile/auth/mobile-auth.service.js'));
const { BadRequestException, HttpException, HttpStatus } = require('@nestjs/common');

// ── 1. Rate Limit Guard ───────────────────────────────────────────────────
test('RateLimitGuard blocks requests exceeding window quota and recovers after window', () => {
  RateLimitGuard.resetAll();
  const t0 = 1_700_000_000_000;
  assert.equal(RateLimitGuard.checkBucket('login:1.2.3.4', 3, 60_000, t0).allowed, true);
  assert.equal(RateLimitGuard.checkBucket('login:1.2.3.4', 3, 60_000, t0 + 1000).allowed, true);
  assert.equal(RateLimitGuard.checkBucket('login:1.2.3.4', 3, 60_000, t0 + 2000).allowed, true);

  const blocked = RateLimitGuard.checkBucket('login:1.2.3.4', 3, 60_000, t0 + 3000);
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfter > 0);

  // Separate IP must not be affected
  assert.equal(RateLimitGuard.checkBucket('login:5.6.7.8', 3, 60_000, t0 + 3000).allowed, true);

  // Recovers once window expires
  assert.equal(RateLimitGuard.checkBucket('login:1.2.3.4', 3, 60_000, t0 + 61_000).allowed, true);
});

// ── 2. Strict Upload MIME & Extension Validation ──────────────────────────
test('resolveSafeUploadExt accepts safe image/PDF/media MIME types and rejects XSS/executable types', () => {
  assert.equal(resolveSafeUploadExt('image/jpeg'), 'jpg');
  assert.equal(resolveSafeUploadExt('image/png'), 'png');
  assert.equal(resolveSafeUploadExt('image/webp'), 'webp');
  assert.equal(resolveSafeUploadExt('application/pdf'), 'pdf');
  assert.equal(resolveSafeUploadExt('video/mp4'), 'mp4');

  const dangerous = [
    'image/svg+xml',
    'text/html',
    'application/javascript',
    'text/javascript',
    'application/x-msdownload',
    'application/x-sh',
    '',
  ];
  for (const mime of dangerous) {
    assert.throws(
      () => resolveSafeUploadExt(mime),
      (err) => err instanceof BadRequestException,
      `Expected ${mime || '(empty)'} to be rejected`,
    );
  }
});

// ── 3. CORS Strict Allowlist ──────────────────────────────────────────────
test('CORS allowlist permits official domains & mobile clients and blocks arbitrary origins', () => {
  const prevEnv = process.env.NODE_ENV;
  const prevFrontend = process.env.FRONTEND_URL;
  try {
    process.env.NODE_ENV = 'production';
    delete process.env.FRONTEND_URL;
    const allowed = buildAllowedOrigins();
    assert.equal(isAllowedOrigin(undefined, allowed), true); // Mobile apps
    assert.equal(isAllowedOrigin('https://farmerssupportgroup.com', allowed), true);
    assert.equal(isAllowedOrigin('https://www.farmerssupportgroup.com', allowed), true);
    assert.equal(isAllowedOrigin('https://nfsg-frontend.vercel.app', allowed), true);
    // Untrusted sites & arbitrary third-party Vercel domains MUST be rejected
    assert.equal(isAllowedOrigin('https://evil.example.com', allowed), false);
    assert.equal(isAllowedOrigin('https://attacker-phish.vercel.app', allowed), false);
    assert.equal(isAllowedOrigin('http://localhost:5173', allowed), false);
  } finally {
    process.env.NODE_ENV = prevEnv;
    if (prevFrontend === undefined) delete process.env.FRONTEND_URL;
    else process.env.FRONTEND_URL = prevFrontend;
  }
});

// ── 4. Production Error Redaction ─────────────────────────────────────────
test('HttpExceptionFilter redacts internal Error details in production while preserving HttpException', () => {
  const filter = new HttpExceptionFilter();
  const prevEnv = process.env.NODE_ENV;

  function runFilter(err) {
    let statusCode = 0;
    let payload = null;
    const host = {
      switchToHttp: () => ({
        getResponse: () => ({
          status(s) {
            statusCode = s;
            return this;
          },
          json(body) {
            payload = body;
          },
        }),
        getRequest: () => ({ url: '/api/test' }),
      }),
    };
    filter.catch(err, host);
    return { statusCode, payload };
  }

  try {
    process.env.NODE_ENV = 'production';
    const internal = runFilter(new Error('PrismaClientKnownRequestError: column secret_col does not exist'));
    assert.equal(internal.statusCode, 500);
    assert.equal(internal.payload.message, 'Internal server error');
    assert.ok(!JSON.stringify(internal.payload).includes('PrismaClient'));

    const httpErr = runFilter(
      new HttpException({ message: 'Too many requests', code: 'RATE_LIMITED', retryAfter: 45 }, HttpStatus.TOO_MANY_REQUESTS),
    );
    assert.equal(httpErr.statusCode, 429);
    assert.equal(httpErr.payload.message, 'Too many requests');
    assert.equal(httpErr.payload.code, 'RATE_LIMITED');
    assert.equal(httpErr.payload.retryAfter, 45);
  } finally {
    process.env.NODE_ENV = prevEnv;
  }
});

// ── 5. RBAC & Privilege Escalation Guardrails ─────────────────────────────
test('authoritativeRole prevents intendedRole escalation to STAFF or SUPER_ADMIN', () => {
  const escalatedSuper = authoritativeRole({
    intendedRole: 'SUPER_ADMIN',
    adminUser: null,
    farmer: null,
    wardAgent: null,
    lgaCoordinator: null,
    supplier: null,
    distributor: null,
    agroDealer: null,
    offTaker: null,
  });
  assert.equal(escalatedSuper, 'FARMER');

  const escalatedStaff = authoritativeRole({
    intendedRole: 'STAFF',
    adminUser: null,
    farmer: null,
    wardAgent: null,
    lgaCoordinator: null,
    supplier: null,
    distributor: null,
    agroDealer: null,
    offTaker: null,
  });
  assert.equal(escalatedStaff, 'FARMER');

  const realAdmin = authoritativeRole({
    intendedRole: null,
    adminUser: { id: 'a1', role: 'SUPER_ADMIN' },
  });
  assert.equal(realAdmin, 'SUPER_ADMIN');
});

test('effectiveStatus enforces PENDING_APPROVAL for unapproved roles and ACTIVE for approved roles', () => {
  assert.equal(
    effectiveStatus({ status: 'ACTIVE', role: 'WARD_AGENT', wardAgent: { status: 'PENDING', lgaJurisdiction: 'Kano' } }),
    'PENDING_APPROVAL',
  );
  assert.equal(
    effectiveStatus({ status: 'PENDING_APPROVAL', role: 'WARD_AGENT', wardAgent: { status: 'APPROVED', lgaJurisdiction: 'Kano' } }),
    'ACTIVE',
  );
  assert.equal(
    effectiveStatus({ status: 'ACTIVE', role: 'OFF_TAKER', offTaker: { status: 'PENDING', isDraft: false } }),
    'PENDING_APPROVAL',
  );
  assert.equal(
    effectiveStatus({ status: 'ACTIVE', role: 'OFF_TAKER', offTaker: { status: 'APPROVED', isDraft: false } }),
    'ACTIVE',
  );
  assert.equal(
    effectiveStatus({ status: 'SUSPENDED', role: 'FARMER', farmer: { status: 'APPROVED' } }),
    'SUSPENDED',
  );
});

// ── 6. Controller Security Invariants (Regression Lock) ───────────────────
test('Critical controllers maintain rate limiting, RBAC, and header sanitization invariants', () => {
  const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

  // Admin login rate-limited
  assert.match(read('src/auth/auth.controller.ts'), /@RateLimit\(/);
  // Public email OTP rate-limited
  assert.match(read('src/mobile/auth/mobile-auth.controller.ts'), /@RateLimit\(/);
  // Admin Users read/write protected by SUPER_ADMIN check
  assert.match(read('src/users/users.service.ts'), /requestingUser\.role !== AdminRole\.SUPER_ADMIN/);
  // Admin bulk-upload protected by SUPER_ADMIN
  assert.match(read('src/admin/admin.controller.ts'), /user\.role !== AdminRole\.SUPER_ADMIN/);
  // Suppliers & Distributors validate file MIME
  assert.match(read('src/suppliers/suppliers.controller.ts'), /fileFilter:/);
  assert.match(read('src/distributors/distributors.controller.ts'), /fileFilter:/);
  // Studio upload disallows SVG
  assert.doesNotMatch(read('src/mobile/admin/mobile-admin.controller.ts'), /svg\+xml/);
  // Messaging Content-Disposition sanitizes filename
  assert.match(read('src/mobile/messaging/messaging.controller.ts'), /safeFileName/);
  // LGA Coordinator write endpoints require approved account (no @AllowPendingAccount before @Post('assignments'))
  const fieldCtrl = read('src/mobile/field/field.controller.ts');
  assert.doesNotMatch(fieldCtrl, /@AllowPendingAccount\(\)\s*@Post\('assignments'\)/);
  assert.doesNotMatch(fieldCtrl, /@AllowPendingAccount\(\)\s*@Patch\('assignments\/:id\/approve-close'\)/);
  // Independent farmer credential approval endpoint & verified NIN/BVN edit lock
  assert.match(read('src/admin/admin.controller.ts'), /@Patch\('registrations\/farmer\/:id\/credentials'\)/);
  const farmerSvc = read('src/mobile/farmer/mobile-farmer.service.ts');
  assert.match(farmerSvc, /account\.ninStatus === 'VERIFIED'/);
  assert.match(farmerSvc, /account\.bvnStatus === 'VERIFIED'/);
});

// ── 7. Single-Account Play Store Reviewer OTP Override Guardrail ──────────
test('resolveStaticOtpOverride is strictly limited to configured PLAY_REVIEWER_EMAIL in production', () => {
  const prevNode = process.env.NODE_ENV;
  const prevDemo = process.env.MOBILE_DEMO_BYPASS_ENABLED;
  const prevEmail = process.env.PLAY_REVIEWER_EMAIL;
  const prevOtp = process.env.PLAY_REVIEWER_OTP;
  try {
    process.env.NODE_ENV = 'production';
    delete process.env.MOBILE_DEMO_BYPASS_ENABLED;
    delete process.env.PLAY_REVIEWER_EMAIL;
    delete process.env.PLAY_REVIEWER_OTP;

    // Disabled by default in production
    assert.equal(resolveStaticOtpOverride('demo.investor@nfsg.org.ng', 'demo.investor@nfsg.org.ng'), null);
    assert.equal(resolveStaticOtpOverride('reviewer@farmerssupportgroup.com', null), null);

    // Enabled ONLY for the exact configured reviewer email + 6-digit OTP
    process.env.PLAY_REVIEWER_EMAIL = 'playreview@farmerssupportgroup.com';
    process.env.PLAY_REVIEWER_OTP = '739204';
    assert.equal(resolveStaticOtpOverride('playreview@farmerssupportgroup.com', null), '739204');
    assert.equal(resolveStaticOtpOverride('PLAYREVIEW@FARMERSSUPPORTGROUP.COM', null), '739204');
    assert.equal(resolveStaticOtpOverride('other@farmerssupportgroup.com', 'other@farmerssupportgroup.com'), null);
    assert.equal(resolveStaticOtpOverride('demo.investor@nfsg.org.ng', 'demo.investor@nfsg.org.ng'), null);

    // Non-6-digit OTP must be rejected
    process.env.PLAY_REVIEWER_OTP = '1234';
    assert.equal(resolveStaticOtpOverride('playreview@farmerssupportgroup.com', null), null);
  } finally {
    process.env.NODE_ENV = prevNode;
    if (prevDemo === undefined) delete process.env.MOBILE_DEMO_BYPASS_ENABLED; else process.env.MOBILE_DEMO_BYPASS_ENABLED = prevDemo;
    if (prevEmail === undefined) delete process.env.PLAY_REVIEWER_EMAIL; else process.env.PLAY_REVIEWER_EMAIL = prevEmail;
    if (prevOtp === undefined) delete process.env.PLAY_REVIEWER_OTP; else process.env.PLAY_REVIEWER_OTP = prevOtp;
  }
});
