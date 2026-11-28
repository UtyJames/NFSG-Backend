import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { PrismaClient } = require('@prisma/client');

const API_URL = (process.env.MOBILE_E2E_API_URL || 'http://127.0.0.1:3001/api').replace(/\/$/, '');
const DB_URL = process.env.DATABASE_URL || '';
if (!DB_URL.includes('localhost') && !DB_URL.includes('127.0.0.1')) {
  throw new Error('Refusing to run E2E test: DATABASE_URL must point to localhost / 127.0.0.1');
}

const prisma = new PrismaClient();
let ipCounter = 120;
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

async function registerWithRole({ role, fullName, email, phoneNumber, state = 'Kano', lga = 'Dala', otpChannel }) {
  const ip = nextIp();
  const start = await api('/mobile/auth/register/start', {
    method: 'POST',
    ip,
    body: { role, fullName, email, phoneNumber, countryCode: '+234', state, lga, ...(otpChannel ? { otpChannel } : {}) },
  });
  assert.equal(start.status, 201, `register/start failed for ${role}: ${JSON.stringify(start.data)}`);
  assert.ok(start.data.devCode, 'devCode must be present in dev mode');

  if (role === 'FARMER' && otpChannel === 'PHONE') {
    assert.equal(start.data.identifierType, 'PHONE', 'Farmers opting for phone OTP must verify via phone');
  } else {
    assert.equal(start.data.identifierType, 'EMAIL', `${role} primary OTP must be EMAIL`);
    assert.equal(start.data.deliveryChannel, 'EMAIL', `${role} OTP channel must be EMAIL`);
  }

  // Test invalid OTP first
  const badVerify = await api('/mobile/auth/otp/verify', {
    method: 'POST',
    ip,
    body: { challengeId: start.data.challengeId, code: '000000' },
  });
  assert.equal(badVerify.status, 401);

  const verify = await api('/mobile/auth/otp/verify', {
    method: 'POST',
    ip,
    body: { challengeId: start.data.challengeId, code: start.data.devCode },
  });
  assert.equal(verify.status, 201, `otp/verify failed: ${JSON.stringify(verify.data)}`);
  return verify.data;
}

test('Task 1 E2E: Shared Auth, PIN, Supplier, Agro-Dealer, Off-Taker, and Admin Approvals', async (t) => {
  const tag = Date.now().toString().slice(-6);
  const farmerEmail = `t1.farmer.${tag}@nfsg.test`;
  const farmerPhone = `08011${tag}`;
  const supEmail = `t1.supplier.${tag}@nfsg.test`;
  const supPhone = `08022${tag}`;
  const agdEmail = `t1.agrodealer.${tag}@nfsg.test`;
  const agdPhone = `08033${tag}`;
  const oftEmail = `t1.offtaker.${tag}@nfsg.test`;
  const oftPhone = `08044${tag}`;

  const createdAccountEmails = [farmerEmail, supEmail, agdEmail, oftEmail];

  t.after(async () => {
    await prisma.mobileOtpChallenge.deleteMany({
      where: { email: { in: createdAccountEmails } },
    });
    await prisma.mobileAccount.deleteMany({
      where: { email: { in: createdAccountEmails } },
    });
    await prisma.supplier.deleteMany({ where: { email: supEmail } });
    await prisma.agroDealer.deleteMany({ where: { email: agdEmail } });
    await prisma.offTaker.deleteMany({ where: { officialEmail: oftEmail } });
    await prisma.$disconnect();
  });

  // 1. Farmer registers -> phone OTP channel
  const farmerAuth = await registerWithRole({
    role: 'FARMER',
    fullName: 'Task1 Test Farmer',
    email: farmerEmail,
    phoneNumber: farmerPhone,
  });
  assert.equal(farmerAuth.session.account.role, 'FARMER');

  // 2. PIN setup, PIN login, wrong PIN rejection, biometric flag, and PIN removal
  const setPin = await api('/mobile/me/security/pin', {
    method: 'POST',
    token: farmerAuth.accessToken,
    body: { pin: '2468' },
  });
  assert.equal(setPin.status, 201);
  assert.equal(setPin.data.hasPin, true);

  const badPinLogin = await api('/mobile/auth/pin/login', {
    method: 'POST',
    ip: nextIp(),
    body: { mode: 'EMAIL', email: farmerEmail, pin: '9999' },
  });
  assert.equal(badPinLogin.status, 401);

  const pinLogin = await api('/mobile/auth/pin/login', {
    method: 'POST',
    ip: nextIp(),
    body: { mode: 'EMAIL', email: farmerEmail, pin: '2468' },
  });
  assert.equal(pinLogin.status, 201);
  assert.equal(pinLogin.data.session.account.role, 'FARMER');

  const bioToggle = await api('/mobile/me/security/biometrics', {
    method: 'PATCH',
    token: farmerAuth.accessToken,
    body: { enabled: true },
  });
  assert.equal(bioToggle.status, 200);
  assert.equal(bioToggle.data.biometricEnabled, true);

  const delPin = await api('/mobile/me/security/pin', {
    method: 'DELETE',
    token: farmerAuth.accessToken,
  });
  assert.equal(delPin.status, 200);
  assert.equal(delPin.data.hasPin, false);

  // 3. Supplier registration -> Email OTP -> draft -> submit -> admin approve + separate product approval
  const supAuth = await registerWithRole({
    role: 'SUPPLIER',
    fullName: 'Task1 Supplier Rep',
    email: supEmail,
    phoneNumber: supPhone,
  });
  assert.equal(supAuth.session.account.role, 'SUPPLIER');
  assert.equal(supAuth.session.account.status, 'PENDING_APPROVAL');

  // Operational dashboard blocked while pending
  const supDashBlocked = await api('/mobile/partner/dashboard', { token: supAuth.accessToken });
  assert.equal(supDashBlocked.status, 403);

  // Save draft first
  const supDraft = await api('/mobile/partner/supplier/profile', {
    method: 'PATCH',
    token: supAuth.accessToken,
    body: { supplierType: 'COMPANY', companyName: 'GreenSeeds Nigeria Ltd', submit: false },
  });
  assert.equal(supDraft.status, 200);
  assert.equal(supDraft.data.supplier.isDraft, true);

  // Add a seed product
  const supProd = await api('/mobile/partner/supplier/products', {
    method: 'POST',
    token: supAuth.accessToken,
    body: {
      name: 'FARO 44 Certified Rice Seed',
      category: 'Seeds',
      availableQuantity: 500,
      unit: 'kg',
      isSeed: true,
      cropType: 'Rice',
      variety: 'FARO 44',
      nascCertDetails: 'NASC-2026-001',
    },
  });
  assert.equal(supProd.status, 201);
  assert.equal(supProd.data.product.status, 'PENDING');

  // Submit supplier profile
  const supSubmit = await api('/mobile/partner/supplier/profile', {
    method: 'PATCH',
    token: supAuth.accessToken,
    body: {
      supplierType: 'COMPANY',
      companyName: 'GreenSeeds Nigeria Ltd',
      rcNumber: `RC-${tag}`,
      address: '12 Agro Park Road',
      state: 'Kano',
      lga: 'Dala',
      submit: true,
    },
  });
  assert.equal(supSubmit.status, 200);
  assert.equal(supSubmit.data.supplier.isDraft, false);

  // 4. Agro-Dealer registration -> Email OTP -> categories -> submit
  const agdAuth = await registerWithRole({
    role: 'AGRO_DEALER',
    fullName: 'Task1 Agro Dealer',
    email: agdEmail,
    phoneNumber: agdPhone,
  });
  assert.equal(agdAuth.session.account.role, 'AGRO_DEALER');
  const agdBlocked = await api('/mobile/agro-dealer/dashboard', { token: agdAuth.accessToken });
  assert.equal(agdBlocked.status, 403);

  const agdSubmit = await api('/mobile/agro-dealer/profile', {
    method: 'PATCH',
    token: agdAuth.accessToken,
    body: {
      businessName: 'Kano Agro Inputs Store',
      businessType: 'RETAILER',
      businessAddress: '45 Market Lane',
      productCategories: ['Seeds', 'Fertilisers', 'Herbicides'],
      submit: true,
    },
  });
  assert.equal(agdSubmit.status, 200);
  assert.equal(agdSubmit.data.agroDealer.isDraft, false);

  // 5. Off-Taker registration -> Email OTP -> warehouses -> commodity requirements -> submit
  const oftAuth = await registerWithRole({
    role: 'OFF_TAKER',
    fullName: 'Task1 OffTaker Contact',
    email: oftEmail,
    phoneNumber: oftPhone,
  });
  assert.equal(oftAuth.session.account.role, 'OFF_TAKER');
  const oftBlocked = await api('/mobile/off-taker/dashboard', { token: oftAuth.accessToken });
  assert.equal(oftBlocked.status, 403);

  const wh = await api('/mobile/off-taker/warehouses', {
    method: 'POST',
    token: oftAuth.accessToken,
    body: {
      name: 'Kano Silo 1',
      address: '8 Industrial Layout',
      state: 'Kano',
      lga: 'Dala',
      contactName: 'Sadiq Musa',
      contactPhone: '08055555555',
    },
  });
  assert.equal(wh.status, 201);

  const reqItem = await api('/mobile/off-taker/commodity-requirements', {
    method: 'POST',
    token: oftAuth.accessToken,
    body: {
      commodity: 'Maize',
      requiredQuantity: 100,
      unit: 'Metric Tonnes (MT)',
      requiredGrade: 'Grade A',
      moistureContent: 'Max 12%',
    },
  });
  assert.equal(reqItem.status, 201);

  const oftSubmit = await api('/mobile/off-taker/profile', {
    method: 'PATCH',
    token: oftAuth.accessToken,
    body: {
      companyName: 'Savanna Grain Processors Ltd',
      companyType: 'PROCESSOR',
      companyAddress: '8 Industrial Layout',
      submit: true,
    },
  });
  assert.equal(oftSubmit.status, 200);
  assert.equal(oftSubmit.data.offTaker.isDraft, false);

  // 6. Admin approves Supplier (product stays PENDING), Agro-Dealer, and Off-Taker
  const adminUser = await prisma.adminUser.findFirst();
  assert.ok(adminUser, 'Seeded admin user must exist');

  // Approve via Prisma + AdminService equivalent or direct /admin if we sign in;
  // let's sign in to /mobile/auth/lookup or directly verify admin endpoints using admin JWT!
  const jwt = require('jsonwebtoken');
  const adminJwt = jwt.sign(
    { sub: adminUser.id, email: adminUser.email, role: adminUser.role },
    process.env.JWT_SECRET || 'nfsg_super_secret_key_change_in_prod',
    { expiresIn: '1h' },
  );

  const supApprove = await api(`/admin/registrations/supplier/${supSubmit.data.supplier.id}/status`, {
    method: 'PATCH',
    token: adminJwt,
    body: { status: 'APPROVED' },
  });
  assert.equal(supApprove.status, 200);

  // Supplier dashboard now works, and product is still PENDING (separate approval!)
  const supDash = await api('/mobile/partner/dashboard', { token: supAuth.accessToken });
  assert.equal(supDash.status, 200);
  assert.equal(supDash.data.products[0].status, 'PENDING');

  // Approve product separately
  const prodApprove = await api(`/admin/supplier-products/${supProd.data.product.id}/status`, {
    method: 'PATCH',
    token: adminJwt,
    body: { status: 'APPROVED' },
  });
  assert.equal(prodApprove.status, 200);
  assert.equal(prodApprove.data.product.status, 'APPROVED');

  // Approve Agro-Dealer & access dashboard
  const agdApprove = await api(`/admin/registrations/agro-dealer/${agdSubmit.data.agroDealer.id}/status`, {
    method: 'PATCH',
    token: adminJwt,
    body: { status: 'APPROVED' },
  });
  assert.equal(agdApprove.status, 200);
  const agdDash = await api('/mobile/agro-dealer/dashboard', { token: agdAuth.accessToken });
  assert.equal(agdDash.status, 200);
  assert.equal(agdDash.data.metrics.categoriesCount, 3);

  // Approve Off-Taker, access dashboard, and submit Procurement Request
  const oftApprove = await api(`/admin/registrations/off-taker/${oftSubmit.data.offTaker.id}/status`, {
    method: 'PATCH',
    token: adminJwt,
    body: { status: 'APPROVED' },
  });
  assert.equal(oftApprove.status, 200);

  const procReq = await api('/mobile/off-taker/procurement-requests', {
    method: 'POST',
    token: oftAuth.accessToken,
    body: {
      commodity: 'Maize',
      quantity: 50,
      unit: 'Metric Tonnes (MT)',
      warehouseId: wh.data.warehouse.id,
      qualityRequirements: 'Grade A clean yellow maize',
    },
  });
  assert.equal(procReq.status, 201);
  assert.equal(procReq.data.request.commodity, 'Maize');

  const adminProcList = await api('/admin/procurement-requests', { token: adminJwt });
  assert.equal(adminProcList.status, 200);
  assert.ok(adminProcList.data.requests.some((r) => r.id === procReq.data.request.id));
});
