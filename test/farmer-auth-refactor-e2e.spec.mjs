import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { PrismaClient } = require('@prisma/client');

const DB_URL = process.env.DATABASE_URL || '';
if (!DB_URL.includes('localhost') && !DB_URL.includes('127.0.0.1')) {
  throw new Error('Refusing to run E2E test: DATABASE_URL must point to localhost / 127.0.0.1');
}

const PORT = 3011;
const API_URL = `http://127.0.0.1:${PORT}/api`;
const prisma = new PrismaClient();
const runId = Date.now().toString(36);

let ipCounter = 20;
const nextIp = () => `198.51.100.${++ipCounter}`;

let serverProc = null;

async function waitForHealth(timeoutMs = 25_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${API_URL}/`);
      if (res.ok || res.status === 404) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error('Nest test server did not become ready in time');
}

async function api(path, { method = 'GET', body, token, ip } = {}) {
  const headers = {
    Accept: 'application/json',
    ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...(ip ? { 'X-Forwarded-For': ip } : {}),
  };
  const res = await fetch(`${API_URL}${path}`, {
    method,
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { raw: text };
  }
  return { status: res.status, ok: res.ok, body: json };
}

const seeds = {
  farmerVerified: {
    id: `test_fv_${runId}`,
    memberId: `NFSG/TEST/${runId}1`,
    verificationCode: `V${runId}1`,
    phoneLocal: '08031110001',
    phoneE164: '+2348031110001',
    email: `verified.farmer.${runId}@gmail.com`,
  },
  farmerNoEmail: {
    id: `test_fn_${runId}`,
    memberId: `NFSG/TEST/${runId}2`,
    verificationCode: `V${runId}2`,
    phoneLocal: '08031110002',
    phoneE164: '+2348031110002',
    newEmail: `added.farmer.${runId}@gmail.com`,
  },
  farmerLegacyEmail: {
    id: `test_fl_${runId}`,
    memberId: `NFSG/TEST/${runId}3`,
    verificationCode: `V${runId}3`,
    phoneLocal: '08031110003',
    phoneE164: '+2348031110003',
    email: `legacy.farmer.${runId}@gmail.com`,
  },
  wardAgent: {
    id: `test_wa_${runId}`,
    email: `ward.agent.${runId}@gmail.com`,
    phone: '08031110009',
  },
  unknownPhone: '08099998877',
};

before(async () => {
  await prisma.mobileOtpChallenge.deleteMany({
    where: { targetFarmerId: { startsWith: 'test_f' } },
  });
  await prisma.mobileAccount.deleteMany({
    where: {
      OR: [
        { farmerId: { startsWith: 'test_f' } },
        { wardAgentId: { startsWith: 'test_wa_' } },
      ],
    },
  });
  await prisma.farmer.deleteMany({ where: { id: { startsWith: 'test_f' } } });
  await prisma.wardAgent.deleteMany({ where: { id: { startsWith: 'test_wa_' } } });

  await prisma.farmer.createMany({
    data: [
      {
        id: seeds.farmerVerified.id,
        memberId: seeds.farmerVerified.memberId,
        verificationCode: seeds.farmerVerified.verificationCode,
        fullName: 'Amina Verified',
        phoneNumber: seeds.farmerVerified.phoneLocal,
        email: seeds.farmerVerified.email,
        emailVerifiedAt: new Date(),
        state: 'Kano',
        lga: 'Kumbotso',
        ward: 'Panshekara',
        commodity: 'Maize',
        farmSize: '3 ha',
        status: 'APPROVED',
      },
      {
        id: seeds.farmerNoEmail.id,
        memberId: seeds.farmerNoEmail.memberId,
        verificationCode: seeds.farmerNoEmail.verificationCode,
        fullName: 'Bala NoEmail',
        phoneNumber: seeds.farmerNoEmail.phoneE164,
        email: null,
        emailVerifiedAt: null,
        pendingEmail: null,
        state: 'Kaduna',
        lga: 'Zaria',
        ward: 'Sabon Gari',
        commodity: 'Rice',
        farmSize: '2 ha',
        status: 'APPROVED',
      },
      {
        id: seeds.farmerLegacyEmail.id,
        memberId: seeds.farmerLegacyEmail.memberId,
        verificationCode: seeds.farmerLegacyEmail.verificationCode,
        fullName: 'Chidi Legacy',
        phoneNumber: '2348031110003',
        email: seeds.farmerLegacyEmail.email,
        emailVerifiedAt: null,
        state: 'Oyo',
        lga: 'Ibadan North',
        ward: 'Bodija',
        commodity: 'Cassava',
        farmSize: '4 ha',
        status: 'APPROVED',
      },
    ],
  });

  await prisma.wardAgent.create({
    data: {
      id: seeds.wardAgent.id,
      agentId: `NFSG-WARD/TEST/${runId}`,
      verificationCode: `VW${runId}`,
      fullName: 'Ward Agent Test',
      email: seeds.wardAgent.email,
      phoneNumber: seeds.wardAgent.phone,
      nin: '12345678901',
      appointmentSlipRef: 'SLIP-TEST-01',
      state: 'Kano',
      lgaJurisdiction: 'Kumbotso',
      ward: 'Panshekara',
      status: 'APPROVED',
    },
  });

  serverProc = spawn(process.execPath, ['dist/main'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PORT: String(PORT),
      NODE_ENV: 'development',
      MOBILE_OTP_DEV_ECHO: 'true',
      OTP_EXPIRES_MINUTES: '10',
      OTP_RESEND_COOLDOWN_SECONDS: '2',
      OTP_MAX_SENDS_PER_HOUR: '10',
      OTP_MAX_ATTEMPTS: '3',
      PHONE_OTP_VERIFIED_ENABLED: 'false',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  await waitForHealth();
});

after(async () => {
  if (serverProc && !serverProc.killed) {
    serverProc.kill('SIGTERM');
  }
  const emails = [
    seeds.farmerVerified.email,
    seeds.farmerNoEmail.newEmail,
    seeds.farmerLegacyEmail.email,
    seeds.wardAgent.email,
  ];
  const farmerIds = [
    seeds.farmerVerified.id,
    seeds.farmerNoEmail.id,
    seeds.farmerLegacyEmail.id,
  ];
  await prisma.mobileOtpChallenge.deleteMany({
    where: {
      OR: [{ email: { in: emails } }, { targetFarmerId: { in: farmerIds } }],
    },
  });
  await prisma.mobileAccount.deleteMany({
    where: {
      OR: [
        { email: { in: emails } },
        { farmerId: { in: farmerIds } },
        { wardAgentId: seeds.wardAgent.id },
      ],
    },
  });
  await prisma.farmer.deleteMany({ where: { id: { in: farmerIds } } });
  await prisma.wardAgent.deleteMany({ where: { id: seeds.wardAgent.id } });
  await prisma.$disconnect();
});

test('1. Existing farmer with verified email -> phone normalization -> masked locked email -> OTP -> dashboard session', async () => {
  const ip = nextIp();
  const lookup = await api('/mobile/auth/lookup', {
    method: 'POST',
    ip,
    body: { mode: 'PHONE', phoneNumber: '+234 803 111 0001', countryCode: '+234', role: 'FARMER' },
  });
  assert.equal(lookup.status, 201);
  assert.equal(lookup.body.delivery.farmerFound, true);
  assert.equal(lookup.body.delivery.emailLocked, true);
  assert.equal(lookup.body.delivery.emailStatus, 'VERIFIED');
  assert.equal(lookup.body.delivery.phoneOtpAvailable, false);
  assert.match(lookup.body.delivery.maskedEmail, /ve\*{6}@g\*{4}\.com/);

  const otpReq = await api('/mobile/auth/otp/request', {
    method: 'POST',
    ip,
    body: { lookupToken: lookup.body.lookupToken, channel: 'EMAIL' },
  });
  assert.equal(otpReq.status, 201);
  assert.equal(otpReq.body.deliveryChannel, 'EMAIL');
  assert.ok(/^\d{6}$/.test(otpReq.body.devCode));

  const verified = await api('/mobile/auth/otp/verify', {
    method: 'POST',
    ip,
    body: { challengeId: otpReq.body.challengeId, code: otpReq.body.devCode },
  });
  assert.equal(verified.status, 201);
  assert.ok(verified.body.accessToken);
  assert.equal(verified.body.session.account.role, 'FARMER');
  assert.equal(verified.body.session.farmer.memberId, seeds.farmerVerified.memberId);
});

test('2 & 3. Farmer without email -> pendingEmail before verify -> verified & permanently associated -> returning farmer gets locked email', async () => {
  const ip = nextIp();
  const lookup1 = await api('/mobile/auth/lookup', {
    method: 'POST',
    ip,
    body: { mode: 'PHONE', phoneNumber: seeds.farmerNoEmail.phoneLocal, countryCode: '+234', role: 'FARMER' },
  });
  assert.equal(lookup1.status, 201);
  assert.equal(lookup1.body.delivery.farmerFound, true);
  assert.equal(lookup1.body.delivery.emailLocked, false);
  assert.equal(lookup1.body.delivery.requiresEmail, true);
  assert.equal(lookup1.body.delivery.emailStatus, 'NONE');

  // Trying to associate an email already owned by Farmer A must be rejected with 409
  const conflictReq = await api('/mobile/auth/otp/request', {
    method: 'POST',
    ip,
    body: { lookupToken: lookup1.body.lookupToken, email: seeds.farmerVerified.email },
  });
  assert.equal(conflictReq.status, 409);

  // Supplying a fresh email writes pendingEmail ONLY until OTP is verified
  const otpReq = await api('/mobile/auth/otp/request', {
    method: 'POST',
    ip,
    body: { lookupToken: lookup1.body.lookupToken, email: seeds.farmerNoEmail.newEmail },
  });
  assert.equal(otpReq.status, 201);

  const beforeVerify = await prisma.farmer.findUnique({ where: { id: seeds.farmerNoEmail.id } });
  assert.equal(beforeVerify.email, null);
  assert.equal(beforeVerify.emailVerifiedAt, null);
  assert.equal(beforeVerify.pendingEmail, seeds.farmerNoEmail.newEmail);

  // Before OTP verification, lookup must still NOT treat pendingEmail as trusted/locked
  const midLookup = await api('/mobile/auth/lookup', {
    method: 'POST',
    ip,
    body: { mode: 'PHONE', phoneNumber: seeds.farmerNoEmail.phoneLocal, countryCode: '+234', role: 'FARMER' },
  });
  assert.equal(midLookup.body.delivery.emailLocked, false);
  assert.equal(midLookup.body.delivery.emailStatus, 'PENDING');

  // Verify OTP -> email becomes permanent, verified, and pendingEmail is cleared
  const verified = await api('/mobile/auth/otp/verify', {
    method: 'POST',
    ip,
    body: { challengeId: otpReq.body.challengeId, code: otpReq.body.devCode },
  });
  assert.equal(verified.status, 201);
  assert.equal(verified.body.session.farmer.memberId, seeds.farmerNoEmail.memberId);

  const afterVerify = await prisma.farmer.findUnique({ where: { id: seeds.farmerNoEmail.id } });
  assert.equal(afterVerify.email, seeds.farmerNoEmail.newEmail);
  assert.ok(afterVerify.emailVerifiedAt);
  assert.equal(afterVerify.pendingEmail, null);

  // No duplicate farmer record created
  const count = await prisma.farmer.count({ where: { email: seeds.farmerNoEmail.newEmail } });
  assert.equal(count, 1);

  // Returning farmer login: must show locked masked email without re-entry
  await new Promise((r) => setTimeout(r, 2100));
  const returningLookup = await api('/mobile/auth/lookup', {
    method: 'POST',
    ip,
    body: { mode: 'PHONE', phoneNumber: '8031110002', countryCode: '+234', role: 'FARMER' },
  });
  assert.equal(returningLookup.status, 201);
  assert.equal(returningLookup.body.delivery.emailLocked, true);
  assert.equal(returningLookup.body.delivery.emailStatus, 'VERIFIED');
  assert.ok(returningLookup.body.delivery.maskedEmail);
});

test('4. Legacy farmer with unverified email column -> treated as registered email & stamped verified after OTP', async () => {
  const ip = nextIp();
  const lookup = await api('/mobile/auth/lookup', {
    method: 'POST',
    ip,
    body: { mode: 'PHONE', phoneNumber: seeds.farmerLegacyEmail.phoneLocal, countryCode: '+234', role: 'FARMER' },
  });
  assert.equal(lookup.status, 201);
  assert.equal(lookup.body.delivery.emailLocked, true);
  assert.equal(lookup.body.delivery.emailStatus, 'REGISTERED');

  const otpReq = await api('/mobile/auth/otp/request', {
    method: 'POST',
    ip,
    body: { lookupToken: lookup.body.lookupToken },
  });
  assert.equal(otpReq.status, 201);

  const verified = await api('/mobile/auth/otp/verify', {
    method: 'POST',
    ip,
    body: { challengeId: otpReq.body.challengeId, code: otpReq.body.devCode },
  });
  assert.equal(verified.status, 201);

  const updated = await prisma.farmer.findUnique({ where: { id: seeds.farmerLegacyEmail.id } });
  assert.ok(updated.emailVerifiedAt);
});

test('5 & 6. Unknown phone number returns 404 without creating records; invalid email returns 400', async () => {
  const ip = nextIp();
  const unknown = await api('/mobile/auth/lookup', {
    method: 'POST',
    ip,
    body: { mode: 'PHONE', phoneNumber: seeds.unknownPhone, countryCode: '+234', role: 'FARMER' },
  });
  assert.equal(unknown.status, 404);
  const createdFarmer = await prisma.farmer.findFirst({ where: { phoneNumber: { contains: '99998877' } } });
  assert.equal(createdFarmer, null);

  const badEmail = await api('/mobile/auth/lookup', {
    method: 'POST',
    ip,
    body: { mode: 'EMAIL', email: 'not-an-email' },
  });
  assert.equal(badEmail.status, 400);
});

test('7, 8, 9, 10 & 11. Incorrect OTP attempt limit, expired OTP, reused OTP, resend invalidates previous OTP, and disabled SMS rejected', async () => {
  const ip = nextIp();
  const lookup = await api('/mobile/auth/lookup', {
    method: 'POST',
    ip,
    body: { mode: 'PHONE', phoneNumber: seeds.farmerVerified.phoneLocal, countryCode: '+234', role: 'FARMER' },
  });
  assert.equal(lookup.status, 201);

  // Disabled phone SMS channel must return clear 400
  const smsTry = await api('/mobile/auth/otp/request', {
    method: 'POST',
    ip,
    body: { lookupToken: lookup.body.lookupToken, channel: 'SMS' },
  });
  assert.equal(smsTry.status, 400);

  // Wait past 2s cooldown from earlier test on same farmer
  await new Promise((r) => setTimeout(r, 2100));

  const otp1 = await api('/mobile/auth/otp/request', {
    method: 'POST',
    ip,
    body: { lookupToken: lookup.body.lookupToken },
  });
  assert.equal(otp1.status, 201);

  // Resend cooldown enforced (< 2s)
  const tooSoon = await api('/mobile/auth/otp/request', {
    method: 'POST',
    ip,
    body: { lookupToken: lookup.body.lookupToken },
  });
  assert.equal(tooSoon.status, 429);

  // Wait cooldown, request second OTP -> first OTP must be invalidated
  await new Promise((r) => setTimeout(r, 2100));
  const otp2 = await api('/mobile/auth/otp/request', {
    method: 'POST',
    ip,
    body: { lookupToken: lookup.body.lookupToken },
  });
  assert.equal(otp2.status, 201);

  const useOld = await api('/mobile/auth/otp/verify', {
    method: 'POST',
    ip,
    body: { challengeId: otp1.body.challengeId, code: otp1.body.devCode },
  });
  assert.equal(useOld.status, 401);

  // Incorrect OTP brute-force limit (OTP_MAX_ATTEMPTS = 3)
  const wrongCode = otp2.body.devCode === '000000' ? '111111' : '000000';
  for (let i = 0; i < 3; i += 1) {
    const bad = await api('/mobile/auth/otp/verify', {
      method: 'POST',
      ip,
      body: { challengeId: otp2.body.challengeId, code: wrongCode },
    });
    assert.equal(bad.status, 401);
  }
  // Even the right code is now blocked after maxAttempts exhausted
  const blocked = await api('/mobile/auth/otp/verify', {
    method: 'POST',
    ip,
    body: { challengeId: otp2.body.challengeId, code: otp2.body.devCode },
  });
  assert.equal(blocked.status, 401);

  // Request otp3, test expired OTP
  await new Promise((r) => setTimeout(r, 2100));
  const otp3 = await api('/mobile/auth/otp/request', {
    method: 'POST',
    ip,
    body: { lookupToken: lookup.body.lookupToken },
  });
  assert.equal(otp3.status, 201);
  await prisma.mobileOtpChallenge.update({
    where: { id: otp3.body.challengeId },
    data: { expiresAt: new Date(Date.now() - 60_000) },
  });
  const expired = await api('/mobile/auth/otp/verify', {
    method: 'POST',
    ip,
    body: { challengeId: otp3.body.challengeId, code: otp3.body.devCode },
  });
  assert.equal(expired.status, 401);

  // Request otp4, verify once (succeeds), reuse same OTP (rejected)
  await new Promise((r) => setTimeout(r, 2100));
  const otp4 = await api('/mobile/auth/otp/request', {
    method: 'POST',
    ip,
    body: { lookupToken: lookup.body.lookupToken },
  });
  assert.equal(otp4.status, 201);
  const firstUse = await api('/mobile/auth/otp/verify', {
    method: 'POST',
    ip,
    body: { challengeId: otp4.body.challengeId, code: otp4.body.devCode },
  });
  assert.equal(firstUse.status, 201);
  const secondUse = await api('/mobile/auth/otp/verify', {
    method: 'POST',
    ip,
    body: { challengeId: otp4.body.challengeId, code: otp4.body.devCode },
  });
  assert.equal(secondUse.status, 401);
});

test('12. Non-farmer role (Ward Agent) email OTP authentication remains unaffected', async () => {
  const ip = nextIp();
  const lookup = await api('/mobile/auth/lookup', {
    method: 'POST',
    ip,
    body: { mode: 'EMAIL', email: seeds.wardAgent.email, role: 'WARD_AGENT' },
  });
  assert.equal(lookup.status, 201);

  const otpReq = await api('/mobile/auth/otp/request', {
    method: 'POST',
    ip,
    body: { lookupToken: lookup.body.lookupToken },
  });
  assert.equal(otpReq.status, 201);

  const verified = await api('/mobile/auth/otp/verify', {
    method: 'POST',
    ip,
    body: { challengeId: otpReq.body.challengeId, code: otpReq.body.devCode },
  });
  assert.equal(verified.status, 201);
  assert.equal(verified.body.session.account.role, 'WARD_AGENT');
});
