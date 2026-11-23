import { Prisma, PrismaClient } from '@prisma/client';
import { AuthedMobileAccount } from '../common/mobile-auth.guard';
import { maskEmail } from '../common/phone.util';
import { evaluateOnboarding } from './onboarding';

export const FARMER_REQUIRED_FIELDS = [
  ['fullName', 'Full name'],
  ['gender', 'Gender'],
  ['dateOfBirth', 'Date of birth'],
  ['state', 'State'],
  ['lga', 'Local government'],
  ['ward', 'Ward'],
  ['commodity', 'Main crop / commodity'],
  ['farmSize', 'Farm size'],
] as const;

export type FarmerStage =
  | 'CLAIM_REQUIRED'
  | 'ASSISTANCE_REQUESTED'
  | 'REGISTRATION_REQUIRED'
  | 'REGISTRATION_INCOMPLETE'
  | 'IDENTITY_PENDING'
  | 'FARM_VERIFICATION_PENDING'
  | 'FULLY_VERIFIED';

export function buildAdminPermissions(role: string) {
  const isSuper = role === 'SUPER_ADMIN';
  return {
    viewDashboard: true,
    reviewFarms: true,
    reviewVisits: true,
    reviewRegistrations: true,
    manageAnnouncements: true,
    resolveClaims: true,
    manageUsers: isSuper,
    publishOpportunities: isSuper,
    publishMarketPrices: isSuper,
    editRegistrations: isSuper,
  };
}

/** Session payload shared by verify-otp and GET /mobile/me. Contains only the caller's own data. */
export async function buildSession(prisma: PrismaClient | Prisma.TransactionClient, account: AuthedMobileAccount) {
  const onboarding = evaluateOnboarding(account);
  const hasLinkedRecord =
    (account.role === 'FARMER' && !!account.farmer) ||
    (account.role === 'WARD_AGENT' && !!account.wardAgent) ||
    (account.role === 'LGA_COORDINATOR' && !!account.lgaCoordinator) ||
    (account.role === 'SUPPLIER' && !!account.supplier) ||
    (account.role === 'DISTRIBUTOR' && !!account.distributor) ||
    ((account.role === 'STAFF' || account.role === 'SUPER_ADMIN') && !!account.adminUser);

  const base = {
    account: {
      id: account.id,
      phoneNumber: account.phoneNumber,
      email: account.email,
      maskedEmail: maskEmail(account.email),
      role: account.role,
      status: account.status,
      avatarUrl: account.avatarUrl,
      onboardingCompletedAt: account.onboardingCompletedAt,
      onboardingRequired: onboarding.required,
      hasLinkedRecord,
      registrationRequired: !hasLinkedRecord && account.claimStatus === 'NONE',
      claimStatus: account.claimStatus,
      ninStatus: account.ninStatus,
      bvnStatus: account.bvnStatus,
      bvnLast4: account.bvnLast4,
      dashboardPrefs: (account.dashboardPrefs as Record<string, boolean | number>) ?? {},
      createdAt: account.createdAt,
    },
    onboarding,
  };

  if (account.role === 'STAFF' || account.role === 'SUPER_ADMIN') {
    const u = account.adminUser;
    return {
      ...base,
      admin: u && {
        id: u.id,
        fullName: u.fullName,
        username: u.username,
        email: u.email,
        role: u.role,
        permissions: buildAdminPermissions(u.role),
      },
    };
  }

  if (account.role === 'WARD_AGENT') {
    const a = account.wardAgent;
    return {
      ...base,
      wardAgent: a && {
        agentId: a.agentId,
        fullName: a.fullName,
        phoneNumber: a.phoneNumber,
        email: a.email,
        state: a.state,
        lga: a.lgaJurisdiction,
        ward: a.ward,
        appointmentSlipRef: a.appointmentSlipRef,
        recommendedBy: a.recommendedBy,
        hasNin: !!a.nin,
        hasVin: !!a.vin,
        registrationStatus: a.status,
        adminNote: a.status === 'DECLINED' ? a.adminNote : null,
      },
    };
  }

  if (account.role === 'LGA_COORDINATOR') {
    const c = account.lgaCoordinator;
    return {
      ...base,
      lgaCoordinator: c && {
        coordinatorId: c.coordinatorId,
        fullName: c.fullName,
        phoneNumber: c.phoneNumber,
        email: c.email,
        state: c.state,
        lga: c.lgaJurisdiction,
        appointmentSlipRef: c.appointmentSlipRef,
        recommendedBy: c.recommendedBy,
        hasNin: !!c.nin,
        hasVin: !!c.vin,
        registrationStatus: c.status,
        adminNote: c.status === 'DECLINED' ? c.adminNote : null,
      },
    };
  }

  if (account.role === 'SUPPLIER') {
    const s = account.supplier;
    return {
      ...base,
      supplier: s && {
        supplierId: s.supplierId,
        repName: s.repName,
        companyName: s.companyName,
        rcNumber: s.rcNumber,
        phoneNumber: s.phoneNumber,
        email: s.email,
        inputAvailable: s.inputAvailable,
        address: s.address,
        regulatoryBody: s.regulatoryBody,
        regulatoryBodyRegNumber: s.regulatoryBodyRegNumber,
        taxNumber: s.taxNumber,
        fissCertificateUrl: s.fissCertificateUrl,
        registrationStatus: s.status,
        adminNote: s.status === 'DECLINED' ? s.adminNote : null,
      },
    };
  }

  if (account.role === 'DISTRIBUTOR') {
    const d = account.distributor;
    return {
      ...base,
      distributor: d && {
        distributorId: d.distributorId,
        name: d.name,
        companyName: d.companyName,
        rcNumber: d.rcNumber,
        phoneNumber: d.phoneNumber,
        email: d.email,
        state: d.state,
        lgaCovered: d.lgaCovered,
        storeAddress: d.storeAddress,
        naidaCertificateUrl: d.naidaCertificateUrl,
        registrationStatus: d.status,
        adminNote: d.status === 'DECLINED' ? d.adminNote : null,
      },
    };
  }

  // Farmer
  const f = account.farmer;
  let stage: FarmerStage;
  let missing: string[] = [];
  let farmStats = { total: 0, verified: 0, pending: 0, verifiedAreaHa: 0, withLocation: 0 };
  let existingFarms: { id: string; name: string; commodity: string; status: string; measuredAreaHa: number | null; declaredAreaHa: number | null }[] = [];

  if (!f) {
    stage =
      account.claimStatus === 'PENDING_PROOF'
        ? 'CLAIM_REQUIRED'
        : account.claimStatus === 'PENDING_ADMIN'
          ? 'ASSISTANCE_REQUESTED'
          : 'REGISTRATION_REQUIRED';
  } else {
    const farms = await prisma.farm.findMany({
      where: { farmerId: f.id },
      select: { id: true, name: true, commodity: true, status: true, verifiedAreaHa: true, measuredAreaHa: true, declaredAreaHa: true, latitude: true },
      orderBy: [{ isPrimary: 'desc' }, { createdAt: 'asc' }],
    });
    existingFarms = farms.map((x) => ({
      id: x.id,
      name: x.name,
      commodity: x.commodity,
      status: x.status,
      measuredAreaHa: x.measuredAreaHa,
      declaredAreaHa: x.declaredAreaHa,
    }));
    farmStats = {
      total: farms.length,
      verified: farms.filter((x) => x.status === 'VERIFIED').length,
      pending: farms.filter((x) => x.status === 'SUBMITTED' || x.status === 'UNDER_REVIEW').length,
      verifiedAreaHa: +farms.reduce((s, x) => s + (x.status === 'VERIFIED' ? x.verifiedAreaHa ?? 0 : 0), 0).toFixed(3),
      withLocation: farms.filter((x) => x.latitude != null).length,
    };
    missing = FARMER_REQUIRED_FIELDS.filter(([k]) => !(f as any)[k]).map(([, label]) => label);
    if (!f.nin && !f.vin) missing.push('NIN');
    if (farms.length === 0) missing.push('Farm location');

    if (missing.length) stage = 'REGISTRATION_INCOMPLETE';
    else if (account.ninStatus !== 'VERIFIED') stage = 'IDENTITY_PENDING';
    else if (farmStats.verified === 0) stage = 'FARM_VERIFICATION_PENDING';
    else stage = 'FULLY_VERIFIED';
  }

  const totalChecks = FARMER_REQUIRED_FIELDS.length + 4;
  const done = f
    ? totalChecks -
      missing.length -
      (account.ninStatus === 'VERIFIED' ? 0 : 1) -
      (farmStats.verified > 0 ? 0 : 1)
    : 0;

  return {
    ...base,
    farmer: f && {
      memberId: f.memberId,
      fullName: f.fullName,
      gender: f.gender,
      dateOfBirth: f.dateOfBirth,
      phoneNumber: f.phoneNumber,
      email: f.email,
      state: f.state,
      lga: f.lga,
      ward: f.ward,
      commodity: f.commodity,
      farmSize: f.farmSize,
      hasNin: !!f.nin,
      ninLast4: f.nin ? f.nin.slice(-4) : null,
      hasVin: !!f.vin,
      farmersAssociation: f.farmersAssociation,
      groupLeaderName: f.groupLeaderName,
      leaderPhoneNumber: f.leaderPhoneNumber,
      registrationStatus: f.status,
      category: f.category,
      registeredAt: f.createdAt,
    },
    registration: {
      stage,
      missing,
      completion: f ? Math.max(0, Math.min(100, Math.round((done / totalChecks) * 100))) : 0,
      farmStats,
      existingFarms,
    },
  };
}
