/**
 * Local-development ONLY seed script for the NFSG mobile app.
 * Refuses to run against any non-localhost database URL.
 */
import { AdminRole, PrismaClient, RegistrationStatus } from '@prisma/client';
import * as bcrypt from 'bcryptjs';

const dbUrl = process.env.DATABASE_URL || '';
if (!dbUrl.includes('localhost') && !dbUrl.includes('127.0.0.1')) {
  throw new Error('Refusing to seed: DATABASE_URL must point to localhost / 127.0.0.1');
}

const prisma = new PrismaClient();

async function main() {
  console.log('Seeding local NFSG mobile dev database...');

  // 1. Admin Users
  const superPass = await bcrypt.hash('admin2325', 12);
  await prisma.adminUser.upsert({
    where: { email: 'nfsgadmin@gmail.com' },
    update: {},
    create: {
      fullName: 'Miracle Igbinoghene',
      username: 'NFSG-ICT Admin',
      email: 'nfsgadmin@gmail.com',
      passwordHash: superPass,
      role: AdminRole.SUPER_ADMIN,
    },
  });

  const staffPass = await bcrypt.hash('staff2325', 12);
  await prisma.adminUser.upsert({
    where: { email: 'staff@nfsg.org.ng' },
    update: {},
    create: {
      fullName: 'Aisha Mohammed',
      username: 'NFSG-Staff-Kano',
      email: 'staff@nfsg.org.ng',
      passwordHash: staffPass,
      role: AdminRole.STAFF,
    },
  });

  // 2. Farmers in Kano / Tarauni
  const amina = await prisma.farmer.upsert({
    where: { memberId: 'NFSG/2026/DEMOAMINA01' },
    update: {},
    create: {
      memberId: 'NFSG/2026/DEMOAMINA01',
      verificationCode: 'DEMOAMN1',
      fullName: 'Amina Abdullahi',
      gender: 'FEMALE',
      dateOfBirth: '1988-05-14',
      phoneNumber: '08031112233',
      email: 'amina.farmer@example.com',
      nin: '12345678901',
      state: 'Kano',
      lga: 'Tarauni',
      ward: 'Unguwa Uku',
      commodity: 'Rice',
      farmSize: '3.5',
      farmersAssociation: 'Tarauni Women Rice Growers',
      status: RegistrationStatus.APPROVED,
      category: 'AWAITING_DISTRIBUTION',
    },
  });

  // 2 farms for Amina (1 VERIFIED with Farmer polygon, 1 DRAFT)
  const existingFarms = await prisma.farm.count({ where: { farmerId: amina.id } });
  if (existingFarms === 0) {
    const verifiedFarm = await prisma.farm.create({
      data: {
        farmerId: amina.id,
        name: 'Unguwa Uku Fadama Plot',
        commodity: 'Rice',
        state: 'Kano',
        lga: 'Tarauni',
        ward: 'Unguwa Uku',
        address: 'Off Zaria Road Irrigation Strip, Unguwa Uku',
        latitude: 11.9815,
        longitude: 8.5562,
        declaredAreaHa: 3.5,
        measuredAreaHa: 3.42,
        verifiedAreaHa: 3.42,
        isPrimary: true,
        status: 'VERIFIED',
        verifiedAt: new Date(Date.now() - 10 * 86400_000),
      },
    });
    await prisma.farmMeasurement.create({
      data: {
        farmId: verifiedFarm.id,
        source: 'FARMER',
        method: 'GPS_WALK',
        areaSqm: 34200,
        perimeterM: 748,
        avgAccuracyM: 4.8,
        pointCount: 4,
        polygon: [
          [8.5554, 11.9822],
          [8.5571, 11.9822],
          [8.5571, 11.9806],
          [8.5554, 11.9806],
        ],
      },
    });

    await prisma.farm.create({
      data: {
        farmerId: amina.id,
        name: 'South Maize Ridge',
        commodity: 'Maize',
        state: 'Kano',
        lga: 'Tarauni',
        ward: 'Unguwa Uku',
        latitude: 11.9792,
        longitude: 8.5538,
        declaredAreaHa: 1.2,
        isPrimary: false,
        status: 'DRAFT',
      },
    });
  }

  // Musa (no email on record -> exercises NIN claim flow)
  await prisma.farmer.upsert({
    where: { memberId: 'NFSG/2026/DEMOMUSA002' },
    update: {},
    create: {
      memberId: 'NFSG/2026/DEMOMUSA002',
      verificationCode: 'DEMOMUS2',
      fullName: 'Musa Danjuma',
      gender: 'MALE',
      phoneNumber: '08052223344',
      email: null,
      nin: '23456789012',
      state: 'Kano',
      lga: 'Tarauni',
      ward: 'Unguwa Uku',
      commodity: 'Maize',
      farmSize: '2',
      status: RegistrationStatus.APPROVED,
    },
  });

  // Chinedu (SUBMITTED farm awaiting Ward Agent verification)
  const chinedu = await prisma.farmer.upsert({
    where: { memberId: 'NFSG/2026/DEMOCHIN003' },
    update: {},
    create: {
      memberId: 'NFSG/2026/DEMOCHIN003',
      verificationCode: 'DEMOCH3',
      fullName: 'Chinedu Okafor',
      gender: 'MALE',
      dateOfBirth: '1984-09-21',
      phoneNumber: '08063334455',
      email: 'chinedu.okafor@example.com',
      nin: '34567890123',
      state: 'Kano',
      lga: 'Tarauni',
      ward: 'Unguwa Uku',
      commodity: 'Soybean',
      farmSize: '4',
      status: RegistrationStatus.APPROVED,
    },
  });
  const chineduFarms = await prisma.farm.count({ where: { farmerId: chinedu.id } });
  if (chineduFarms === 0) {
    const submittedFarm = await prisma.farm.create({
      data: {
        farmerId: chinedu.id,
        name: 'Tarauni Soybean Field',
        commodity: 'Soybean',
        state: 'Kano',
        lga: 'Tarauni',
        ward: 'Unguwa Uku',
        latitude: 11.976,
        longitude: 8.561,
        declaredAreaHa: 4.0,
        measuredAreaHa: 3.88,
        isPrimary: true,
        status: 'SUBMITTED',
        submittedAt: new Date(Date.now() - 2 * 86400_000),
      },
    });
    await prisma.farmMeasurement.create({
      data: {
        farmId: submittedFarm.id,
        source: 'FARMER',
        method: 'GPS_WALK',
        areaSqm: 38800,
        perimeterM: 792,
        avgAccuracyM: 5.5,
        pointCount: 4,
        polygon: [
          [8.5601, 11.9769],
          [8.5619, 11.9769],
          [8.5619, 11.9751],
          [8.5601, 11.9751],
        ],
      },
    });
  }

  // Additional Tarauni farmers across Hotoro & Gyadi-Gyadi wards
  await prisma.farmer.upsert({
    where: { memberId: 'NFSG/2026/DEMOHAL004' },
    update: {},
    create: {
      memberId: 'NFSG/2026/DEMOHAL004',
      verificationCode: 'DEMOHAL4',
      fullName: 'Halima Bello',
      gender: 'FEMALE',
      phoneNumber: '08023334466',
      email: 'halima.bello@example.com',
      state: 'Kano',
      lga: 'Tarauni',
      ward: 'Hotoro',
      commodity: 'Groundnut',
      farmSize: '2.5',
      status: RegistrationStatus.APPROVED,
    },
  });

  await prisma.farmer.upsert({
    where: { memberId: 'NFSG/2026/DEMOYAK005' },
    update: {},
    create: {
      memberId: 'NFSG/2026/DEMOYAK005',
      verificationCode: 'DEMOYAK5',
      fullName: 'Yakubu Suleiman',
      gender: 'MALE',
      phoneNumber: '08094445577',
      state: 'Kano',
      lga: 'Tarauni',
      ward: 'Gyadi-Gyadi',
      commodity: 'Sorghum',
      farmSize: '5',
      status: RegistrationStatus.APPROVED,
    },
  });

  // 3. Ward Agents & LGA Coordinator
  await prisma.wardAgent.upsert({
    where: { agentId: 'NFSG-WARD/2026/DEMO01' },
    update: {},
    create: {
      agentId: 'NFSG-WARD/2026/DEMO01',
      verificationCode: 'WDEMO001',
      fullName: 'Ibrahim Sani',
      phoneNumber: '08074445566',
      email: 'agent.tarauni@nfsg.org.ng',
      nin: '45678901234',
      vin: 'VIN-KN-90123',
      appointmentSlipRef: 'NFSG-APP-2026-101',
      recommendedBy: 'Tarauni Farmers Cooperative',
      state: 'Kano',
      lgaJurisdiction: 'Tarauni',
      ward: 'Unguwa Uku',
      status: RegistrationStatus.APPROVED,
    },
  });

  await prisma.wardAgent.upsert({
    where: { agentId: 'NFSG-WARD/2026/DEMO02' },
    update: {},
    create: {
      agentId: 'NFSG-WARD/2026/DEMO02',
      verificationCode: 'WDEMO002',
      fullName: 'Fatima Bello',
      phoneNumber: '08074445599',
      email: 'pending.agent@nfsg.org.ng',
      nin: '56789012345',
      vin: 'VIN-KN-90124',
      appointmentSlipRef: 'NFSG-APP-2026-102',
      recommendedBy: 'Kano State Chapter',
      state: 'Kano',
      lgaJurisdiction: 'Tarauni',
      ward: 'Hotoro',
      status: RegistrationStatus.PENDING,
    },
  });

  await prisma.lgaCoordinator.upsert({
    where: { coordinatorId: 'NFSG-LGA/2026/DEMO01' },
    update: {},
    create: {
      coordinatorId: 'NFSG-LGA/2026/DEMO01',
      verificationCode: 'LDEMO001',
      fullName: 'Dr. Garba Yusuf',
      phoneNumber: '08085556677',
      email: 'lga.tarauni@nfsg.org.ng',
      nin: '67890123456',
      vin: 'VIN-KN-90125',
      appointmentSlipRef: 'NFSG-LGA-2026-011',
      recommendedBy: 'National Secretariat',
      state: 'Kano',
      lgaJurisdiction: 'Tarauni',
      status: RegistrationStatus.APPROVED,
    },
  });

  // 3b. Approved Supplier & Distributor partners
  await prisma.supplier.upsert({
    where: { supplierId: 'NFSG-SUP/2026/DEMO01' },
    update: {},
    create: {
      supplierId: 'NFSG-SUP/2026/DEMO01',
      verificationCode: 'SDEMO001',
      repName: 'Bala Abdulkadir',
      phoneNumber: '08091110001',
      email: 'supplier@greenharvest.ng',
      nin: '78901234567',
      companyName: 'GreenHarvest Agro Inputs Ltd',
      rcNumber: 'RC-991001',
      regulatoryBody: 'NAFDAC / FISS',
      regulatoryBodyRegNumber: 'FISS-KN-4410',
      inputAvailable: ['NPK 15-15-15 Fertilizer', 'Improved Rice Seed (FARO 44)'],
      taxNumber: 'TIN-10029384-0001',
      address: 'Plot 14 Sharada Industrial Estate, Kano',
      status: RegistrationStatus.APPROVED,
    },
  });

  await prisma.distributor.upsert({
    where: { distributorId: 'NFSG-DIST/2026/DEMO01' },
    update: {},
    create: {
      distributorId: 'NFSG-DIST/2026/DEMO01',
      verificationCode: 'DDEMO001',
      name: 'Zainab Usman',
      phoneNumber: '08091110002',
      email: 'hub@kanodist.ng',
      storeAddress: 'Warehouse 8, Dawanau Agro Logistics Hub, Kano',
      state: 'Kano',
      lgaCovered: 'Tarauni, Kumbotso, Ungogo',
      companyName: 'Kano Central Agro Hub Ltd',
      rcNumber: 'RC-882002',
      status: RegistrationStatus.APPROVED,
    },
  });

  // 4. Published Announcements (idempotent via count check)
  if ((await prisma.announcement.count()) === 0) {
    await prisma.announcement.createMany({
      data: [
        {
          title: '2026 Wet Season Input Disbursement Schedule Announced',
          summary: 'Verified farmers across Kano, Kaduna, Niger, and Oyo states can now verify farm boundaries ahead of fertilizer and improved seed allocation.',
          body: 'The Nigerian Farmers Support Group (NFSG) has opened the 2026 Wet Season boundary verification window.\n\nAll registered farmers are encouraged to log into the NFSG Mobile App, complete any missing NIN details, and walk the perimeter of their active farm plots using GPS Farm Measurement.\n\nWard Agents will conduct physical field verification visits over the coming weeks before input vouchers are released at approved distribution hubs.',
          category: 'DISBURSEMENT',
          isPublished: true,
          publishedAt: new Date(Date.now() - 86400_000),
        },
        {
          title: 'GPS Farm Mapping Now Required for Credit & Insurance Matching',
          summary: 'Accurate polygon measurements protect farmers from boundary disputes and unlock partner credit facilities.',
          body: 'Partner microfinance banks and agricultural insurers require verified farm boundary polygons rather than rough hectare estimates.\n\nOpen My Farms -> Measure Farmland in the app and walk slowly along your farm perimeter with clear sky visibility. Both your original walk and the Ward Agent field check are preserved separately.',
          category: 'GUIDANCE',
          isPublished: true,
          publishedAt: new Date(Date.now() - 3 * 86400_000),
        },
        {
          title: 'Early Blight & Fall Armyworm Advisory for Maize and Rice Growers',
          summary: 'Monitor leaf undersides weekly following early rainfall and contact your Ward Agent for extension advisories.',
          body: 'With humidity rising across the savanna and middle belt zones, NFSG extension officers advise inspecting young maize whorls and rice nurseries twice weekly.\n\nEarly scouting reduces crop loss and qualifies affected plots for rapid agronomic support through your local Ward Agent.',
          category: 'AGRONOMY',
          isPublished: true,
          publishedAt: new Date(Date.now() - 6 * 86400_000),
        },
      ],
    });
  }

  // 5. Active Opportunities (no fabricated commodity prices!)
  if ((await prisma.opportunity.count()) === 0) {
    await prisma.opportunity.createMany({
      data: [
        {
          title: 'BOA Smallholder Rice & Maize Working Capital Loan',
          provider: 'Bank of Agriculture / Partner MFIs',
          type: 'LOAN',
          summary: 'Single-digit seasonal financing for verified smallholder rice and maize growers cultivating 1 to 10 hectares.',
          description: 'Designed to cover certified seeds, basal fertilizer, and land preparation costs with repayment structured post-harvest.\n\nApplicants must have a verified NFSG registration and at least one GPS-measured farm plot.',
          eligibility: { commodities: ['Rice', 'Maize'], states: ['Kano', 'Kaduna', 'Niger', 'Kebbi', 'Benue'], minFarmSizeHa: 1, maxFarmSizeHa: 10 },
          deadline: new Date(Date.now() + 60 * 86400_000),
          isActive: true,
        },
        {
          title: 'Women in Agribusiness Solar Irrigation Grant',
          provider: 'Federal Ministry of Agriculture & Food Security Partner Fund',
          type: 'GRANT',
          summary: 'Matching equipment grant providing portable solar water pumps for dry-season vegetable and rice clusters.',
          description: 'Targets cooperative members cultivating irrigated plots between 0.5 and 5 hectares. Equipment is deployed directly through approved state hubs.',
          eligibility: { commodities: ['Rice', 'Tomatoes', 'Maize'], minFarmSizeHa: 0.5, maxFarmSizeHa: 5 },
          deadline: new Date(Date.now() + 45 * 86400_000),
          isActive: true,
        },
        {
          title: 'NFSG Certified Seed & NPK Fertilizer Input Voucher',
          provider: 'NFSG National Input Support',
          type: 'INPUT_SUPPORT',
          summary: 'Subsidized input bundle allocated by verified farm area across all 36 states and FCT.',
          description: 'Farmers with completed identity records and Ward Agent verified farms receive priority voucher codes redeemable at state distribution centers.',
          eligibility: { minFarmSizeHa: 0.5 },
          deadline: new Date(Date.now() + 90 * 86400_000),
          isActive: true,
        },
        {
          title: 'Climate-Smart Soybean & Groundnut Agronomy Training',
          provider: 'IITA & NFSG Extension Network',
          type: 'TRAINING',
          summary: 'Two-day ward-level practical workshop on inoculant application, spacing, and post-harvest aflatoxin control.',
          description: 'Open to registered legume farmers in northern agricultural corridors. Attendance certificates support partner off-taker onboarding.',
          eligibility: { commodities: ['Soybean', 'Groundnut', 'Cowpea (Beans)'], states: ['Kano', 'Kaduna', 'Katsina', 'Benue', 'Nasarawa'] },
          deadline: new Date(Date.now() + 30 * 86400_000),
          isActive: true,
        },
      ],
    });
  }

  console.log('Seed completed cleanly.');
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
