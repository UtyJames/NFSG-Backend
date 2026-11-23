import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

/**
 * End-to-end tests for FEATURE 03 Application Guide versioned persistence
 * and Messages inbox availability across fresh and existing accounts.
 */
const require = createRequire(import.meta.url);
const { PrismaClient } = require('@prisma/client');

const API_URL = (process.env.MOBILE_E2E_API_URL || 'http://127.0.0.1:3001/api').replace(/\/$/, '');
const DB_URL = process.env.DATABASE_URL || '';
if (!DB_URL.includes('localhost') && !DB_URL.includes('127.0.0.1')) {
  throw new Error('Refusing to run E2E test: DATABASE_URL must point to localhost / 127.0.0.1');
}

const prisma = new PrismaClient();
let ipSeq = 180;
const nextIp = () => `198.51.100.${++ipSeq}`;

async function api(path, { method = 'GET', body, token, ip } = {}) {
  const res = await fetch(`${API_URL}${path}`, {
    method,
    headers: {
      Accept: 'application/json',
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(ip ? { 'X-Forwarded-For': ip } : {}),
    },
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

async function signInPhoneSms(phoneNumber) {
  const ip = nextIp();
  const lookup = await api('/mobile/auth/lookup', {
    method: 'POST',
    ip,
    body: { mode: 'PHONE', phoneNumber, countryCode: '+234' },
  });
  assert.equal(lookup.status, 201);
  await prisma.mobileOtpChallenge.deleteMany({ where: { identifier: lookup.data.identifier } });
  const req = await api('/mobile/auth/otp/request', {
    method: 'POST',
    ip,
    body: { lookupToken: lookup.data.lookupToken },
  });
  assert.equal(req.status, 201);
  assert.ok(req.data.devCode);
  return api('/mobile/auth/otp/verify', {
    method: 'POST',
    ip,
    body: { challengeId: req.data.challengeId, code: req.data.devCode },
  });
}

async function signInEmail(email) {
  const ip = nextIp();
  const lookup = await api('/mobile/auth/lookup', {
    method: 'POST',
    ip,
    body: { mode: 'EMAIL', email },
  });
  assert.equal(lookup.status, 201);
  await prisma.mobileOtpChallenge.deleteMany({ where: { identifier: lookup.data.identifier } });
  const req = await api('/mobile/auth/otp/request', {
    method: 'POST',
    ip,
    body: { lookupToken: lookup.data.lookupToken },
  });
  assert.equal(req.status, 201);
  return api('/mobile/auth/otp/verify', {
    method: 'POST',
    ip,
    body: { challengeId: req.data.challengeId, code: req.data.devCode },
  });
}

test('Fresh Farmer account starts without guide completion and persists versioned guide + autoShow settings across logins', async () => {
  await prisma.mobileAccount.deleteMany({ where: { phoneNumber: '+2348133143838' } });
  await prisma.mobileOtpChallenge.deleteMany({ where: { identifier: '+2348133143838' } });

  try {
    const first = await signInPhoneSms('08133143838');
    assert.equal(first.status, 201);
    assert.equal(first.data.session.account.role, 'FARMER');
    assert.equal(first.data.session.account.dashboardPrefs.hasSeenAppGuide, undefined);

    // Complete onboarding so dashboard + notifications unlock
    const onboarded = await api('/mobile/me/onboarding/complete', {
      method: 'POST',
      token: first.data.accessToken,
      body: { avatarUrl: 'https://cdn.example.com/james-guide-test.jpg' },
    });
    assert.equal(onboarded.status, 201);
    assert.equal(onboarded.data.onboarding.complete, true);

    // Messages inbox available
    const inbox = await api('/mobile/notifications', { token: first.data.accessToken });
    assert.equal(inbox.status, 200);
    assert.ok(Array.isArray(inbox.data.items));

    // Persist first-time guide completion + disable auto-show
    const saved = await api('/mobile/me/preferences', {
      method: 'PATCH',
      token: first.data.accessToken,
      body: {
        dashboardPrefs: {
          hasSeenAppGuide: true,
          appGuideVersion: 1,
          autoShowAppGuide: false,
        },
      },
    });
    assert.equal(saved.status, 200);
    assert.equal(saved.data.dashboardPrefs.hasSeenAppGuide, true);
    assert.equal(saved.data.dashboardPrefs.appGuideVersion, 1);
    assert.equal(saved.data.dashboardPrefs.autoShowAppGuide, false);

    // Subsequent unrelated dashboard preference toggle must preserve guide fields
    const merged = await api('/mobile/me/preferences', {
      method: 'PATCH',
      token: first.data.accessToken,
      body: { dashboardPrefs: { weather: false } },
    });
    assert.equal(merged.status, 200);
    assert.equal(merged.data.dashboardPrefs.weather, false);
    assert.equal(merged.data.dashboardPrefs.hasSeenAppGuide, true);
    assert.equal(merged.data.dashboardPrefs.appGuideVersion, 1);
    assert.equal(merged.data.dashboardPrefs.autoShowAppGuide, false);

    // Re-authenticating retrieves the persisted guide flags
    const secondLogin = await signInPhoneSms('08133143838');
    assert.equal(secondLogin.status, 201);
    assert.equal(secondLogin.data.session.account.dashboardPrefs.hasSeenAppGuide, true);
    assert.equal(secondLogin.data.session.account.dashboardPrefs.appGuideVersion, 1);
    assert.equal(secondLogin.data.session.account.dashboardPrefs.autoShowAppGuide, false);
  } finally {
    await prisma.mobileAccount.deleteMany({ where: { phoneNumber: '+2348133143838' } });
    await prisma.mobileOtpChallenge.deleteMany({ where: { identifier: '+2348133143838' } });
  }
});

test('Existing Ward Agent and LGA Coordinator accounts persist guide state & access notifications', async () => {
  const agent = await signInEmail('agent.tarauni@nfsg.org.ng');
  assert.equal(agent.status, 201);
  assert.equal(agent.data.session.account.role, 'WARD_AGENT');
  const agentId = agent.data.session.account.id;
  const origAgentPrefs = agent.data.session.account.dashboardPrefs;

  const lga = await signInEmail('lga.tarauni@nfsg.org.ng');
  assert.equal(lga.status, 201);
  assert.equal(lga.data.session.account.role, 'LGA_COORDINATOR');
  const lgaId = lga.data.session.account.id;
  const origLgaPrefs = lga.data.session.account.dashboardPrefs;

  try {
    assert.equal((await api('/mobile/notifications', { token: agent.data.accessToken })).status, 200);
    assert.equal((await api('/mobile/notifications', { token: lga.data.accessToken })).status, 200);

    const agentPref = await api('/mobile/me/preferences', {
      method: 'PATCH',
      token: agent.data.accessToken,
      body: { dashboardPrefs: { hasSeenAppGuide: true, appGuideVersion: 1 } },
    });
    assert.equal(agentPref.status, 200);
    assert.equal(agentPref.data.dashboardPrefs.appGuideVersion, 1);

    const lgaPref = await api('/mobile/me/preferences', {
      method: 'PATCH',
      token: lga.data.accessToken,
      body: { dashboardPrefs: { hasSeenAppGuide: true, appGuideVersion: 1, autoShowAppGuide: true } },
    });
    assert.equal(lgaPref.status, 200);
    assert.equal(lgaPref.data.dashboardPrefs.hasSeenAppGuide, true);
  } finally {
    await prisma.mobileAccount.update({ where: { id: agentId }, data: { dashboardPrefs: origAgentPrefs ?? {} } });
    await prisma.mobileAccount.update({ where: { id: lgaId }, data: { dashboardPrefs: origLgaPrefs ?? {} } });
  }
});

test.after(async () => {
  await prisma.$disconnect();
});
