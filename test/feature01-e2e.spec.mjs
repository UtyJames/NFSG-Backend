import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

/**
 * End-to-end integration tests covering all 10 FEATURE 01 acceptance criteria
 * against the running local NestJS API and local dev PostgreSQL instance.
 *
 * Refuses to run against any non-localhost database.
 */
const require = createRequire(import.meta.url);
const { PrismaClient } = require('@prisma/client');

const API_URL = (process.env.MOBILE_E2E_API_URL || 'http://127.0.0.1:3001/api').replace(/\/$/, '');
const DB_URL = process.env.DATABASE_URL || '';
if (!DB_URL.includes('localhost') && !DB_URL.includes('127.0.0.1')) {
  throw new Error('Refusing to run E2E test: DATABASE_URL must point to localhost / 127.0.0.1');
}

const prisma = new PrismaClient();
let ipCounter = 10;
const nextIp = () => `198.51.100.${++ipCounter}`;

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
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  return { status: res.status, data };
}

async function clearOtpCooldown(identifier) {
  await prisma.mobileOtpChallenge.deleteMany({ where: { identifier } });
}

async function signIn({ mode, phoneNumber, countryCode = '+234', email, fallbackEmail, ip }) {
  const ipAddr = ip || nextIp();
  const lookup = await api('/mobile/auth/lookup', {
    method: 'POST',
    ip: ipAddr,
    body: mode === 'PHONE' ? { mode, phoneNumber, countryCode } : { mode, email },
  });
  assert.equal(lookup.status, 201, `lookup failed: ${JSON.stringify(lookup.data)}`);
  await clearOtpCooldown(lookup.data.identifier);

  const otpReq = await api('/mobile/auth/otp/request', {
    method: 'POST',
    ip: ipAddr,
    body: {
      lookupToken: lookup.data.lookupToken,
      ...(fallbackEmail ? { email: fallbackEmail } : {}),
    },
  });
  assert.equal(otpReq.status, 201, `otp/request failed: ${JSON.stringify(otpReq.data)}`);
  assert.ok(otpReq.data.devCode, 'MOBILE_OTP_DEV_ECHO must be enabled on the local dev backend');

  const verify = await api('/mobile/auth/otp/verify', {
    method: 'POST',
    ip: ipAddr,
    body: { challengeId: otpReq.data.challengeId, code: otpReq.data.devCode },
  });
  return verify;
}

test('AC 1, 2, 5, 10: Amina authenticates via phone & email with single account, neutral lookup, and web compatibility', async () => {
  // AC 10: Neutral lookup never reveals existence
  const lookupAmina = await api('/mobile/auth/lookup', {
    method: 'POST',
    ip: nextIp(),
    body: { mode: 'PHONE', phoneNumber: '08031112233', countryCode: '+234' },
  });
  const lookupUnknown = await api('/mobile/auth/lookup', {
    method: 'POST',
    ip: nextIp(),
    body: { mode: 'PHONE', phoneNumber: '08090009999', countryCode: '+234' },
  });
  assert.equal(lookupAmina.status, 201);
  assert.equal(lookupUnknown.status, 201);
  assert.deepEqual(Object.keys(lookupAmina.data).sort(), Object.keys(lookupUnknown.data).sort());
  assert.equal(lookupAmina.data.message, lookupUnknown.data.message);

  // AC 10: Existing website registration endpoint remains compatible
  const webStatus = await api('/farmers/status?query=NFSG/2026/DEMOAMINA01');
  assert.equal(webStatus.status, 200);
  assert.equal(webStatus.data.memberId, 'NFSG/2026/DEMOAMINA01');

  // AC 1: Existing farmer authenticates via registered phone (+ verified record email fallback)
  const phoneLogin = await signIn({
    mode: 'PHONE',
    phoneNumber: '08031112233',
    fallbackEmail: 'amina.farmer@example.com',
  });
  assert.equal(phoneLogin.status, 201);
  assert.equal(phoneLogin.data.accountNotFound, false);
  assert.equal(phoneLogin.data.session.account.role, 'FARMER');
  assert.equal(phoneLogin.data.session.farmer.memberId, 'NFSG/2026/DEMOAMINA01');

  // AC 2 & 5: Existing farmer authenticates via registered email -> reuses same MobileAccount, zero duplicates
  const emailLogin = await signIn({ mode: 'EMAIL', email: 'amina.farmer@example.com' });
  assert.equal(emailLogin.status, 201);
  assert.equal(emailLogin.data.accountNotFound, false);
  assert.equal(emailLogin.data.session.account.id, phoneLogin.data.session.account.id);

  const aminaFarmer = await prisma.farmer.findUnique({ where: { memberId: 'NFSG/2026/DEMOAMINA01' } });
  const linkedAccounts = await prisma.mobileAccount.count({ where: { farmerId: aminaFarmer.id } });
  const farmersWithPhone = await prisma.farmer.count({ where: { phoneNumber: '08031112233' } });
  assert.equal(linkedAccounts, 1);
  assert.equal(farmersWithPhone, 1);
});

test('AC 3, 4: Ward Agent and LGA Coordinator are identified automatically from database records', async () => {
  const agentLogin = await signIn({ mode: 'EMAIL', email: 'agent.tarauni@nfsg.org.ng' });
  assert.equal(agentLogin.status, 201);
  assert.equal(agentLogin.data.accountNotFound, false);
  assert.equal(agentLogin.data.session.account.role, 'WARD_AGENT');
  assert.equal(agentLogin.data.session.wardAgent.agentId, 'NFSG-WARD/2026/DEMO01');
  assert.equal(agentLogin.data.session.wardAgent.ward, 'Unguwa Uku');

  const lgaLogin = await signIn({ mode: 'EMAIL', email: 'lga.tarauni@nfsg.org.ng' });
  assert.equal(lgaLogin.status, 201);
  assert.equal(lgaLogin.data.accountNotFound, false);
  assert.equal(lgaLogin.data.session.account.role, 'LGA_COORDINATOR');
  assert.equal(lgaLogin.data.session.lgaCoordinator.coordinatorId, 'NFSG-LGA/2026/DEMO01');
  assert.equal(lgaLogin.data.session.lgaCoordinator.lga, 'Tarauni');
});

test('AC 5: Unlinked phone-only farmer can complete two-factor phone+NIN claim without duplicate Farmer', async () => {
  const email = 'musa.e2e.claim@example.com';
  await prisma.mobileAccount.deleteMany({ where: { email } });
  try {
    const login = await signIn({ mode: 'EMAIL', email });
    assert.equal(login.status, 201);
    assert.equal(login.data.accountNotFound, true);
    assert.equal(login.data.session.account.registrationRequired, true);
    const token = login.data.accessToken;

    // Dashboard blocked while unlinked/incomplete
    const blocked = await api('/mobile/farmer/farms', { token });
    assert.equal(blocked.status, 403);
    assert.equal(blocked.data.code, 'ONBOARDING_INCOMPLETE');

    // Wrong NIN rejected
    const badClaim = await api('/mobile/me/claim', {
      method: 'POST',
      token,
      body: { phoneNumber: '08052223344', idNumber: '99999999999' },
    });
    assert.equal(badClaim.status, 400);

    // Valid phone + NIN links Musa without creating duplicate Farmer row
    const okClaim = await api('/mobile/me/claim', {
      method: 'POST',
      token,
      body: { phoneNumber: '08052223344', idNumber: '23456789012' },
    });
    assert.equal(okClaim.status, 201);
    assert.equal(okClaim.data.linked, true);
    assert.equal(okClaim.data.session.farmer.memberId, 'NFSG/2026/DEMOMUSA002');
    const musaCount = await prisma.farmer.count({ where: { phoneNumber: '08052223344' } });
    assert.equal(musaCount, 1);
  } finally {
    await prisma.mobileAccount.deleteMany({ where: { email } });
    await clearOtpCooldown(email);
  }
});

test('AC 6, 7: Incomplete onboarding blocks dashboard, saves partial progress, and unlocks once complete', async () => {
  const login = await signIn({ mode: 'EMAIL', email: 'amina.farmer@example.com' });
  const accountId = login.data.session.account.id;
  const orig = await prisma.mobileAccount.findUnique({
    where: { id: accountId },
    select: { avatarUrl: true, onboardingCompletedAt: true },
  });
  const token = login.data.accessToken;

  try {
    // Force incomplete onboarding (missing profile picture)
    await prisma.mobileAccount.update({
      where: { id: accountId },
      data: { avatarUrl: null, onboardingCompletedAt: null },
    });

    const statusRes = await api('/mobile/me/onboarding', { token });
    assert.equal(statusRes.status, 200);
    assert.equal(statusRes.data.complete, false);
    assert.ok(statusRes.data.missing.includes('Profile picture'));

    // Dashboard route returns 403 ONBOARDING_INCOMPLETE
    const blockedDashboard = await api('/mobile/farmer/farms', { token });
    assert.equal(blockedDashboard.status, 403);
    assert.equal(blockedDashboard.data.code, 'ONBOARDING_INCOMPLETE');

    // Save partial progress without profile picture -> progress saved, dashboard STILL blocked
    const partial = await api('/mobile/me/onboarding/complete', {
      method: 'POST',
      token,
      body: { farmersAssociation: 'Tarauni Women Rice Growers' },
    });
    assert.equal(partial.status, 201);
    assert.equal(partial.data.onboarding.complete, false);
    const stillBlocked = await api('/mobile/farmer/farms', { token });
    assert.equal(stillBlocked.status, 403);

    // Provide remaining mandatory profile picture -> completes onboarding & unlocks dashboard
    const done = await api('/mobile/me/onboarding/complete', {
      method: 'POST',
      token,
      body: { avatarUrl: 'https://cdn.example.com/amina-e2e.jpg' },
    });
    assert.equal(done.status, 201);
    assert.equal(done.data.onboarding.complete, true);
    assert.ok(done.data.session.account.onboardingCompletedAt);

    // AC 7: Completed user enters dashboard directly
    const farms = await api('/mobile/farmer/farms', { token });
    assert.equal(farms.status, 200);
    assert.ok(Array.isArray(farms.data));
  } finally {
    await prisma.mobileAccount.update({
      where: { id: accountId },
      data: {
        avatarUrl: orig.avatarUrl,
        onboardingCompletedAt: orig.onboardingCompletedAt,
      },
    });
  }
});

test('AC 8, 9: Pending and suspended accounts are blocked; unauthorized users cannot cross-access records', async () => {
  // AC 8a: Pending Ward Agent
  const pending = await signIn({ mode: 'EMAIL', email: 'pending.agent@nfsg.org.ng' });
  assert.equal(pending.status, 201);
  assert.equal(pending.data.session.account.status, 'PENDING_APPROVAL');
  const pendingDash = await api('/mobile/agent/dashboard', { token: pending.data.accessToken });
  assert.equal(pendingDash.status, 403);

  // AC 8b: Suspended account blocked at OTP verification and on guarded endpoints
  const chineduLogin = await signIn({ mode: 'EMAIL', email: 'chinedu.okafor@example.com' });
  assert.equal(chineduLogin.status, 201);
  const chineduId = chineduLogin.data.session.account.id;
  const chineduToken = chineduLogin.data.accessToken;
  try {
    await prisma.mobileAccount.update({ where: { id: chineduId }, data: { status: 'SUSPENDED' } });
    const suspendedVerify = await signIn({ mode: 'EMAIL', email: 'chinedu.okafor@example.com' });
    assert.equal(suspendedVerify.status, 403);
    assert.equal(suspendedVerify.data.code, 'ACCOUNT_SUSPENDED');

    const suspendedMe = await api('/mobile/me', { token: chineduToken });
    assert.equal(suspendedMe.status, 403);
  } finally {
    await prisma.mobileAccount.update({ where: { id: chineduId }, data: { status: 'ACTIVE' } });
  }

  // AC 9a: Entering another person's phone number with attacker email cannot unlock their record
  const attackerEmail = 'attacker.e2e@example.com';
  await prisma.mobileAccount.deleteMany({ where: { email: attackerEmail } });
  try {
    const attempt = await signIn({
      mode: 'PHONE',
      phoneNumber: '08031112233',
      fallbackEmail: attackerEmail,
    });
    assert.equal(attempt.status, 201);
    assert.equal(attempt.data.accountNotFound, true);
    assert.equal(attempt.data.session.farmer, null);
  } finally {
    await prisma.mobileAccount.deleteMany({ where: { email: attackerEmail } });
    await clearOtpCooldown('+2348031112233');
  }

  // AC 9b: Authenticated farmer cannot access other roles' dashboards or another farmer's farm
  const aminaLogin = await signIn({ mode: 'EMAIL', email: 'amina.farmer@example.com' });
  const aminaId = aminaLogin.data.session.account.id;
  const origAmina = await prisma.mobileAccount.findUnique({
    where: { id: aminaId },
    select: { avatarUrl: true, onboardingCompletedAt: true },
  });
  const chineduFarm = await prisma.farm.findFirst({
    where: { farmer: { memberId: 'NFSG/2026/DEMOCHIN003' } },
    select: { id: true },
  });

  try {
    await api('/mobile/me/onboarding/complete', {
      method: 'POST',
      token: aminaLogin.data.accessToken,
      body: { avatarUrl: 'https://cdn.example.com/amina-e2e.jpg' },
    });

    assert.equal((await api('/mobile/agent/dashboard', { token: aminaLogin.data.accessToken })).status, 403);
    assert.equal((await api('/mobile/lga/dashboard', { token: aminaLogin.data.accessToken })).status, 403);
    assert.equal((await api('/mobile/admin/overview', { token: aminaLogin.data.accessToken })).status, 401);
    if (chineduFarm) {
      assert.equal(
        (await api(`/mobile/farmer/farms/${chineduFarm.id}`, { token: aminaLogin.data.accessToken })).status,
        404,
      );
    }
  } finally {
    await prisma.mobileAccount.update({
      where: { id: aminaId },
      data: {
        avatarUrl: origAmina.avatarUrl,
        onboardingCompletedAt: origAmina.onboardingCompletedAt,
      },
    });
  }
});

test.after(async () => {
  await prisma.$disconnect();
});
