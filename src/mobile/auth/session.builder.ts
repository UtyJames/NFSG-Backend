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
    (account.role === 'AGRO_DEALER' && !!account.agroDealer) ||
    (account.role === 'OFF_TAKER' && !!account.offTaker) ||
    (account.role === 'DISTRIBUTOR' && !!account.distributor) ||
    ((account.role === 'STAFF' || account.role === 'SUPER_ADMIN') && !!account.adminUser);

  const base = {
    account: {
      id: account.id,
      phoneNumber: account.phoneNumber,
      email: account.email,
      maskedEmail: maskEmail(account.email),
      fullName: account.fullName,
      state: account.state,
      lga: account.lga,
      intendedRole: account.intendedRole,
      role: account.role,
      status: account.status,
      avatarUrl:
        account.avatarUrl ||
        account.supplier?.logoUrl ||
        account.agroDealer?.logoUrl ||
        account.offTaker?.logoUrl ||
        null,
      hasPin: !!account.pinHash,
      pinUpdatedAt: account.pinUpdatedAt,
      biometricEnabled: account.biometricEnabled,
      onboardingCompletedAt: account.onboardingCompletedAt,
      onboardingRequired: onboarding.required,
      hasLinkedRecord,
      registrationRequired: !hasLinkedRecord && account.claimStatus === 'NONE',
      claimStatus: account.claimStatus,
      ninStatus: account.ninStatus,
      bvnStatus: account.bvnStatus,
      bvnLast4: account.bvnLast4,
      bvnMasked: account.bvnLast4 ? `*******${account.bvnLast4}` : null,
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
        ninLast4: a.nin ? a.nin.slice(-4) : null,
        hasVin: !!a.vin,
        vinLast4: a.vin ? a.vin.slice(-4) : null,
        registrationStatus: a.status,
        adminNote: a.status === 'DECLINED' || a.status === 'INFO_REQUESTED' ? a.adminNote : null,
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
        ninLast4: c.nin ? c.nin.slice(-4) : null,
        hasVin: !!c.vin,
        vinLast4: c.vin ? c.vin.slice(-4) : null,
        registrationStatus: c.status,
        adminNote: c.status === 'DECLINED' || c.status === 'INFO_REQUESTED' ? c.adminNote : null,
      },
    };
  }

  if (account.role === 'SUPPLIER') {
    const s = account.supplier;
    const productCount = s ? await prisma.supplierProduct.count({ where: { supplierId: s.id } }) : 0;
    return {
      ...base,
      supplier: s && {
        id: s.id,
        supplierId: s.supplierId,
        supplierType: s.supplierType,
        repName: s.repName,
        companyName: s.companyName,
        rcNumber: s.rcNumber,
        phoneNumber: s.phoneNumber,
        email: s.email,
        state: s.state,
        lga: s.lga,
        description: s.description,
        logoUrl: s.logoUrl,
        inputAvailable: s.inputAvailable,
        address: s.address,
        regulatoryBody: s.regulatoryBody,
        regulatoryBodyRegNumber: s.regulatoryBodyRegNumber,
        taxNumber: s.taxNumber,
        fissCertificateUrl: s.fissCertificateUrl,
        isDraft: s.isDraft,
        submittedAt: s.submittedAt,
        productCount,
        registrationStatus: s.status,
        adminNote: s.status === 'DECLINED' || s.status === 'INFO_REQUESTED' ? s.adminNote : null,
      },
    };
  }

  if (account.role === 'AGRO_DEALER') {
    const a = account.agroDealer;
    return {
      ...base,
      agroDealer: a && {
        id: a.id,
        agroDealerId: a.agroDealerId,
        businessName: a.businessName,
        businessType: a.businessType,
        ownerName: a.ownerName,
        phoneNumber: a.phoneNumber,
        email: a.email,
        businessAddress: a.businessAddress,
        state: a.state,
        lga: a.lga,
        hasNin: !!a.nin,
        cacNumber: a.cacNumber,
        description: a.description,
        logoUrl: a.logoUrl,
        productCategories: a.productCategories,
        supportingDocs: a.supportingDocs,
        isDraft: a.isDraft,
        submittedAt: a.submittedAt,
        registrationStatus: a.status,
        adminNote: a.status === 'DECLINED' || a.status === 'INFO_REQUESTED' ? a.adminNote : null,
      },
    };
  }

  if (account.role === 'OFF_TAKER') {
    const o = account.offTaker;
    const [warehouseCount, requirementCount, requestCount] = o
      ? await Promise.all([
          prisma.offTakerWarehouse.count({ where: { offTakerId: o.id } }),
          prisma.offTakerCommodityRequirement.count({ where: { offTakerId: o.id } }),
          prisma.procurementRequest.count({ where: { offTakerId: o.id } }),
        ])
      : [0, 0, 0];
    return {
      ...base,
      offTaker: o && {
        id: o.id,
        offTakerId: o.offTakerId,
        companyName: o.companyName,
        companyType: o.companyType,
        cacNumber: o.cacNumber,
        contactName: o.contactName,
        contactRole: o.contactRole,
        officialEmail: o.officialEmail,
        phoneNumber: o.phoneNumber,
        companyAddress: o.companyAddress,
        state: o.state,
        lga: o.lga,
        description: o.description,
        logoUrl: o.logoUrl,
        supportingDocs: o.supportingDocs,
        isDraft: o.isDraft,
        submittedAt: o.submittedAt,
        warehouseCount,
        requirementCount,
        requestCount,
        registrationStatus: o.status,
        adminNote: o.status === 'DECLINED' || o.status === 'INFO_REQUESTED' ? o.adminNote : null,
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
        adminNote: d.status === 'DECLINED' || d.status === 'INFO_REQUESTED' ? d.adminNote : null,
      },
    };
  }

  // Farmer
  const f = account.farmer;
  let stage: FarmerStage;
  let missing: string[] = [];
  let farmStats = { total: 0, verified: 0, pending: 0, verifiedAreaHa: 0, withLocation: 0 };
  let existingFarms: { id: string; name: string; commodity: string; status: string; measuredAreaHa: number | null; declaredAreaHa: number | null }[] = [];
  let assignedWardAgent: {
    id: string;
    agentId: string;
    fullName: string;
    ward: string | null;
    lga: string;
    state: string;
    avatarUrl: string | null;
    assignedAt?: string;
    note?: string | null;
  } | null = null;

  if (!f) {
    stage =
      account.claimStatus === 'PENDING_PROOF'
        ? 'CLAIM_REQUIRED'
        : account.claimStatus === 'PENDING_ADMIN'
          ? 'ASSISTANCE_REQUESTED'
          : 'REGISTRATION_REQUIRED';
  } else {
    const [farms, explicitAssignment] = await Promise.all([
      prisma.farm.findMany({
        where: { farmerId: f.id },
        select: { id: true, name: true, commodity: true, status: true, verifiedAreaHa: true, measuredAreaHa: true, declaredAreaHa: true, latitude: true },
        orderBy: [{ isPrimary: 'desc' }, { createdAt: 'asc' }],
      }),
      prisma.farmerAgentAssignment.findUnique({
        where: { farmerId: f.id },
        include: {
          wardAgent: {
            include: { mobileAccount: { select: { avatarUrl: true } } },
          },
        },
      }),
    ]);

    if (explicitAssignment?.wardAgent) {
      const a = explicitAssignment.wardAgent;
      assignedWardAgent = {
        id: a.id,
        agentId: a.agentId,
        fullName: a.fullName,
        ward: a.ward,
        lga: a.lgaJurisdiction,
        state: a.state,
        avatarUrl: a.mobileAccount?.avatarUrl ?? null,
        assignedAt: explicitAssignment.assignedAt.toISOString(),
        note: explicitAssignment.note ?? null,
      };
    } else if (f.state && f.lga && f.ward) {
      const wardAgent = await prisma.wardAgent.findFirst({
        where: {
          state: { equals: f.state.trim(), mode: 'insensitive' },
          lgaJurisdiction: { equals: f.lga.trim(), mode: 'insensitive' },
          ward: { equals: f.ward.trim(), mode: 'insensitive' },
          status: 'APPROVED',
        },
        include: { mobileAccount: { select: { avatarUrl: true } } },
        orderBy: { createdAt: 'asc' },
      });
      if (wardAgent) {
        assignedWardAgent = {
          id: wardAgent.id,
          agentId: wardAgent.agentId,
          fullName: wardAgent.fullName,
          ward: wardAgent.ward,
          lga: wardAgent.lgaJurisdiction,
          state: wardAgent.state,
          avatarUrl: wardAgent.mobileAccount?.avatarUrl ?? null,
        };
      }
    }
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
    const hasNinUploaded = !!(f.nin || f.vin);
    const hasBvnUploaded = !!(account.bvnHash || account.bvnLast4);
    const hasPhotoUploaded = !!account.avatarUrl;
    if (!hasNinUploaded) missing.push('NIN');
    if (!hasBvnUploaded) missing.push('BVN');
    if (!hasPhotoUploaded) missing.push('Profile photo');

    if (missing.length) stage = 'REGISTRATION_INCOMPLETE';
    else if (account.ninStatus !== 'VERIFIED' && account.bvnStatus !== 'VERIFIED') stage = 'IDENTITY_PENDING';
    else if (farmStats.verified === 0) stage = 'FARM_VERIFICATION_PENDING';
    else stage = 'FULLY_VERIFIED';
  }

  // 100% completion when all 8 required details + NIN + BVN + profile image are uploaded
  const totalChecks = FARMER_REQUIRED_FIELDS.length + 3;
  const done = f ? totalChecks - missing.length : 0;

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
      ninMasked: f.nin ? `${'*'.repeat(Math.max(4, f.nin.length - 4))}${f.nin.slice(-4)}` : null,
      hasVin: !!f.vin,
      farmersAssociation: f.farmersAssociation,
      groupLeaderName: f.groupLeaderName,
      leaderPhoneNumber: f.leaderPhoneNumber,
      registrationStatus: f.status,
      category: f.category,
      registeredAt: f.createdAt,
      assignedWardAgent,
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
