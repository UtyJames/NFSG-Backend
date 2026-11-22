import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import 'reflect-metadata';

/**
 * Mobile authentication contract tests.
 *
 * Run with: npm run test:mobile-auth
 * (`nest build` first, then Node's built-in test runner against dist/.)
 *
 * These tests intentionally need no database or mail/SMS provider. They cover
 * the two security invariants that are easiest to regress:
 *   1. The public lookup endpoint never reveals account existence.
 *   2. Dashboard access is only granted when the role-specific onboarding
 *      checklist is fully satisfied and the account is not restricted.
 */
const require = createRequire(import.meta.url);

const { MobileAuthService } = require('../dist/mobile/auth/mobile-auth.service.js');
const { evaluateOnboarding } = require('../dist/mobile/auth/onboarding.js');
const { normalizePhone, maskEmail, maskPhone } = require('../dist/mobile/common/phone.util.js');
const {
  authoritativeRole,
  effectiveStatus,
  MobileAuthGuard,
  MOBILE_ALLOW_INCOMPLETE_ONBOARDING_KEY,
} = require('../dist/mobile/common/mobile-auth.guard.js');
const { Reflector } = require('@nestjs/core');
const { ForbiddenException } = require('@nestjs/common');

// ── Neutral lookup (no account enumeration) ─────────────────────────────────

function createService() {
  let databaseTouches = 0;
  const prisma = new Proxy(
    {},
    {
      get() {
        databaseTouches++;
        throw new Error('The public lookup endpoint must not query the database.');
      },
    },
  );
  const mail = { sendMobileOtp: async () => true };
  const sms = { get enabled() { return false; }, sendOtp: async () => true };
  const tokens = { signLookup: () => 'signed-lookup-token' };
  return {
    service: new MobileAuthService(prisma, mail, sms, tokens),
    databaseTouches: () => databaseTouches,
  };
}

test('lookup never queries the database', async () => {
  const { service, databaseTouches } = createService();
  await service.lookup({ mode: 'PHONE', phoneNumber: '08031234567' }, '203.0.113.10');
  assert.equal(databaseTouches(), 0);
});

test('lookup returns the same shape for registered and unregistered contacts', async () => {
  const { service } = createService();

  const a = await service.lookup({ mode: 'PHONE', phoneNumber: '08031234567' }, '203.0.113.11');
  const b = await service.lookup({ mode: 'PHONE', phoneNumber: '08099998888' }, '203.0.113.11');
  const c = await service.lookup({ mode: 'EMAIL', email: 'someone@example.com' }, '203.0.113.11');

  const keys = ['delivery', 'identifier', 'lookupToken', 'message', 'mode'];
  assert.deepEqual(Object.keys(a).sort(), keys);
  assert.deepEqual(Object.keys(b).sort(), keys);
  assert.deepEqual(Object.keys(c).sort(), keys);

  // Nothing that could confirm or deny an NFSG record.
  for (const response of [a, b, c]) {
    assert.equal('result' in response, false);
    assert.equal('email' in response, false);
    assert.equal('canUseOtherEmail' in response, false);
    assert.equal('account' in response, false);
  }

  // Identical copy for every contact, including the security rationale.
  assert.equal(a.message, b.message);
  assert.equal(a.message, c.message);
  assert.match(a.message, /does not reveal whether an account exists/i);
});

test('lookup returns masked delivery hints without record data', async () => {
  const { service } = createService();
  const phone = await service.lookup({ mode: 'PHONE', phoneNumber: '08031234567' }, '203.0.113.12');
  assert.equal(phone.delivery.channel, 'EMAIL');
  assert.equal(phone.delivery.requiresEmail, true);
  assert.equal(phone.delivery.maskedPhone, maskPhone('+2348031234567'));
  assert.equal(phone.delivery.maskedEmail, null);

  const email = await service.lookup({ mode: 'EMAIL', email: 'Person@Example.com' }, '203.0.113.12');
  assert.equal(email.identifier, 'person@example.com');
  assert.equal(email.delivery.channel, 'EMAIL');
  assert.equal(email.delivery.requiresEmail, false);
  assert.equal(email.delivery.maskedEmail, maskEmail('person@example.com'));
});

test('lookup rejects malformed contacts with a 400', async () => {
  const { service } = createService();
  await assert.rejects(
    () => service.lookup({ mode: 'PHONE', phoneNumber: '12' }, '203.0.113.13'),
    (err) => err?.getStatus?.() === 400,
  );
  await assert.rejects(
    () => service.lookup({ mode: 'EMAIL', email: 'not-an-email' }, '203.0.113.13'),
    (err) => err?.getStatus?.() === 400,
  );
});

// ── Phone normalisation ─────────────────────────────────────────────────────

test('Nigerian phone formats converge on one identifier', () => {
  const forms = ['08031234567', '+2348031234567', '2348031234567', '8031234567'];
  const normalized = forms.map((v) => normalizePhone(v)?.e164);
  assert.deepEqual(normalized, ['+2348031234567', '+2348031234567', '+2348031234567', '+2348031234567']);
  assert.equal(normalizePhone('12345'), null);
});

// ── Role derivation and restricted statuses ─────────────────────────────────

const account = (role, overrides = {}) => ({
  id: 'acct_test',
  phoneNumber: '+2348031234567',
  email: 'member@example.com',
  avatarUrl: 'https://cdn.example.com/avatar.jpg',
  role,
  status: 'ACTIVE',
  onboardingCompletedAt: null,
  claimStatus: 'VERIFIED',
  ninStatus: 'PENDING',
  bvnStatus: 'NOT_SUBMITTED',
  bvnLast4: null,
  dashboardPrefs: {},
  createdAt: new Date(),
  farmer: null,
  wardAgent: null,
  lgaCoordinator: null,
  supplier: null,
  distributor: null,
  adminUser: null,
  ...overrides,
});

test('role is derived from database records, never the client', () => {
  const admin = { role: 'ADMIN' };
  assert.equal(
    authoritativeRole(account('FARMER', { adminUser: admin, farmer: { id: 'f' } })),
    'STAFF',
  );
  assert.equal(
    authoritativeRole(account('FARMER', { adminUser: { role: 'SUPER_ADMIN' } })),
    'SUPER_ADMIN',
  );
  assert.equal(
    authoritativeRole(account('FARMER', { lgaCoordinator: { id: 'l' }, wardAgent: { id: 'w' } })),
    'LGA_COORDINATOR',
  );
  assert.equal(
    authoritativeRole(account('FARMER', { supplier: { id: 's' }, distributor: { id: 'd' } })),
    'SUPPLIER',
  );
  assert.equal(authoritativeRole(account('FARMER')), 'FARMER');
});

test('suspended, unapproved, and declined accounts cannot reach a dashboard status', () => {
  assert.equal(effectiveStatus(account('FARMER', { status: 'SUSPENDED' })), 'SUSPENDED');

  const approvedAgent = { ward: 'Ward 1', lgaJurisdiction: 'LGA', status: 'APPROVED' };
  assert.equal(effectiveStatus(account('WARD_AGENT', { wardAgent: approvedAgent })), 'ACTIVE');
  assert.equal(
    effectiveStatus(account('WARD_AGENT', { wardAgent: { ...approvedAgent, ward: null } })),
    'PENDING_APPROVAL',
  );

  assert.equal(effectiveStatus(account('SUPPLIER', { supplier: { status: 'PENDING' } })), 'PENDING_APPROVAL');
  assert.equal(effectiveStatus(account('DISTRIBUTOR', { distributor: { status: 'DECLINED' } })), 'PENDING_APPROVAL');
  assert.equal(effectiveStatus(account('FARMER', { farmer: { status: 'DECLINED' } })), 'PENDING_APPROVAL');
  assert.equal(effectiveStatus(account('FARMER', { farmer: { status: 'APPROVED' } })), 'ACTIVE');
});

// ── Role-specific onboarding ────────────────────────────────────────────────

const farmerRecord = {
  fullName: 'Amina Bello',
  gender: 'FEMALE',
  dateOfBirth: '1990-04-12',
  phoneNumber: '08031234567',
  state: 'Kano',
  lga: 'Nassarawa',
  ward: 'Ward 3',
  commodity: 'Rice',
  farmSize: '2.5',
  nin: '12345678901',
  vin: null,
};

test('farmer onboarding passes only with every mandatory field', () => {
  const complete = evaluateOnboarding(account('FARMER', { farmer: farmerRecord }));
  assert.equal(complete.complete, true);
  assert.equal(complete.required, false);
  assert.equal(complete.completion, 100);
  assert.deepEqual(complete.missing, []);

  const noPhoto = evaluateOnboarding(account('FARMER', { farmer: farmerRecord, avatarUrl: null }));
  assert.equal(noPhoto.required, true);
  assert.ok(noPhoto.missing.includes('Profile picture'));

  const noIdentity = evaluateOnboarding(
    account('FARMER', { farmer: { ...farmerRecord, nin: null, vin: null } }),
  );
  assert.ok(noIdentity.missing.includes('NIN or Voter ID (VIN)'));
});

test('ward agent onboarding requires VIN, jurisdiction, and assignment', () => {
  const agent = {
    fullName: 'John Okafor',
    phoneNumber: '08031234567',
    email: 'john@example.com',
    nin: '12345678901',
    vin: 'VIN123456789',
    appointmentSlipRef: 'APPT-001',
    state: 'Enugu',
    lgaJurisdiction: 'Nsukka',
    ward: 'Ward 2',
    recommendedBy: 'Coordinator A',
  };
  const complete = evaluateOnboarding(account('WARD_AGENT', { wardAgent: agent }));
  assert.equal(complete.complete, true);

  const missingVin = evaluateOnboarding(account('WARD_AGENT', { wardAgent: { ...agent, vin: null } }));
  assert.ok(missingVin.missing.includes('Voter ID (VIN)'));
});

test('supplier and distributor onboarding require their certificates', () => {
  const supplier = {
    repName: 'Grace Eze',
    phoneNumber: '08031234567',
    email: 'grace@example.com',
    nin: '12345678901',
    companyName: 'Green Inputs Ltd',
    rcNumber: 'RC-123456',
    regulatoryBody: 'NAFDAC',
    regulatoryBodyRegNumber: 'REG-99',
    taxNumber: 'TIN-77',
    inputAvailable: ['Fertilizer'],
    address: '12 Market Road',
    fissCertificateUrl: 'https://cdn.example.com/fiss.pdf',
  };
  const supplierComplete = evaluateOnboarding(account('SUPPLIER', { supplier }));
  assert.equal(supplierComplete.complete, true);

  const supplierMissing = evaluateOnboarding(
    account('SUPPLIER', { supplier: { ...supplier, fissCertificateUrl: null } }),
  );
  assert.ok(supplierMissing.missing.includes('FISS certificate'));

  const distributor = {
    name: 'Musa Ibrahim',
    phoneNumber: '08031234567',
    email: 'musa@example.com',
    companyName: 'North Hub Ltd',
    rcNumber: 'RC-654321',
    state: 'Kaduna',
    lgaCovered: 'Zaria',
    storeAddress: '3 Depot Road',
    naidaCertificateUrl: 'https://cdn.example.com/naida.pdf',
  };
  assert.equal(evaluateOnboarding(account('DISTRIBUTOR', { distributor })).complete, true);
  assert.ok(
    evaluateOnboarding(
      account('DISTRIBUTOR', { distributor: { ...distributor, naidaCertificateUrl: null } }),
    ).missing.includes('NAIDA certificate'),
  );
});

test('an account with no linked record can never be onboarding-complete', () => {
  const orphan = evaluateOnboarding(account('FARMER'));
  assert.equal(orphan.complete, false);
  assert.equal(orphan.required, true);
  assert.ok(orphan.missing.includes('Existing farmer registration'));
});

test('staff and super admin onboarding completes without a phone number', () => {
  const staff = {
    fullName: 'Aisha Mohammed',
    email: 'staff@nfsg.org.ng',
    username: 'NFSG-Staff-Kano',
  };
  const complete = evaluateOnboarding(
    account('STAFF', { phoneNumber: null, email: 'staff@nfsg.org.ng', adminUser: staff }),
  );
  assert.equal(complete.complete, true);
  assert.equal(complete.required, false);
  assert.deepEqual(complete.missing, []);

  const missingPhoto = evaluateOnboarding(
    account('SUPER_ADMIN', {
      phoneNumber: null,
      email: 'nfsgadmin@gmail.com',
      avatarUrl: null,
      adminUser: staff,
    }),
  );
  assert.equal(missingPhoto.complete, false);
  assert.deepEqual(missingPhoto.missing, ['Profile picture']);
});

test('MobileAuthGuard blocks incomplete onboarding on dashboard routes and permits onboarding routes', async () => {
  const incompleteAccount = account('FARMER', {
    farmer: { ...farmerRecord, nin: null, vin: null },
    avatarUrl: null,
  });
  const prisma = {
    mobileAccount: {
      findUnique: async () => incompleteAccount,
      update: async () => incompleteAccount,
    },
  };
  const tokens = {
    verify: () => ({ sub: 'acct_test' }),
  };

  const blockedReflector = new Reflector();
  blockedReflector.getAllAndOverride = () => undefined;
  const blockedGuard = new MobileAuthGuard(blockedReflector, tokens, prisma);
  const makeCtx = () => ({
    getHandler: () => () => {},
    getClass: () => class {},
    switchToHttp: () => ({
      getRequest: () => ({ headers: { authorization: 'Bearer valid-token' } }),
    }),
  });

  await assert.rejects(
    () => blockedGuard.canActivate(makeCtx()),
    (err) => {
      assert.ok(err instanceof ForbiddenException);
      const res = err.getResponse();
      assert.equal(res.code, 'ONBOARDING_INCOMPLETE');
      assert.ok(Array.isArray(res.missing) && res.missing.includes('Profile picture'));
      return true;
    },
  );

  const allowReflector = new Reflector();
  allowReflector.getAllAndOverride = (key) =>
    key === MOBILE_ALLOW_INCOMPLETE_ONBOARDING_KEY ? true : undefined;
  const allowGuard = new MobileAuthGuard(allowReflector, tokens, prisma);
  const ok = await allowGuard.canActivate(makeCtx());
  assert.equal(ok, true);
});
