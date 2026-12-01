import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { AuthedMobileAccount, ieq } from '../common/mobile-auth.guard';
import { sqmToHa } from '../common/geo.util';
import { saveMeasurement } from '../farmer/mobile-farmer.service';
import { AssignWardAgentDto, FieldVisitDto, PageQueryDto } from '../dto/mobile.dto';
import { MessagingPermissionService } from '../messaging/messaging-permission.service';
import { MessagingService } from '../messaging/messaging.service';
import { PushNotificationService } from '../messaging/push-notification.service';

const farmerListSelect = {
  id: true,
  memberId: true,
  fullName: true,
  gender: true,
  state: true,
  lga: true,
  ward: true,
  commodity: true,
  farmSize: true,
  status: true,
  createdAt: true,
  mobileAccount: { select: { avatarUrl: true } },
  agentAssignment: {
    select: {
      assignedAt: true,
      wardAgent: { select: { id: true, agentId: true, fullName: true, ward: true } },
    },
  },
  _count: { select: { farms: true } },
} satisfies Prisma.FarmerSelect;

function formatDirectoryFarmer(row: Prisma.FarmerGetPayload<{ select: typeof farmerListSelect }>) {
  const { mobileAccount, agentAssignment, ...rest } = row;
  return {
    ...rest,
    avatarUrl: mobileAccount?.avatarUrl ?? null,
    assignedAgent: agentAssignment?.wardAgent
      ? { ...agentAssignment.wardAgent, assignedAt: agentAssignment.assignedAt }
      : null,
  };
}

function searchFilter(search?: string): Prisma.FarmerWhereInput {
  const s = search?.trim();
  if (!s) return {};
  return {
    OR: [
      { fullName: { contains: s, mode: 'insensitive' } },
      { memberId: { contains: s, mode: 'insensitive' } },
      { ward: { contains: s, mode: 'insensitive' } },
      { commodity: { contains: s, mode: 'insensitive' } },
    ],
  };
}

// ════════════════════════════════════════════════════════════════════════════
//  WARD AGENT — ward verification + LGA-wide farmer search (enforced here)
// ════════════════════════════════════════════════════════════════════════════

@Injectable()
export class WardAgentService {
  constructor(
    private prisma: PrismaService,
    private messaging: MessagingService,
    private push: PushNotificationService,
  ) {}

  private scope(account: AuthedMobileAccount): Prisma.FarmerWhereInput {
    const a = account.wardAgent;
    if (!a || !a.lgaJurisdiction) {
      throw new ForbiddenException('No approved LGA/ward assignment');
    }
    return a.ward
      ? { state: ieq(a.state), lga: ieq(a.lgaJurisdiction), ward: ieq(a.ward) }
      : { state: ieq(a.state), lga: ieq(a.lgaJurisdiction) };
  }

  private lgaScope(account: AuthedMobileAccount): Prisma.FarmerWhereInput {
    const a = account.wardAgent;
    if (!a || !a.lgaJurisdiction) {
      throw new ForbiddenException('No approved LGA assignment');
    }
    return { state: ieq(a.state), lga: ieq(a.lgaJurisdiction) };
  }

  async dashboard(account: AuthedMobileAccount) {
    const a = account.wardAgent;
    if (!a || !a.lgaJurisdiction) {
      return {
        assignment: {
          agentId: a?.agentId ?? '',
          fullName: a?.fullName ?? 'Ward Agent',
          state: a?.state ?? '',
          lga: a?.lgaJurisdiction ?? '',
          ward: a?.ward ?? null,
        },
        stats: { totalFarmers: 0, pendingVerifications: 0, completedVisits: 0, visitsThisWeek: 0 },
        attention: { overdueVerifications: 0, farmersMissingId: 0 },
        verificationQueue: [],
        recentVisits: [],
      };
    }
    const scope = this.scope(account);
    const weekAgo = new Date(Date.now() - 7 * 86400_000);
    const [totalFarmers, pendingFarms, completedVisits, visitsThisWeek, staleFarms, missingId, recentVisits, queue] =
      await Promise.all([
        this.prisma.farmer.count({ where: scope }),
        this.prisma.farm.count({ where: { farmer: scope, status: { in: ['SUBMITTED', 'UNDER_REVIEW'] } } }),
        this.prisma.fieldVisit.count({ where: { wardAgentId: account.wardAgentId! } }),
        this.prisma.fieldVisit.count({ where: { wardAgentId: account.wardAgentId!, visitedAt: { gte: weekAgo } } }),
        this.prisma.farm.count({ where: { farmer: scope, status: 'SUBMITTED', submittedAt: { lt: weekAgo } } }),
        this.prisma.farmer.count({ where: { ...scope, nin: null, vin: null } }),
        this.prisma.fieldVisit.findMany({
          where: { wardAgentId: account.wardAgentId! },
          orderBy: { visitedAt: 'desc' },
          take: 5,
          include: { farm: { select: { name: true, farmer: { select: { fullName: true, memberId: true } } } } },
        }),
        this.prisma.farm.findMany({
          where: { farmer: scope, status: 'SUBMITTED' },
          orderBy: { submittedAt: 'asc' },
          take: 5,
          include: { farmer: { select: { id: true, fullName: true, memberId: true, phoneNumber: true } } },
        }),
      ]);
    const agent = account.wardAgent!;
    return {
      assignment: {
        agentId: agent.agentId,
        fullName: agent.fullName,
        state: agent.state,
        lga: agent.lgaJurisdiction,
        ward: agent.ward,
      },
      stats: { totalFarmers, pendingVerifications: pendingFarms, completedVisits, visitsThisWeek },
      attention: { overdueVerifications: staleFarms, farmersMissingId: missingId },
      verificationQueue: queue,
      recentVisits,
    };
  }

  async farmers(account: AuthedMobileAccount, q: PageQueryDto) {
    const baseScope = q.scope === 'ward' ? this.scope(account) : this.lgaScope(account);
    const filters: Prisma.FarmerWhereInput[] = [baseScope, searchFilter(q.search)];
    if (q.ward?.trim()) filters.push({ ward: ieq(q.ward) });
    const where: Prisma.FarmerWhereInput = { AND: filters };
    const page = q.page ?? 1;
    const limit = q.limit ?? 20;
    const [total, items] = await Promise.all([
      this.prisma.farmer.count({ where }),
      this.prisma.farmer.findMany({
        where,
        select: farmerListSelect,
        orderBy: { fullName: 'asc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
    ]);
    return { items: items.map(formatDirectoryFarmer), total, page, limit, hasMore: page * limit < total };
  }

  async farmer(account: AuthedMobileAccount, id: string) {
    const farmer = await this.prisma.farmer.findFirst({
      where: { AND: [{ id }, this.lgaScope(account)] },
      select: {
        ...farmerListSelect,
        farmersAssociation: true,
        nin: true,
        farms: {
          include: {
            measurements: { orderBy: { createdAt: 'desc' }, take: 5 },
            visits: { orderBy: { visitedAt: 'desc' }, take: 5 },
            mappedByAgent: {
              select: {
                id: true,
                agentId: true,
                fullName: true,
                phoneNumber: true,
                email: true,
                ward: true,
                lgaJurisdiction: true,
                state: true,
                mobileAccount: { select: { id: true, avatarUrl: true } },
              },
            },
          },
        },
      },
    });
    if (!farmer) throw new NotFoundException('Farmer not found in your LGA jurisdiction');
    const { nin, mobileAccount, agentAssignment, ...rest } = farmer;
    return {
      ...rest,
      avatarUrl: mobileAccount?.avatarUrl ?? null,
      assignedAgent: agentAssignment?.wardAgent
        ? { ...agentAssignment.wardAgent, assignedAt: agentAssignment.assignedAt }
        : null,
      hasNin: !!nin,
    };
  }

  async queue(account: AuthedMobileAccount, q: PageQueryDto) {
    const statuses = q.status ? [q.status as any] : ['SUBMITTED', 'UNDER_REVIEW'];
    return this.prisma.farm.findMany({
      where: { farmer: this.scope(account), status: { in: statuses } },
      orderBy: { submittedAt: 'asc' },
      take: 100,
      include: {
        farmer: { select: { id: true, fullName: true, memberId: true, phoneNumber: true } },
        measurements: { orderBy: { createdAt: 'desc' }, take: 1 },
      },
    });
  }

  async mapPoints(account: AuthedMobileAccount) {
    return this.prisma.farm.findMany({
      where: { farmer: this.scope(account), latitude: { not: null }, longitude: { not: null } },
      select: {
        id: true,
        name: true,
        status: true,
        latitude: true,
        longitude: true,
        commodity: true,
        measuredAreaHa: true,
        farmer: { select: { id: true, fullName: true } },
        measurements: {
          orderBy: { createdAt: 'desc' },
          take: 1,
          select: { polygon: true, areaSqm: true },
        },
      },
      take: 1000,
    });
  }

  async visits(account: AuthedMobileAccount, q: PageQueryDto) {
    const page = q.page ?? 1;
    const limit = q.limit ?? 20;
    const where = { wardAgentId: account.wardAgentId! };
    const [total, items] = await Promise.all([
      this.prisma.fieldVisit.count({ where }),
      this.prisma.fieldVisit.findMany({
        where,
        orderBy: { visitedAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
        include: {
          farm: { select: { id: true, name: true, commodity: true, farmer: { select: { id: true, fullName: true, memberId: true } } } },
          measurement: { select: { areaSqm: true, perimeterM: true, avgAccuracyM: true } },
        },
      }),
    ]);
    return { items, total, page, limit, hasMore: page * limit < total };
  }

  /** Agent measurement is stored as a separate AGENT measurement — the farmer's measurement is never overwritten. */
  async createVisit(account: AuthedMobileAccount, dto: FieldVisitDto) {
    if (dto.clientId) {
      const existing = await this.prisma.fieldVisit.findUnique({ where: { clientId: dto.clientId } });
      if (existing) return existing;
    }
    const farm = await this.prisma.farm.findFirst({ where: { id: dto.farmId, farmer: this.scope(account) } });
    if (!farm) throw new NotFoundException('Farm not found in your ward');
    if (farm.status === 'VERIFIED') throw new BadRequestException('This farm has already been verified');

    const measurement = dto.measurement?.polygon
      ? await saveMeasurement(this.prisma, farm.id, 'AGENT', account.id, dto.measurement)
      : null;

    const visit = await this.prisma.fieldVisit.create({
      data: {
        farmId: farm.id,
        farmerId: farm.farmerId,
        wardAgentId: account.wardAgentId!,
        agentAccountId: account.id,
        latitude: dto.latitude,
        longitude: dto.longitude,
        accuracyM: dto.accuracyM,
        cropCondition: dto.cropCondition,
        observations: dto.observations,
        recommendation: dto.recommendation,
        photos: dto.photos ?? [],
        measurementId: measurement?.id,
        visitedAt: dto.visitedAt ? new Date(dto.visitedAt) : new Date(),
        clientId: dto.clientId,
      },
      include: { measurement: true },
    });
    await this.prisma.farm.update({ where: { id: farm.id }, data: { status: 'UNDER_REVIEW' } });

    const owner = await this.prisma.mobileAccount.findUnique({ where: { farmerId: farm.farmerId }, select: { id: true } });
    if (owner) {
      await this.prisma.mobileNotification.create({
        data: {
          accountId: owner.id,
          type: 'FIELD_VISIT',
          title: 'Field visit recorded',
          body: `An NFSG ward agent visited ${farm.name}. Your farm is now under review.`,
          data: { farmId: farm.id },
        },
      });
    }
    return { ...visit, agentAreaHa: measurement ? sqmToHa(measurement.areaSqm) : null };
  }

  async createFarmerFarm(
    account: AuthedMobileAccount,
    farmerId: string,
    body: { name: string; commodity: string; declaredAreaHa?: number; address?: string },
  ) {
    const farmer = await this.prisma.farmer.findFirst({
      where: { id: farmerId, ...this.lgaScope(account) },
    });
    if (!farmer) throw new NotFoundException('Farmer not found in your LGA');
    const name = String(body.name || '').trim();
    const commodity = String(body.commodity || '').trim();
    if (!name || !commodity) throw new BadRequestException('Farm name and commodity are required');
    return this.prisma.farm.create({
      data: {
        farmerId: farmer.id,
        name,
        commodity,
        state: farmer.state,
        lga: farmer.lga,
        ward: farmer.ward,
        address: body.address ? String(body.address).trim() : null,
        declaredAreaHa: body.declaredAreaHa ? Number(body.declaredAreaHa) : null,
        status: 'UNDER_REVIEW',
        submittedAt: new Date(),
      },
    });
  }

  async saveAgentMeasurement(account: AuthedMobileAccount, farmId: string, body: any) {
    const farm = await this.prisma.farm.findFirst({
      where: { id: farmId, farmer: this.lgaScope(account) },
      include: { farmer: { select: { id: true, fullName: true, memberId: true, state: true, lga: true } } },
    });
    if (!farm) throw new NotFoundException('Farm not found in your LGA');
    if (farm.status === 'VERIFIED') {
      throw new BadRequestException('This farm boundary is already verified and cannot be overwritten.');
    }
    const photos = Array.isArray(body?.photos)
      ? body.photos.filter((p: unknown): p is string => typeof p === 'string' && p.trim().length > 0).slice(0, 10)
      : [];
    const measurement = await saveMeasurement(this.prisma, farm.id, 'AGENT', account.id, {
      ...body,
      wardAgentId: account.wardAgentId ?? undefined,
      photos,
    });
    const firstPoint = body?.polygon?.[0];
    await this.prisma.farm.update({
      where: { id: farm.id },
      data: {
        status: 'UNDER_REVIEW',
        submittedAt: farm.submittedAt ?? new Date(),
        ...(farm.latitude == null && firstPoint ? { latitude: firstPoint[1], longitude: firstPoint[0] } : {}),
      },
    });

    // Notify LGA Coordinators for this LGA via their chatbox with Approve/Reject review card
    const targetState = (farm.state || farm.farmer.state || account.wardAgent?.state || '').trim();
    const targetLga = (farm.lga || farm.farmer.lga || account.wardAgent?.lgaJurisdiction || '').trim();
    if (targetState && targetLga) {
      const coordinators = await this.prisma.lgaCoordinator.findMany({
        where: {
          state: ieq(targetState),
          lgaJurisdiction: ieq(targetLga),
          mobileAccount: { isNot: null },
        },
        include: { mobileAccount: { select: { id: true } } },
      });
      const areaHa = +sqmToHa(measurement.areaSqm).toFixed(4);
      const agentName = account.wardAgent?.fullName || account.fullName || 'Ward Agent';
      const cardMeta = {
        type: 'FARM_MAPPING_REVIEW',
        farmId: farm.id,
        measurementId: measurement.id,
        farmerId: farm.farmer.id,
        farmerName: farm.farmer.fullName,
        farmerMemberId: farm.farmer.memberId,
        farmName: farm.name,
        commodity: farm.commodity,
        areaHa,
        areaSqm: measurement.areaSqm,
        perimeterM: measurement.perimeterM,
        pointCount: measurement.pointCount,
        photos,
        wardAgentId: account.wardAgentId,
        wardAgentName: agentName,
        wardAgentCode: account.wardAgent?.agentId ?? null,
        status: 'UNDER_REVIEW',
        latitude: farm.latitude ?? (firstPoint ? firstPoint[1] : null),
        longitude: farm.longitude ?? (firstPoint ? firstPoint[0] : null),
      };
      const summaryBody = `Farm mapping submitted for ${farm.name} (${farm.farmer.fullName}) — ${areaHa} ha (${farm.commodity}). Please review and approve or reject.`;
      for (const coord of coordinators) {
        if (!coord.mobileAccount?.id || coord.mobileAccount.id === account.id) continue;
        try {
          await this.messaging.sendFarmReviewCardMessage(account, coord.mobileAccount.id, summaryBody, cardMeta, farm.id);
        } catch {
          // Non-blocking: farm measurement is already saved for admin & LGA queue
        }
      }
    }

    return measurement;
  }
}

// ════════════════════════════════════════════════════════════════════════════
//  LGA COORDINATOR — scope: coordinator's approved state + LGA
// ════════════════════════════════════════════════════════════════════════════

@Injectable()
export class LgaCoordinatorService {
  constructor(
    private prisma: PrismaService,
    private permissions: MessagingPermissionService,
    private messaging: MessagingService,
    private push: PushNotificationService,
  ) {}

  private scope(account: AuthedMobileAccount) {
    const c = account.lgaCoordinator;
    if (!c || !c.lgaJurisdiction) throw new ForbiddenException('No approved LGA assignment');
    return { state: (c.state || '').trim(), lga: c.lgaJurisdiction.trim() };
  }

  private where(account: AuthedMobileAccount): Prisma.FarmerWhereInput {
    const s = this.scope(account);
    return { state: ieq(s.state), lga: ieq(s.lga) };
  }

  async dashboard(account: AuthedMobileAccount) {
    const c = account.lgaCoordinator;
    if (!c || !c.lgaJurisdiction) {
      return {
        assignment: { state: c?.state ?? '', lga: c?.lgaJurisdiction ?? '', coordinatorId: c?.coordinatorId ?? '', fullName: c?.fullName ?? 'LGA Coordinator' },
        stats: {
          totalFarmers: 0,
          activeWards: 0,
          wardAgents: 0,
          verifiedAreaHa: 0,
          measuredAreaHa: 0,
          pendingVerifications: 0,
          completedVerifications: 0,
          fieldVisits: 0,
        },
        registrationTrend: [],
        topWards: [],
      };
    }
    const s = this.scope(account);
    const where = this.where(account);
    const [totalFarmers, wards, agents, area, pending, verified, visits, trend] = await Promise.all([
      this.prisma.farmer.count({ where }),
      this.prisma.farmer.groupBy({ by: ['ward'], where, _count: { _all: true } }),
      this.prisma.wardAgent.count({ where: { state: ieq(s.state), lgaJurisdiction: ieq(s.lga), status: 'APPROVED' } }),
      this.prisma.farm.aggregate({ where: { farmer: where }, _sum: { verifiedAreaHa: true, measuredAreaHa: true, declaredAreaHa: true } }),
      this.prisma.farm.count({ where: { farmer: where, status: { in: ['SUBMITTED', 'UNDER_REVIEW'] } } }),
      this.prisma.farm.count({ where: { farmer: where, status: 'VERIFIED' } }),
      this.prisma.fieldVisit.count({ where: { farm: { farmer: where } } }),
      this.prisma.$queryRaw<{ month: Date; count: bigint }[]>`
        SELECT date_trunc('month', "createdAt") AS month, COUNT(*)::bigint AS count
        FROM "farmers"
        WHERE lower(trim("state")) = lower(${s.state}) AND lower(trim("lga")) = lower(${s.lga})
          AND "createdAt" >= date_trunc('month', now()) - interval '5 months'
        GROUP BY 1 ORDER BY 1`,
    ]);
    const topWards = wards
      .map((w) => ({ ward: w.ward, farmers: w._count._all }))
      .sort((a, b) => b.farmers - a.farmers)
      .slice(0, 8);
    return {
      assignment: { state: s.state, lga: s.lga, coordinatorId: account.lgaCoordinator!.coordinatorId, fullName: account.lgaCoordinator!.fullName },
      stats: {
        totalFarmers,
        activeWards: wards.length,
        wardAgents: agents,
        verifiedAreaHa: +(area._sum.verifiedAreaHa ?? 0).toFixed(2),
        measuredAreaHa: +(area._sum.measuredAreaHa ?? 0).toFixed(2),
        pendingVerifications: pending,
        completedVerifications: verified,
        fieldVisits: visits,
      },
      registrationTrend: trend.map((t) => ({ month: t.month, count: Number(t.count) })),
      topWards,
    };
  }

  async wards(account: AuthedMobileAccount) {
    const s = this.scope(account);
    const where = this.where(account);
    const [wards, agents, farms] = await Promise.all([
      this.prisma.farmer.groupBy({ by: ['ward'], where, _count: { _all: true } }),
      this.prisma.wardAgent.findMany({
        where: { state: ieq(s.state), lgaJurisdiction: ieq(s.lga) },
        select: { ward: true, fullName: true, status: true },
      }),
      this.prisma.farm.findMany({ where: { farmer: where }, select: { status: true, farmer: { select: { ward: true } } } }),
    ]);
    const key = (w?: string | null) => (w || '').trim().toLowerCase();
    return wards
      .map((w) => {
        const wardFarms = farms.filter((f) => key(f.farmer.ward) === key(w.ward));
        return {
          ward: w.ward,
          farmers: w._count._all,
          agents: agents.filter((a) => key(a.ward) === key(w.ward) && a.status === 'APPROVED').map((a) => a.fullName),
          farms: wardFarms.length,
          pending: wardFarms.filter((f) => f.status === 'SUBMITTED' || f.status === 'UNDER_REVIEW').length,
          verified: wardFarms.filter((f) => f.status === 'VERIFIED').length,
        };
      })
      .sort((a, b) => b.farmers - a.farmers);
  }

  async farmers(account: AuthedMobileAccount, q: PageQueryDto) {
    const filters: Prisma.FarmerWhereInput[] = [this.where(account), searchFilter(q.search)];
    if (q.ward) filters.push({ ward: ieq(q.ward) });
    const where = { AND: filters };
    const page = q.page ?? 1;
    const limit = q.limit ?? 20;
    const [total, items] = await Promise.all([
      this.prisma.farmer.count({ where }),
      this.prisma.farmer.findMany({
        where,
        select: farmerListSelect,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
    ]);
    return { items: items.map(formatDirectoryFarmer), total, page, limit, hasMore: page * limit < total };
  }

  async agents(account: AuthedMobileAccount) {
    const s = this.scope(account);
    const agents = await this.prisma.wardAgent.findMany({
      where: { state: ieq(s.state), lgaJurisdiction: ieq(s.lga) },
      select: {
        id: true,
        agentId: true,
        fullName: true,
        ward: true,
        status: true,
        createdAt: true,
        mobileAccount: { select: { avatarUrl: true } },
      },
      orderBy: { fullName: 'asc' },
    });
    const visitCounts = await this.prisma.fieldVisit.groupBy({
      by: ['wardAgentId'],
      where: { wardAgentId: { in: agents.map((a) => a.id) } },
      _count: { _all: true },
    });
    return agents.map(({ mobileAccount, ...a }) => ({
      ...a,
      avatarUrl: mobileAccount?.avatarUrl ?? null,
      visits: visitCounts.find((v) => v.wardAgentId === a.id)?._count._all ?? 0,
    }));
  }

  /**
   * Assign an approved Ward Agent in this LGA to a registered Farmer in this LGA,
   * and notify the Farmer via in-app alert, real-time Socket.IO, and push notification.
   */
  async assignWardAgentToFarmer(account: AuthedMobileAccount, farmerId: string, dto: AssignWardAgentDto) {
    const s = this.scope(account);
    const coord = account.lgaCoordinator!;

    const [farmer, wardAgent] = await Promise.all([
      this.prisma.farmer.findFirst({
        where: { id: farmerId, state: ieq(s.state), lga: ieq(s.lga) },
      }),
      this.prisma.wardAgent.findFirst({
        where: {
          id: dto.wardAgentId,
          state: ieq(s.state),
          lgaJurisdiction: ieq(s.lga),
          status: 'APPROVED',
        },
        include: { mobileAccount: { select: { id: true, avatarUrl: true } } },
      }),
    ]);

    if (!farmer) {
      throw new NotFoundException('Farmer not found in your LGA jurisdiction');
    }
    if (!wardAgent) {
      throw new BadRequestException('Select an approved Ward Agent within your LGA jurisdiction');
    }

    const assignment = await this.prisma.farmerAgentAssignment.upsert({
      where: { farmerId: farmer.id },
      update: {
        wardAgentId: wardAgent.id,
        assignedByAccountId: account.id,
        note: dto.note?.trim() || null,
        assignedAt: new Date(),
      },
      create: {
        farmerId: farmer.id,
        wardAgentId: wardAgent.id,
        assignedByAccountId: account.id,
        note: dto.note?.trim() || null,
      },
    });

    const farmerAccount = await this.permissions.ensureMobileAccountForEntity('FARMER', farmer.id);
    const farmerNotif = await this.prisma.mobileNotification.create({
      data: {
        accountId: farmerAccount.id,
        type: 'AGENT_ASSIGNED',
        title: 'Ward Agent Assigned',
        body: `${wardAgent.fullName} (${wardAgent.ward || wardAgent.lgaJurisdiction}) has been assigned as your Ward Agent by ${coord.fullName}.`,
        data: {
          type: 'AGENT_ASSIGNED',
          farmerId: farmer.id,
          wardAgentId: wardAgent.id,
          wardAgentName: wardAgent.fullName,
          agentId: wardAgent.agentId,
          ward: wardAgent.ward || '',
          lga: wardAgent.lgaJurisdiction,
          state: wardAgent.state,
          coordinatorName: coord.fullName,
        },
      },
    });

    this.messaging.emitNotificationToAccount(farmerAccount.id, farmerNotif);
    void this.push.notifyAccount(farmerAccount.id, {
      title: farmerNotif.title,
      body: farmerNotif.body,
      channelId: 'nfsg_messages',
      highPriority: true,
      data: {
        type: 'AGENT_ASSIGNED',
        wardAgentId: wardAgent.id,
        wardAgentName: wardAgent.fullName,
        deepLink: 'nfsg://notifications',
      },
    });

    if (wardAgent.mobileAccount?.id) {
      const agentNotif = await this.prisma.mobileNotification.create({
        data: {
          accountId: wardAgent.mobileAccount.id,
          type: 'FARMER_ASSIGNED',
          title: 'New Farmer Assigned',
          body: `${farmer.fullName} (${farmer.ward} Ward) was assigned to you by ${coord.fullName}.`,
          data: {
            type: 'FARMER_ASSIGNED',
            farmerId: farmer.id,
            farmerName: farmer.fullName,
            memberId: farmer.memberId,
          },
        },
      });
      this.messaging.emitNotificationToAccount(wardAgent.mobileAccount.id, agentNotif);
      void this.push.notifyAccount(wardAgent.mobileAccount.id, {
        title: agentNotif.title,
        body: agentNotif.body,
        channelId: 'nfsg_messages',
        data: { type: 'FARMER_ASSIGNED', farmerId: farmer.id },
      });
    }

    return {
      assignment: {
        id: assignment.id,
        farmerId: assignment.farmerId,
        wardAgentId: assignment.wardAgentId,
        assignedAt: assignment.assignedAt,
        wardAgent: {
          id: wardAgent.id,
          agentId: wardAgent.agentId,
          fullName: wardAgent.fullName,
          ward: wardAgent.ward,
          avatarUrl: wardAgent.mobileAccount?.avatarUrl ?? null,
        },
      },
    };
  }

  async reviewFarm(
    account: AuthedMobileAccount,
    farmId: string,
    body: { decision: 'VERIFIED' | 'REJECTED'; measurementId?: string; verifiedAreaHa?: number; note?: string },
  ) {
    if (body.decision !== 'VERIFIED' && body.decision !== 'REJECTED') {
      throw new BadRequestException('Decision must be VERIFIED or REJECTED');
    }
    const farm = await this.prisma.farm.findFirst({
      where: { id: farmId, farmer: this.where(account) },
      include: {
        farmer: { include: { mobileAccount: true } },
        measurements: { where: { source: 'AGENT' }, orderBy: { createdAt: 'desc' }, take: 5 },
      },
    });
    if (!farm) throw new NotFoundException('Farm not found in your LGA jurisdiction');

    const targetMeasurement =
      (body.measurementId ? farm.measurements.find((m) => m.id === body.measurementId) : null) ||
      farm.measurements[0] ||
      null;

    const reviewerName = account.lgaCoordinator?.fullName || account.fullName || 'LGA Coordinator';
    const verifiedAreaHa =
      body.decision === 'VERIFIED'
        ? body.verifiedAreaHa ??
          (targetMeasurement ? +sqmToHa(targetMeasurement.areaSqm).toFixed(4) : farm.measuredAreaHa)
        : farm.verifiedAreaHa;

    if (body.decision === 'VERIFIED' && verifiedAreaHa == null) {
      throw new BadRequestException('No measured area available to verify');
    }

    if (targetMeasurement) {
      await this.prisma.farmMeasurement.update({
        where: { id: targetMeasurement.id },
        data: {
          reviewStatus: body.decision === 'VERIFIED' ? 'APPROVED' : 'REJECTED',
          reviewedByRole: 'LGA_COORDINATOR',
          reviewedById: account.lgaCoordinator?.id ?? account.id,
          reviewedByName: reviewerName,
          reviewedAt: new Date(),
          reviewNote: body.note ?? null,
        },
      });
      if (body.decision === 'VERIFIED') {
        await this.prisma.farmMeasurement.updateMany({
          where: { farmId: farm.id, id: { not: targetMeasurement.id } },
          data: { reviewStatus: 'SUPERSEDED' },
        });
      }
    }

    const updated = await this.prisma.farm.update({
      where: { id: farm.id },
      data: {
        status: body.decision,
        reviewNote: body.note ?? null,
        verifiedAreaHa,
        verifiedAt: body.decision === 'VERIFIED' ? new Date() : null,
        verifiedBy: reviewerName,
        ...(body.decision === 'VERIFIED' && targetMeasurement?.wardAgentId
          ? { mappedByAgentId: targetMeasurement.wardAgentId }
          : {}),
        ...(body.decision === 'VERIFIED' && targetMeasurement?.photos
          ? { photos: targetMeasurement.photos as Prisma.InputJsonValue }
          : {}),
      },
      include: {
        mappedByAgent: { select: { id: true, agentId: true, fullName: true } },
      },
    });

    await this.messaging.updateFarmReviewCardStatus(
      farm.id,
      targetMeasurement?.id,
      body.decision,
      reviewerName,
      body.note,
    );

    if (farm.farmer.mobileAccount?.id) {
      const notif = await this.prisma.mobileNotification.create({
        data: {
          accountId: farm.farmer.mobileAccount.id,
          type: 'FARM_REVIEW',
          title: body.decision === 'VERIFIED' ? 'Farm mapping approved' : 'Farm mapping needs attention',
          body:
            body.decision === 'VERIFIED'
              ? `${farm.name} has been verified (${verifiedAreaHa} ha) by ${reviewerName}.`
              : `${farm.name} mapping was rejected by ${reviewerName}.${body.note ? ` Note: ${body.note}` : ''}`,
          data: { farmId: farm.id, status: body.decision },
        },
      });
      this.messaging.emitNotificationToAccount(farm.farmer.mobileAccount.id, notif);
      void this.push.notifyAccount(farm.farmer.mobileAccount.id, {
        title: notif.title,
        body: notif.body,
        channelId: 'nfsg_messages',
        data: { type: 'FARM_REVIEW', farmId: farm.id },
      });
    }

    return updated;
  }
}
