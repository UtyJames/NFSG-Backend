import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { AuthedMobileAccount, ieq } from '../common/mobile-auth.guard';
import { sqmToHa } from '../common/geo.util';
import { saveMeasurement } from '../farmer/mobile-farmer.service';
import {
  AgentUpdateBookingDto,
  AssignWardAgentDto,
  CreateActivityAssignmentDto,
  CreateVisitBookingDto,
  FieldVisitDto,
  PageQueryDto,
  ReviewGeoMappingDto,
  ReviewRescheduleDto,
} from '../dto/mobile.dto';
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

export interface ActivityObjective {
  id: string;
  text: string;
  completed: boolean;
  completedAt: string | null;
  kind?: 'GENERAL' | 'GEOMAPPING';
  note?: string | null;
  photos?: string[];
  measurementId?: string | null;
  farmId?: string | null;
  reviewStatus?: 'PENDING' | 'APPROVED' | 'REJECTED' | null;
  reviewNote?: string | null;
  reviewedByName?: string | null;
  reviewedByAvatarUrl?: string | null;
  reviewedAt?: string | null;
}

export interface ActivityTimelineEvent {
  id: string;
  type: string;
  title: string;
  detail: string | null;
  actorName: string;
  actorRole: string;
  actorAvatarUrl?: string | null;
  photos?: string[];
  createdAt: string;
}

export interface ActivityGeoMapping {
  farmId: string;
  farmName: string;
  commodity: string;
  address: string | null;
  latitude: number | null;
  longitude: number | null;
  farmStatus: string;
  measurementId: string;
  method: string;
  polygon: number[][];
  areaSqm: number;
  areaHa: number;
  perimeterM: number;
  pointCount: number;
  avgAccuracyM: number | null;
  photos: string[];
  reviewStatus: string;
  reviewNote: string | null;
  reviewedByName: string | null;
  reviewedAt: string | null;
  createdAt: string;
}

function isGeoMappingText(text: string): boolean {
  return /(coord|geo[\s-]?map|boundar|polygon|gps|map\s+farm)/i.test(text || '');
}

function isGeoMappingObjective(obj: ActivityObjective): boolean {
  return obj.kind === 'GEOMAPPING' || isGeoMappingText(obj.text);
}

function buildObjectives(items?: string[]): ActivityObjective[] {
  const clean = (items || []).map((t) => String(t).trim()).filter(Boolean);
  return clean.map((text, idx) => ({
    id: `obj-${Date.now()}-${idx}`,
    text,
    completed: false,
    completedAt: null,
    kind: isGeoMappingText(text) ? 'GEOMAPPING' : 'GENERAL',
    note: null,
    photos: [],
    reviewStatus: null,
    reviewNote: null,
  }));
}

function buildTimelineEvent(
  type: string,
  title: string,
  actorName: string,
  actorRole: string,
  detail?: string | null,
  extra?: { actorAvatarUrl?: string | null; photos?: string[] },
): ActivityTimelineEvent {
  return {
    id: `evt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    type,
    title,
    detail: detail?.trim() || null,
    actorName,
    actorRole,
    ...(extra?.actorAvatarUrl ? { actorAvatarUrl: extra.actorAvatarUrl } : {}),
    ...(extra?.photos?.length ? { photos: extra.photos } : {}),
    createdAt: new Date().toISOString(),
  };
}

function readJsonArray<T>(raw: unknown): T[] {
  return Array.isArray(raw) ? (raw as T[]) : [];
}

const measurementSelectForActivity = {
  id: true,
  method: true,
  polygon: true,
  areaSqm: true,
  perimeterM: true,
  pointCount: true,
  avgAccuracyM: true,
  photos: true,
  reviewStatus: true,
  reviewNote: true,
  reviewedByName: true,
  reviewedAt: true,
  createdAt: true,
} satisfies Prisma.FarmMeasurementSelect;

const activityBookingInclude = {
  wardAgent: {
    select: {
      id: true,
      agentId: true,
      fullName: true,
      phoneNumber: true,
      ward: true,
      lgaJurisdiction: true,
      state: true,
      mobileAccount: { select: { id: true, avatarUrl: true } },
    },
  },
  lgaCoordinator: {
    select: {
      id: true,
      coordinatorId: true,
      fullName: true,
      phoneNumber: true,
      lgaJurisdiction: true,
      state: true,
      mobileAccount: { select: { id: true, avatarUrl: true } },
    },
  },
  farmer: {
    select: {
      id: true,
      fullName: true,
      memberId: true,
      ward: true,
      lga: true,
      commodity: true,
      phoneNumber: true,
      mobileAccount: { select: { id: true, avatarUrl: true } },
      farms: {
        orderBy: [{ updatedAt: 'desc' }],
        take: 3,
        select: {
          id: true,
          name: true,
          commodity: true,
          address: true,
          latitude: true,
          longitude: true,
          status: true,
          measurements: {
            where: { source: 'AGENT' },
            orderBy: { createdAt: 'desc' },
            take: 1,
            select: measurementSelectForActivity,
          },
        },
      },
    },
  },
  farm: {
    select: {
      id: true,
      name: true,
      commodity: true,
      address: true,
      latitude: true,
      longitude: true,
      status: true,
      measurements: {
        where: { source: 'AGENT' },
        orderBy: { createdAt: 'desc' },
        take: 1,
        select: measurementSelectForActivity,
      },
    },
  },
} satisfies Prisma.VisitBookingInclude;

function formatActivityBooking(
  row: Prisma.VisitBookingGetPayload<{ include: typeof activityBookingInclude }>,
) {
  const { farmer, wardAgent, lgaCoordinator, farm, ...rest } = row;
  const objectives = readJsonArray<ActivityObjective>(rest.objectives).map((o) => ({
    ...o,
    kind: o.kind || (isGeoMappingText(o.text) ? 'GEOMAPPING' : 'GENERAL'),
    photos: Array.isArray(o.photos) ? o.photos : [],
  }));
  const timelineEvents = readJsonArray<ActivityTimelineEvent>(rest.timelineEvents);

  // Derive submittedForReview from timeline events (no schema enum migration needed)
  let submittedForReview = false;
  if (rest.status === 'ACCEPTED') {
    for (const evt of timelineEvents) {
      if (evt.type === 'SUBMITTED_FOR_REVIEW') submittedForReview = true;
      if (evt.type === 'GEOMAPPING_REJECTED' || evt.type === 'RESCHEDULE_REQUESTED') {
        submittedForReview = false;
      }
    }
  }

  // Resolve recorded geo-mapping from linked farm or farmer's latest mapped farm
  const candidateFarm =
    (farm && farm.measurements.length > 0 ? farm : null) ||
    farmer.farms.find((f) => f.measurements.length > 0) ||
    null;
  const latestMeas = candidateFarm?.measurements?.[0] ?? null;
  const geoMapping: ActivityGeoMapping | null =
    candidateFarm && latestMeas
      ? {
          farmId: candidateFarm.id,
          farmName: candidateFarm.name,
          commodity: candidateFarm.commodity,
          address: candidateFarm.address ?? null,
          latitude: candidateFarm.latitude ?? null,
          longitude: candidateFarm.longitude ?? null,
          farmStatus: candidateFarm.status,
          measurementId: latestMeas.id,
          method: latestMeas.method,
          polygon: Array.isArray(latestMeas.polygon) ? (latestMeas.polygon as number[][]) : [],
          areaSqm: latestMeas.areaSqm,
          areaHa: +sqmToHa(latestMeas.areaSqm).toFixed(4),
          perimeterM: latestMeas.perimeterM,
          pointCount: latestMeas.pointCount,
          avgAccuracyM: latestMeas.avgAccuracyM ?? null,
          photos: readJsonArray<string>(latestMeas.photos),
          reviewStatus: latestMeas.reviewStatus,
          reviewNote: latestMeas.reviewNote ?? null,
          reviewedByName: latestMeas.reviewedByName ?? null,
          reviewedAt: latestMeas.reviewedAt ? latestMeas.reviewedAt.toISOString() : null,
          createdAt: latestMeas.createdAt.toISOString(),
        }
      : null;

  return {
    ...rest,
    objectives,
    photos: readJsonArray<string>(rest.photos),
    timelineEvents,
    submittedForReview,
    geoMapping,
    farm: farm
      ? {
          id: farm.id,
          name: farm.name,
          commodity: farm.commodity,
          latitude: farm.latitude,
          longitude: farm.longitude,
          status: farm.status,
        }
      : candidateFarm
        ? {
            id: candidateFarm.id,
            name: candidateFarm.name,
            commodity: candidateFarm.commodity,
            latitude: candidateFarm.latitude,
            longitude: candidateFarm.longitude,
            status: candidateFarm.status,
          }
        : null,
    wardAgent: {
      id: wardAgent.id,
      agentId: wardAgent.agentId,
      fullName: wardAgent.fullName,
      phoneNumber: wardAgent.phoneNumber,
      ward: wardAgent.ward,
      lga: wardAgent.lgaJurisdiction,
      state: wardAgent.state,
      avatarUrl: wardAgent.mobileAccount?.avatarUrl ?? null,
    },
    lgaCoordinator: lgaCoordinator
      ? {
          id: lgaCoordinator.id,
          coordinatorId: lgaCoordinator.coordinatorId,
          fullName: lgaCoordinator.fullName,
          phoneNumber: lgaCoordinator.phoneNumber,
          lga: lgaCoordinator.lgaJurisdiction,
          state: lgaCoordinator.state,
          avatarUrl: lgaCoordinator.mobileAccount?.avatarUrl ?? null,
        }
      : null,
    farmer: {
      id: farmer.id,
      fullName: farmer.fullName,
      memberId: farmer.memberId,
      ward: farmer.ward,
      lga: farmer.lga,
      commodity: farmer.commodity,
      phoneNumber: farmer.phoneNumber,
      avatarUrl: farmer.mobileAccount?.avatarUrl ?? null,
    },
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
          where: {
            OR: [
              { farmer: scope, status: 'SUBMITTED' },
              ...(account.wardAgentId
                ? [
                    { measurements: { some: { wardAgentId: account.wardAgentId } } },
                    { mappedByAgentId: account.wardAgentId },
                  ]
                : []),
            ],
          },
          orderBy: [{ updatedAt: 'desc' }, { submittedAt: 'desc' }],
          take: 12,
          include: {
            farmer: { select: { id: true, fullName: true, memberId: true, phoneNumber: true } },
            measurements: { orderBy: { createdAt: 'desc' }, take: 3 },
            visits: { orderBy: { visitedAt: 'desc' }, take: 1 },
            mappedByAgent: {
              select: {
                id: true,
                agentId: true,
                fullName: true,
                ward: true,
                mobileAccount: { select: { id: true, avatarUrl: true } },
              },
            },
          },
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
        joinedAt: agent.createdAt.toISOString(),
      },
      stats: { totalFarmers, pendingVerifications: pendingFarms, completedVisits, visitsThisWeek },
      attention: { overdueVerifications: staleFarms, farmersMissingId: missingId },
      verificationQueue: queue,
      recentVisits,
    };
  }

  /**
   * My Operations summary, gamified field stats, next scheduled mission, and live LGA/State Leaderboard.
   */
  async operations(account: AuthedMobileAccount) {
    const agent = account.wardAgent;
    if (!agent) {
      return {
        agent: {
          id: account.id,
          agentId: 'PENDING',
          fullName: account.fullName || 'Ward Agent',
          ward: null,
          lga: account.lga || '',
          state: account.state || '',
          avatarUrl: account.avatarUrl ?? null,
          joinedAt: account.createdAt.toISOString(),
        },
        stats: {
          completedActivities: 0,
          verifiedFarms: 0,
          completedVisits: 0,
          totalPhotos: 0,
          totalFarmers: 0,
          successfulOperations: 0,
          score: 0,
        },
        nextActivity: null,
        leaderboard: {
          scopeLabel: account.lga ? `${account.lga} LGA` : account.state || 'NFSG',
          myRank: 1,
          totalAgents: 1,
          entries: [],
        },
      };
    }

    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);

    const [
      completedActivities,
      verifiedFarms,
      completedVisits,
      totalFarmers,
      myBookings,
      myVisitsForPhotos,
      upcomingBooking,
      lgaPeers,
    ] = await Promise.all([
      this.prisma.visitBooking.count({
        where: { wardAgentId: agent.id, status: 'COMPLETED' },
      }),
      this.prisma.farm.count({
        where: { mappedByAgentId: agent.id, status: 'VERIFIED' },
      }),
      this.prisma.fieldVisit.count({
        where: { wardAgentId: agent.id },
      }),
      agent.lgaJurisdiction
        ? this.prisma.farmer.count({ where: this.lgaScope(account) })
        : Promise.resolve(0),
      this.prisma.visitBooking.findMany({
        where: { wardAgentId: agent.id },
        select: { photos: true },
        take: 100,
      }),
      this.prisma.fieldVisit.findMany({
        where: { wardAgentId: agent.id },
        select: { photos: true },
        take: 100,
      }),
      this.prisma.visitBooking.findFirst({
        where: {
          wardAgentId: agent.id,
          status: { in: ['ACCEPTED', 'PROPOSED'] },
          scheduledDate: { gte: startOfToday },
        },
        orderBy: [{ scheduledDate: 'asc' }],
        include: {
          farmer: { select: { fullName: true } },
        },
      }),
      agent.lgaJurisdiction
        ? this.prisma.wardAgent.findMany({
            where: {
              state: ieq(agent.state),
              lgaJurisdiction: ieq(agent.lgaJurisdiction),
              status: { in: ['APPROVED', 'PENDING'] },
            },
            select: {
              id: true,
              agentId: true,
              fullName: true,
              ward: true,
              lgaJurisdiction: true,
              state: true,
              createdAt: true,
              mobileAccount: { select: { avatarUrl: true } },
            },
            take: 60,
          })
        : Promise.resolve([]),
    ]);

    let peers = lgaPeers;
    let scopeLabel = agent.lgaJurisdiction ? `${agent.lgaJurisdiction} LGA` : agent.state || 'NFSG';
    if (peers.length <= 1 && agent.state) {
      const statePeers = await this.prisma.wardAgent.findMany({
        where: {
          state: ieq(agent.state),
          status: { in: ['APPROVED', 'PENDING'] },
        },
        select: {
          id: true,
          agentId: true,
          fullName: true,
          ward: true,
          lgaJurisdiction: true,
          state: true,
          createdAt: true,
          mobileAccount: { select: { avatarUrl: true } },
        },
        take: 60,
      });
      if (statePeers.length > peers.length) {
        peers = statePeers;
        scopeLabel = `${agent.state} State`;
      }
    }

    if (!peers.some((p) => p.id === agent.id)) {
      peers.push({
        id: agent.id,
        agentId: agent.agentId,
        fullName: agent.fullName,
        ward: agent.ward,
        lgaJurisdiction: agent.lgaJurisdiction,
        state: agent.state,
        createdAt: agent.createdAt,
        mobileAccount: { avatarUrl: account.avatarUrl ?? null },
      });
    }

    const peerIds = peers.map((p) => p.id);
    const [peerBookingCounts, peerVerifiedFarmCounts, peerVisitCounts] = await Promise.all([
      this.prisma.visitBooking.groupBy({
        by: ['wardAgentId'],
        where: { wardAgentId: { in: peerIds }, status: 'COMPLETED' },
        _count: { _all: true },
      }),
      this.prisma.farm.groupBy({
        by: ['mappedByAgentId'],
        where: { mappedByAgentId: { in: peerIds }, status: 'VERIFIED' },
        _count: { _all: true },
      }),
      this.prisma.fieldVisit.groupBy({
        by: ['wardAgentId'],
        where: { wardAgentId: { in: peerIds } },
        _count: { _all: true },
      }),
    ]);

    const bookingMap = new Map(peerBookingCounts.map((r) => [r.wardAgentId, r._count._all]));
    const farmMap = new Map(
      peerVerifiedFarmCounts
        .filter((r) => !!r.mappedByAgentId)
        .map((r) => [r.mappedByAgentId as string, r._count._all]),
    );
    const visitMap = new Map(peerVisitCounts.map((r) => [r.wardAgentId, r._count._all]));

    const rankedEntries = peers
      .map((p) => {
        const compAct = bookingMap.get(p.id) ?? 0;
        const verFarms = farmMap.get(p.id) ?? 0;
        const visits = visitMap.get(p.id) ?? 0;
        const successfulOps = compAct + verFarms;
        const score = compAct * 25 + verFarms * 20 + visits * 10;
        return {
          id: p.id,
          agentId: p.agentId,
          fullName: p.fullName,
          ward: p.ward ?? null,
          lga: p.lgaJurisdiction,
          avatarUrl: p.mobileAccount?.avatarUrl ?? null,
          joinedAt: p.createdAt.toISOString(),
          completedActivities: compAct,
          verifiedFarms: verFarms,
          completedVisits: visits,
          successfulOperations: successfulOps,
          score,
          isCurrentUser: p.id === agent.id,
        };
      })
      .sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score;
        if (b.successfulOperations !== a.successfulOperations) {
          return b.successfulOperations - a.successfulOperations;
        }
        return new Date(a.joinedAt).getTime() - new Date(b.joinedAt).getTime();
      })
      .map((entry, idx) => ({ position: idx + 1, ...entry }));

    const myEntry = rankedEntries.find((e) => e.isCurrentUser);
    const totalPhotos =
      myBookings.reduce((sum, b) => sum + readJsonArray<string>(b.photos).length, 0) +
      myVisitsForPhotos.reduce((sum, v) => sum + readJsonArray<string>(v.photos).length, 0);

    const successfulOperations = completedActivities + verifiedFarms;
    const score = completedActivities * 25 + verifiedFarms * 20 + completedVisits * 10;

    return {
      agent: {
        id: agent.id,
        agentId: agent.agentId,
        fullName: agent.fullName,
        ward: agent.ward ?? null,
        lga: agent.lgaJurisdiction,
        state: agent.state,
        avatarUrl: account.avatarUrl ?? null,
        joinedAt: agent.createdAt.toISOString(),
      },
      stats: {
        completedActivities,
        verifiedFarms,
        completedVisits,
        totalPhotos,
        totalFarmers,
        successfulOperations,
        score,
      },
      nextActivity: upcomingBooking
        ? {
            id: upcomingBooking.id,
            activityName: upcomingBooking.activityName,
            scheduledDate: upcomingBooking.scheduledDate.toISOString(),
            timeSlot: upcomingBooking.timeSlot ?? null,
            farmerName: upcomingBooking.farmer?.fullName || 'Farmer',
          }
        : null,
      leaderboard: {
        scopeLabel,
        myRank: myEntry?.position ?? 1,
        totalAgents: rankedEntries.length,
        entries: rankedEntries.slice(0, 25),
      },
    };
  }

  async farmers(account: AuthedMobileAccount, q: PageQueryDto) {
    const page = q.page ?? 1;
    const limit = q.limit ?? 20;
    if (!account.wardAgent || !account.wardAgent.lgaJurisdiction) {
      return { items: [], total: 0, page, limit, hasMore: false };
    }
    const baseScope = q.scope === 'ward' ? this.scope(account) : this.lgaScope(account);
    const filters: Prisma.FarmerWhereInput[] = [baseScope, searchFilter(q.search)];
    if (q.ward?.trim()) filters.push({ ward: ieq(q.ward) });
    const where: Prisma.FarmerWhereInput = { AND: filters };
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
    if (!account.wardAgent || !account.wardAgent.lgaJurisdiction) return [];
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
    if (!account.wardAgent || !account.wardAgent.lgaJurisdiction) return [];
    return this.prisma.farm.findMany({
      where: { farmer: this.lgaScope(account), latitude: { not: null }, longitude: { not: null } },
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
    if (!account.wardAgentId) {
      return { items: [], total: 0, page, limit, hasMore: false };
    }
    const where = { wardAgentId: account.wardAgentId };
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
    const farm = await this.prisma.farm.findFirst({ where: { id: dto.farmId, farmer: this.lgaScope(account) } });
    if (!farm) throw new NotFoundException('Farm not found in your LGA jurisdiction');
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

  async appendVisitPhotos(account: AuthedMobileAccount, visitId: string, photos: string[]) {
    if (!account.wardAgentId) throw new ForbiddenException('Ward agent profile not linked');
    const visit = await this.prisma.fieldVisit.findFirst({
      where: { id: visitId, wardAgentId: account.wardAgentId },
    });
    if (!visit) throw new NotFoundException('Field visit not found');
    const existing = Array.isArray(visit.photos)
      ? (visit.photos as unknown[]).filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
      : [];
    const incoming = (photos || []).filter((p) => typeof p === 'string' && p.trim().length > 0);
    const merged = Array.from(new Set([...existing, ...incoming])).slice(0, 10);
    return this.prisma.fieldVisit.update({
      where: { id: visit.id },
      data: { photos: merged },
      include: {
        farm: { select: { id: true, name: true, commodity: true, farmer: { select: { id: true, fullName: true, memberId: true } } } },
        measurement: { select: { areaSqm: true, perimeterM: true, avgAccuracyM: true } },
      },
    });
  }

  async listBookings(account: AuthedMobileAccount) {
    if (!account.wardAgentId) return [];
    const rows = await this.prisma.visitBooking.findMany({
      where: { wardAgentId: account.wardAgentId },
      orderBy: [{ createdAt: 'desc' }],
      take: 100,
      include: activityBookingInclude,
    });
    return rows.map(formatActivityBooking);
  }

  async createBooking(_account: AuthedMobileAccount, _dto: CreateVisitBookingDto) {
    throw new ForbiddenException(
      'Farm visit activities are scheduled by your LGA Coordinator or NFSG Admin. Open an assigned activity to accept, reschedule, or decline.',
    );
  }

  async updateBooking(account: AuthedMobileAccount, bookingId: string, dto: AgentUpdateBookingDto) {
    if (!account.wardAgentId || !account.wardAgent) {
      throw new ForbiddenException('Ward agent profile not linked');
    }
    const existing = await this.prisma.visitBooking.findFirst({
      where: { id: bookingId, wardAgentId: account.wardAgentId },
      include: activityBookingInclude,
    });
    if (!existing) throw new NotFoundException('Assigned activity not found');

    const agentName = account.wardAgent.fullName || account.fullName || 'Ward Agent';
    const currentEvents = readJsonArray<ActivityTimelineEvent>(existing.timelineEvents);
    const currentObjectives = readJsonArray<ActivityObjective>(existing.objectives);
    const currentPhotos = readJsonArray<string>(existing.photos);

    let data: Prisma.VisitBookingUpdateInput = {};
    let coordNotif: { title: string; body: string } | null = null;
    let farmerNotif: { title: string; body: string } | null = null;

    if (dto.action === 'ACCEPT') {
      const now = new Date();
      const dateLabel = existing.scheduledDate.toLocaleDateString('en-NG', {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
      });
      data = {
        status: 'ACCEPTED',
        acceptedAt: now,
        respondedAt: now,
        agentNote: dto.agentNote?.trim() || existing.agentNote,
        timelineEvents: [
          ...currentEvents,
          buildTimelineEvent(
            'ACCEPTED',
            'Assignment Accepted — Activity Active',
            agentName,
            'WARD_AGENT',
            `Confirmed visit for ${dateLabel}${existing.timeSlot ? ` (${existing.timeSlot})` : ''}.`,
          ),
        ] as unknown as Prisma.InputJsonValue,
      };
      coordNotif = {
        title: `Activity Accepted: ${existing.activityName}`,
        body: `${agentName} accepted "${existing.activityName}" for ${existing.farmer.fullName} on ${dateLabel}.`,
      };
      farmerNotif = {
        title: `Upcoming Farm Visit: ${existing.activityName}`,
        body: `Ward Agent ${agentName} confirmed a farm visit on ${dateLabel}${existing.timeSlot ? ` (${existing.timeSlot})` : ''}.`,
      };
    } else if (dto.action === 'RESCHEDULE') {
      if (!dto.scheduledDate) throw new BadRequestException('Select a proposed new date');
      const nextDate = new Date(dto.scheduledDate);
      if (Number.isNaN(nextDate.getTime())) throw new BadRequestException('Invalid date');
      const label = nextDate.toLocaleDateString('en-NG', { day: 'numeric', month: 'short', year: 'numeric' });
      data = {
        counterDate: nextDate,
        counterTimeSlot: dto.timeSlot?.trim() || existing.timeSlot,
        status: 'RESCHEDULE_REQUESTED',
        proposedBy: 'AGENT',
        agentNote: dto.agentNote?.trim() || existing.agentNote,
        respondedAt: new Date(),
        timelineEvents: [
          ...currentEvents,
          buildTimelineEvent(
            'RESCHEDULE_REQUESTED',
            'Reschedule Requested by Ward Agent',
            agentName,
            'WARD_AGENT',
            `Proposed ${label}${dto.timeSlot ? ` (${dto.timeSlot})` : ''}${dto.agentNote?.trim() ? ` — ${dto.agentNote.trim()}` : ''}`,
          ),
        ] as unknown as Prisma.InputJsonValue,
      };
      coordNotif = {
        title: `Reschedule Request: ${existing.activityName}`,
        body: `${agentName} requested to move "${existing.activityName}" (${existing.farmer.fullName}) to ${label}${dto.timeSlot ? ` (${dto.timeSlot})` : ''}. Tap to approve or decline.`,
      };
    } else if (dto.action === 'DECLINE') {
      data = {
        status: 'REJECTED',
        agentNote: dto.agentNote?.trim() || existing.agentNote,
        respondedAt: new Date(),
        timelineEvents: [
          ...currentEvents,
          buildTimelineEvent(
            'DECLINED',
            'Assignment Declined by Ward Agent',
            agentName,
            'WARD_AGENT',
            dto.agentNote?.trim() || 'Ward Agent declined this assignment.',
          ),
        ] as unknown as Prisma.InputJsonValue,
      };
      coordNotif = {
        title: `Activity Declined: ${existing.activityName}`,
        body: `${agentName} declined "${existing.activityName}" for ${existing.farmer.fullName}.${dto.agentNote?.trim() ? ` Reason: ${dto.agentNote.trim()}` : ''}`,
      };
    } else if (dto.action === 'TOGGLE_OBJECTIVE') {
      if (existing.status !== 'ACCEPTED' && existing.status !== 'COMPLETED') {
        throw new BadRequestException('Accept the activity before updating tasks.');
      }
      if (!dto.objectiveId) throw new BadRequestException('objectiveId is required');
      const targetObj = currentObjectives.find((o) => o.id === dto.objectiveId);
      if (!targetObj) throw new NotFoundException('Task not found in this activity');
      const nextVal = dto.completed ?? !targetObj.completed;
      if (isGeoMappingObjective(targetObj) && nextVal) {
        throw new BadRequestException(
          'Geo-mapping & coordinates can only be marked done by submitting the farm geo-mapping.',
        );
      }
      const taskNote = (dto.objectiveNote ?? dto.agentNote ?? '').trim() || null;
      const incomingPhotos = (dto.photos || []).filter(
        (p) => typeof p === 'string' && p.trim().length > 0,
      );
      const mergedActivityPhotos = incomingPhotos.length
        ? Array.from(new Set([...currentPhotos, ...incomingPhotos])).slice(0, 15)
        : currentPhotos;

      const updatedObjs = currentObjectives.map((o) => {
        if (o.id !== dto.objectiveId) return o;
        const mergedObjPhotos = Array.from(new Set([...(o.photos || []), ...incomingPhotos])).slice(0, 8);
        return {
          ...o,
          completed: nextVal,
          completedAt: nextVal ? new Date().toISOString() : null,
          note: nextVal ? taskNote ?? o.note ?? null : o.note ?? null,
          photos: nextVal ? mergedObjPhotos : o.photos || [],
          reviewStatus: nextVal ? 'PENDING' : o.reviewStatus ?? null,
        };
      });
      const detailParts = [
        targetObj.text,
        taskNote ? `Note: ${taskNote}` : null,
        incomingPhotos.length ? `${incomingPhotos.length} photo(s) attached` : null,
      ].filter(Boolean);
      data = {
        objectives: updatedObjs as unknown as Prisma.InputJsonValue,
        photos: mergedActivityPhotos as unknown as Prisma.InputJsonValue,
        timelineEvents: [
          ...currentEvents,
          buildTimelineEvent(
            'OBJECTIVE_UPDATED',
            nextVal ? `Task Done: ${targetObj.text}` : `Task Reopened: ${targetObj.text}`,
            agentName,
            'WARD_AGENT',
            detailParts.slice(1).join(' • ') || targetObj.text,
            { actorAvatarUrl: account.avatarUrl, photos: incomingPhotos },
          ),
        ] as unknown as Prisma.InputJsonValue,
      };
    } else if (dto.action === 'SUBMIT_FOR_REVIEW') {
      if (existing.status !== 'ACCEPTED') {
        throw new BadRequestException('Only active accepted activities can be submitted for approval.');
      }
      const unfinished = currentObjectives.filter(
        (o) => !o.completed || o.reviewStatus === 'REJECTED',
      );
      if (unfinished.length > 0) {
        throw new BadRequestException(
          `Complete all tasks before submitting (${unfinished.length} remaining).`,
        );
      }
      data = {
        agentNote: dto.agentNote?.trim() || existing.agentNote,
        timelineEvents: [
          ...currentEvents,
          buildTimelineEvent(
            'SUBMITTED_FOR_REVIEW',
            'Activity Submitted for LGA Approval',
            agentName,
            'WARD_AGENT',
            dto.agentNote?.trim() ||
              `All ${currentObjectives.length} task(s) completed and submitted for LGA Coordinator review.`,
            { actorAvatarUrl: account.avatarUrl },
          ),
        ] as unknown as Prisma.InputJsonValue,
      };
      coordNotif = {
        title: `Ready for Review: ${existing.activityName}`,
        body: `${agentName} completed all tasks for ${existing.farmer.fullName} and submitted "${existing.activityName}" for your approval.`,
      };
    } else if (dto.action === 'ADD_PHOTOS') {
      if (existing.status !== 'ACCEPTED' && existing.status !== 'COMPLETED') {
        throw new BadRequestException('Accept the activity before uploading farm photos.');
      }
      const incoming = (dto.photos || []).filter((p) => typeof p === 'string' && p.trim().length > 0);
      if (!incoming.length) throw new BadRequestException('Provide at least one photo URL');
      const merged = Array.from(new Set([...currentPhotos, ...incoming])).slice(0, 10);
      data = {
        photos: merged as unknown as Prisma.InputJsonValue,
        timelineEvents: [
          ...currentEvents,
          buildTimelineEvent(
            'PHOTOS_ADDED',
            `Farm Photos Captured (${incoming.length})`,
            agentName,
            'WARD_AGENT',
            `${merged.length} photo(s) now attached to this activity.`,
          ),
        ] as unknown as Prisma.InputJsonValue,
      };
      coordNotif = {
        title: `Farm Photos Added: ${existing.activityName}`,
        body: `${agentName} uploaded ${incoming.length} farm photo(s) for ${existing.farmer.fullName}.`,
      };
    } else if (dto.action === 'COMPLETE') {
      data = {
        status: 'COMPLETED',
        visitId: dto.visitId || existing.visitId,
        agentNote: dto.agentNote?.trim() || existing.agentNote,
        timelineEvents: [
          ...currentEvents,
          buildTimelineEvent(
            'COMPLETED',
            'Activity Completed',
            agentName,
            'WARD_AGENT',
            dto.agentNote?.trim() || 'Field visit completed and submitted.',
          ),
        ] as unknown as Prisma.InputJsonValue,
      };
      coordNotif = {
        title: `Activity Completed: ${existing.activityName}`,
        body: `${agentName} completed "${existing.activityName}" for ${existing.farmer.fullName}.`,
      };
    } else if (dto.action === 'ACCEPT_COUNTER') {
      if (!existing.counterDate) {
        throw new BadRequestException('No counter-proposed date to accept');
      }
      data = {
        scheduledDate: existing.counterDate,
        timeSlot: existing.counterTimeSlot ?? existing.timeSlot,
        counterDate: null,
        counterTimeSlot: null,
        status: 'ACCEPTED',
        acceptedAt: new Date(),
        respondedAt: new Date(),
      };
    } else if (dto.action === 'CANCEL') {
      data = {
        status: 'CANCELLED',
        agentNote: dto.agentNote?.trim() || existing.agentNote,
      };
    }

    const updated = await this.prisma.visitBooking.update({
      where: { id: existing.id },
      data,
      include: activityBookingInclude,
    });

    if (coordNotif && existing.lgaCoordinator?.mobileAccount?.id) {
      const coordAccId = existing.lgaCoordinator.mobileAccount.id;
      const notif = await this.prisma.mobileNotification.create({
        data: {
          accountId: coordAccId,
          type: 'ACTIVITY_UPDATE',
          title: coordNotif.title,
          body: coordNotif.body,
          data: { bookingId: updated.id, status: updated.status, wardAgentId: account.wardAgentId },
        },
      });
      this.messaging.emitNotificationToAccount(coordAccId, notif);
      void this.push.notifyAccount(coordAccId, {
        title: notif.title,
        body: notif.body,
        channelId: 'nfsg_messages',
        highPriority: true,
        data: { type: 'ACTIVITY_UPDATE', bookingId: updated.id },
      });
    }

    if (farmerNotif && existing.farmer.mobileAccount?.id) {
      const farmerAccId = existing.farmer.mobileAccount.id;
      const notif = await this.prisma.mobileNotification.create({
        data: {
          accountId: farmerAccId,
          type: 'VISIT_BOOKING',
          title: farmerNotif.title,
          body: farmerNotif.body,
          data: { bookingId: updated.id, status: updated.status },
        },
      });
      this.messaging.emitNotificationToAccount(farmerAccId, notif);
      void this.push.notifyAccount(farmerAccId, {
        title: notif.title,
        body: notif.body,
        channelId: 'nfsg_messages',
        data: { type: 'VISIT_BOOKING', bookingId: updated.id },
      });
    }

    return formatActivityBooking(updated);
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
      const requestedBookingId =
        typeof body?.bookingId === 'string' && body.bookingId.trim() ? body.bookingId.trim() : null;
      let reassignedForGeoMapping = false;
      if (requestedBookingId && account.wardAgentId) {
        const reassignment = await this.prisma.visitBooking.findFirst({
          where: {
            id: requestedBookingId,
            wardAgentId: account.wardAgentId,
            farmerId: farm.farmer.id,
            status: 'ACCEPTED',
          },
        });
        if (reassignment) {
          const objs = readJsonArray<ActivityObjective>(reassignment.objectives);
          const hasOpenGeoTask = objs.some(
            (o) => isGeoMappingObjective(o) && (!o.completed || o.reviewStatus === 'REJECTED'),
          );
          const createdAfterVerify =
            !farm.verifiedAt || reassignment.createdAt.getTime() >= farm.verifiedAt.getTime();
          if (hasOpenGeoTask && createdAfterVerify) {
            reassignedForGeoMapping = true;
          }
        }
      }
      if (!reassignedForGeoMapping) {
        throw new BadRequestException(
          'This farm geo-map has already been approved and is view-only unless you are reassigned for geo-mapping.',
        );
      }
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
        method: measurement.method,
        avgAccuracyM: measurement.avgAccuracyM ?? null,
        polygon: measurement.polygon,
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

    // Auto-complete geo-mapping / coordinates task on active VisitBooking(s) for this agent & farmer
    if (account.wardAgentId) {
      try {
        const preferredBookingId = typeof body?.bookingId === 'string' && body.bookingId.trim() ? body.bookingId.trim() : null;
        const matchingBookings = await this.prisma.visitBooking.findMany({
          where: {
            ...(preferredBookingId ? { id: preferredBookingId } : {}),
            wardAgentId: account.wardAgentId,
            farmerId: farm.farmer.id,
            status: 'ACCEPTED',
          },
          orderBy: { createdAt: 'desc' },
          take: 3,
        });
        const areaHa = +sqmToHa(measurement.areaSqm).toFixed(4);
        const agentName = account.wardAgent?.fullName || account.fullName || 'Ward Agent';
        const nowIso = new Date().toISOString();

        for (const booking of matchingBookings) {
          const objs = readJsonArray<ActivityObjective>(booking.objectives);
          const evts = readJsonArray<ActivityTimelineEvent>(booking.timelineEvents);
          const existingPhotos = readJsonArray<string>(booking.photos);
          let updatedGeoObj = false;
          const nextObjs = objs.map((o) => {
            if (!isGeoMappingObjective(o)) return o;
            updatedGeoObj = true;
            return {
              ...o,
              kind: 'GEOMAPPING' as const,
              completed: true,
              completedAt: nowIso,
              measurementId: measurement.id,
              farmId: farm.id,
              reviewStatus: 'PENDING' as const,
              reviewNote: null,
              note: `Mapped ${farm.name} — ${areaHa} ha (${measurement.pointCount} boundary points)`,
              photos: Array.from(new Set([...(o.photos || []), ...photos])).slice(0, 8),
            };
          });
          if (updatedGeoObj || !booking.farmId || preferredBookingId === booking.id) {
            await this.prisma.visitBooking.update({
              where: { id: booking.id },
              data: {
                farmId: farm.id,
                objectives: nextObjs as unknown as Prisma.InputJsonValue,
                photos: Array.from(new Set([...existingPhotos, ...photos])).slice(0, 15) as unknown as Prisma.InputJsonValue,
                timelineEvents: [
                  ...evts,
                  buildTimelineEvent(
                    'GEOMAPPING_SUBMITTED',
                    `Farm Geo-Mapping Recorded (${areaHa} ha)`,
                    agentName,
                    'WARD_AGENT',
                    `Recorded ${measurement.pointCount} boundary points for ${farm.name} (${farm.commodity}). Ready for LGA Coordinator review.`,
                    { actorAvatarUrl: account.avatarUrl, photos },
                  ),
                ] as unknown as Prisma.InputJsonValue,
              },
            });
          }
        }
      } catch {
        // Non-blocking: farm measurement is already saved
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
    const cleanLga = s.lga.trim();
    const strippedLga = cleanLga.replace(/\s+lga$/i, '').trim();
    const lgaVariants = [...new Set([cleanLga, strippedLga, `${strippedLga} LGA`].filter(Boolean))];
    const wardAgentLgaWhere: Prisma.WardAgentWhereInput = {
      state: ieq(s.state),
      OR: lgaVariants.map((v) => ({ lgaJurisdiction: ieq(v) })),
    };

    const [totalFarmers, wards, agents, recentApproved, area, pending, verified, visits, trend] = await Promise.all([
      this.prisma.farmer.count({ where }),
      this.prisma.farmer.groupBy({ by: ['ward'], where, _count: { _all: true } }),
      this.prisma.wardAgent.count({ where: { ...wardAgentLgaWhere, status: 'APPROVED' } }),
      this.prisma.wardAgent.findMany({
        where: { ...wardAgentLgaWhere, status: 'APPROVED' },
        orderBy: { updatedAt: 'desc' },
        take: 3,
        select: {
          id: true,
          agentId: true,
          fullName: true,
          phoneNumber: true,
          ward: true,
          status: true,
          createdAt: true,
          updatedAt: true,
          mobileAccount: { select: { avatarUrl: true } },
        },
      }),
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
      recentApprovedAgents: recentApproved.map(({ mobileAccount, ...a }) => ({
        ...a,
        avatarUrl: mobileAccount?.avatarUrl ?? null,
      })),
      registrationTrend: trend.map((t) => ({ month: t.month, count: Number(t.count) })),
      topWards,
    };
  }

  async wards(account: AuthedMobileAccount) {
    if (!account.lgaCoordinator || !account.lgaCoordinator.lgaJurisdiction) return [];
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
    const page = q.page ?? 1;
    const limit = q.limit ?? 20;
    if (!account.lgaCoordinator || !account.lgaCoordinator.lgaJurisdiction) {
      return { items: [], total: 0, page, limit, hasMore: false };
    }
    const filters: Prisma.FarmerWhereInput[] = [this.where(account), searchFilter(q.search)];
    if (q.ward) filters.push({ ward: ieq(q.ward) });
    const where = { AND: filters };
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
    if (!account.lgaCoordinator || !account.lgaCoordinator.lgaJurisdiction) return [];
    const s = this.scope(account);
    const cleanLga = s.lga.trim();
    const strippedLga = cleanLga.replace(/\s+lga$/i, '').trim();
    const lgaVariants = [...new Set([cleanLga, strippedLga, `${strippedLga} LGA`].filter(Boolean))];

    const agents = await this.prisma.wardAgent.findMany({
      where: {
        state: ieq(s.state),
        OR: lgaVariants.map((v) => ({ lgaJurisdiction: ieq(v) })),
      },
      select: {
        id: true,
        agentId: true,
        fullName: true,
        phoneNumber: true,
        email: true,
        ward: true,
        status: true,
        createdAt: true,
        updatedAt: true,
        mobileAccount: { select: { avatarUrl: true } },
      },
      orderBy: [{ status: 'asc' }, { fullName: 'asc' }],
    });
    const agentIds = agents.map((a) => a.id);
    const [visitCounts, activityCounts] = agentIds.length
      ? await Promise.all([
          this.prisma.fieldVisit.groupBy({
            by: ['wardAgentId'],
            where: { wardAgentId: { in: agentIds } },
            _count: { _all: true },
          }),
          this.prisma.visitBooking.groupBy({
            by: ['wardAgentId'],
            where: { wardAgentId: { in: agentIds } },
            _count: { _all: true },
          }),
        ])
      : [[], []];
    return agents.map(({ mobileAccount, ...a }) => ({
      ...a,
      avatarUrl: mobileAccount?.avatarUrl ?? null,
      visits: visitCounts.find((v) => v.wardAgentId === a.id)?._count._all ?? 0,
      activitiesCount: activityCounts.find((c) => c.wardAgentId === a.id)?._count._all ?? 0,
    }));
  }

  async agentDetail(account: AuthedMobileAccount, wardAgentId: string) {
    if (!account.lgaCoordinator || !account.lgaCoordinator.lgaJurisdiction) {
      throw new NotFoundException('LGA Coordinator assignment not found');
    }
    const s = this.scope(account);
    const cleanLga = s.lga.trim();
    const strippedLga = cleanLga.replace(/\s+lga$/i, '').trim();
    const lgaVariants = [...new Set([cleanLga, strippedLga, `${strippedLga} LGA`].filter(Boolean))];

    const agent = await this.prisma.wardAgent.findFirst({
      where: {
        id: wardAgentId,
        state: ieq(s.state),
        OR: lgaVariants.map((v) => ({ lgaJurisdiction: ieq(v) })),
      },
      include: {
        mobileAccount: { select: { id: true, avatarUrl: true, status: true, createdAt: true } },
      },
    });
    if (!agent) {
      throw new NotFoundException('Ward Agent not found in your LGA jurisdiction');
    }

    const [activities, recentVisits, assignedFarmersCount, totalVisits] = await Promise.all([
      this.prisma.visitBooking.findMany({
        where: { wardAgentId: agent.id },
        orderBy: [{ createdAt: 'desc' }],
        take: 60,
        include: activityBookingInclude,
      }),
      this.prisma.fieldVisit.findMany({
        where: { wardAgentId: agent.id },
        orderBy: [{ visitedAt: 'desc' }],
        take: 15,
        include: {
          farm: {
            select: {
              id: true,
              name: true,
              commodity: true,
              farmer: { select: { id: true, fullName: true, memberId: true, ward: true } },
            },
          },
        },
      }),
      this.prisma.farmerAgentAssignment.count({ where: { wardAgentId: agent.id } }),
      this.prisma.fieldVisit.count({ where: { wardAgentId: agent.id } }),
    ]);

    const formattedActivities = activities.map(formatActivityBooking);
    const activeActivities = formattedActivities.filter((a) => a.status === 'ACCEPTED').length;
    const completedActivities = formattedActivities.filter((a) => a.status === 'COMPLETED').length;

    return {
      agent: {
        id: agent.id,
        agentId: agent.agentId,
        fullName: agent.fullName,
        phoneNumber: agent.phoneNumber,
        email: agent.email,
        state: agent.state,
        lga: agent.lgaJurisdiction,
        ward: agent.ward,
        status: agent.status,
        recommendedBy: agent.recommendedBy,
        appointmentSlipRef: agent.appointmentSlipRef,
        hasNin: !!agent.nin,
        hasVin: !!agent.vin,
        createdAt: agent.createdAt,
        updatedAt: agent.updatedAt,
        avatarUrl: agent.mobileAccount?.avatarUrl ?? null,
      },
      stats: {
        totalVisits,
        assignedFarmers: assignedFarmersCount,
        totalActivities: formattedActivities.length,
        activeActivities,
        completedActivities,
      },
      activities: formattedActivities,
      recentVisits,
    };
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
    body: {
      decision: 'VERIFIED' | 'REJECTED';
      measurementId?: string;
      verifiedAreaHa?: number;
      note?: string;
      extraPhotos?: string[];
    },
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

    const existingFarmPhotos = Array.isArray(farm.photos)
      ? (farm.photos as unknown[]).filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
      : [];
    const measPhotos = Array.isArray(targetMeasurement?.photos)
      ? (targetMeasurement.photos as unknown[]).filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
      : [];
    const extraPhotos = Array.isArray(body.extraPhotos)
      ? body.extraPhotos.filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
      : [];
    const mergedVerifiedPhotos = Array.from(new Set([...measPhotos, ...extraPhotos, ...existingFarmPhotos])).slice(0, 15);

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
        ...(body.decision === 'VERIFIED' && mergedVerifiedPhotos.length > 0
          ? { photos: mergedVerifiedPhotos as Prisma.InputJsonValue }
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

  // ── LGA Coordinator Visit Activity Assignments & Reschedule Approval ────────

  async listActivityAssignments(account: AuthedMobileAccount) {
    if (!account.lgaCoordinator || !account.lgaCoordinator.lgaJurisdiction) return [];
    const s = this.scope(account);
    const rows = await this.prisma.visitBooking.findMany({
      where: {
        OR: [
          { lgaCoordinatorId: account.lgaCoordinator.id },
          { wardAgent: { state: ieq(s.state), lgaJurisdiction: ieq(s.lga) } },
        ],
      },
      orderBy: [{ createdAt: 'desc' }],
      take: 100,
      include: activityBookingInclude,
    });
    return rows.map(formatActivityBooking);
  }

  async createActivityAssignment(account: AuthedMobileAccount, dto: CreateActivityAssignmentDto) {
    const s = this.scope(account);
    const coord = account.lgaCoordinator!;
    const scheduled = new Date(dto.scheduledDate);
    if (Number.isNaN(scheduled.getTime())) {
      throw new BadRequestException('Select a valid scheduled date');
    }

    const [farmer, wardAgent] = await Promise.all([
      this.prisma.farmer.findFirst({
        where: { id: dto.farmerId, state: ieq(s.state), lga: ieq(s.lga) },
      }),
      this.prisma.wardAgent.findFirst({
        where: {
          id: dto.wardAgentId,
          state: ieq(s.state),
          lgaJurisdiction: ieq(s.lga),
        },
        include: { mobileAccount: { select: { id: true } } },
      }),
    ]);

    if (!farmer) throw new NotFoundException('Farmer not found in your LGA jurisdiction');
    if (!wardAgent) throw new BadRequestException('Ward Agent not found in your LGA jurisdiction');

    let farmId: string | null = null;
    if (dto.farmId) {
      const farm = await this.prisma.farm.findFirst({ where: { id: dto.farmId, farmerId: farmer.id } });
      if (farm) farmId = farm.id;
    }

    // Also link the ward agent to this farmer in FarmerAgentAssignment
    await this.prisma.farmerAgentAssignment.upsert({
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

    const objectives = buildObjectives(
      dto.objectives?.length
        ? dto.objectives
        : ['Verify farm location & boundary', 'Capture farm photos', 'Record crop condition & report'],
    );
    const dateLabel = scheduled.toLocaleDateString('en-NG', { day: 'numeric', month: 'short', year: 'numeric' });
    const initialEvents = [
      buildTimelineEvent(
        'ASSIGNED',
        `Activity Assigned: ${dto.activityName.trim()}`,
        coord.fullName,
        'LGA_COORDINATOR',
        `Scheduled for ${dateLabel}${dto.timeSlot ? ` (${dto.timeSlot})` : ''} with ${objectives.length} objective(s). Waiting for Ward Agent to accept.`,
      ),
    ];

    const created = await this.prisma.visitBooking.create({
      data: {
        activityName: dto.activityName.trim(),
        assignedByRole: 'LGA_COORDINATOR',
        assignedById: coord.id,
        assignedByName: coord.fullName,
        lgaCoordinatorId: coord.id,
        wardAgentId: wardAgent.id,
        agentAccountId: wardAgent.mobileAccount?.id || '',
        farmerId: farmer.id,
        farmId,
        scheduledDate: scheduled,
        timeSlot: dto.timeSlot?.trim() || null,
        purpose: dto.purpose?.trim() || dto.activityName.trim(),
        objectives: objectives as unknown as Prisma.InputJsonValue,
        photos: [] as unknown as Prisma.InputJsonValue,
        timelineEvents: initialEvents as unknown as Prisma.InputJsonValue,
        coordinatorNote: dto.note?.trim() || null,
        status: 'PROPOSED',
        proposedBy: 'LGA_COORDINATOR',
      },
      include: activityBookingInclude,
    });

    if (wardAgent.mobileAccount?.id) {
      const notif = await this.prisma.mobileNotification.create({
        data: {
          accountId: wardAgent.mobileAccount.id,
          type: 'ACTIVITY_ASSIGNED',
          title: `New Farm Activity: ${created.activityName}`,
          body: `${coord.fullName} assigned you to ${farmer.fullName} on ${dateLabel}${dto.timeSlot ? ` (${dto.timeSlot})` : ''}. Open to accept, reschedule, or decline.`,
          data: { bookingId: created.id, farmerId: farmer.id, activityName: created.activityName },
        },
      });
      this.messaging.emitNotificationToAccount(wardAgent.mobileAccount.id, notif);
      void this.push.notifyAccount(wardAgent.mobileAccount.id, {
        title: notif.title,
        body: notif.body,
        channelId: 'nfsg_messages',
        highPriority: true,
        data: { type: 'ACTIVITY_ASSIGNED', bookingId: created.id },
      });
    }

    return formatActivityBooking(created);
  }

  async reviewAssignmentReschedule(
    account: AuthedMobileAccount,
    bookingId: string,
    dto: ReviewRescheduleDto,
  ) {
    const s = this.scope(account);
    const coord = account.lgaCoordinator!;
    const existing = await this.prisma.visitBooking.findFirst({
      where: {
        id: bookingId,
        OR: [
          { lgaCoordinatorId: coord.id },
          { wardAgent: { state: ieq(s.state), lgaJurisdiction: ieq(s.lga) } },
        ],
      },
      include: activityBookingInclude,
    });
    if (!existing) throw new NotFoundException('Activity assignment not found');
    if (existing.status !== 'RESCHEDULE_REQUESTED' || !existing.counterDate) {
      throw new BadRequestException('No pending reschedule request on this activity');
    }

    const currentEvents = readJsonArray<ActivityTimelineEvent>(existing.timelineEvents);
    const newDateLabel = existing.counterDate.toLocaleDateString('en-NG', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    });

    let data: Prisma.VisitBookingUpdateInput;
    let agentNotifTitle: string;
    let agentNotifBody: string;
    let farmerNotif: { title: string; body: string } | null = null;

    if (dto.decision === 'APPROVE') {
      const now = new Date();
      data = {
        scheduledDate: existing.counterDate,
        timeSlot: existing.counterTimeSlot ?? existing.timeSlot,
        counterDate: null,
        counterTimeSlot: null,
        status: 'ACCEPTED',
        acceptedAt: now,
        respondedAt: now,
        coordinatorNote: dto.note?.trim() || existing.coordinatorNote,
        timelineEvents: [
          ...currentEvents,
          buildTimelineEvent(
            'RESCHEDULE_APPROVED',
            'Reschedule Approved — Activity Active',
            coord.fullName,
            'LGA_COORDINATOR',
            `New date confirmed: ${newDateLabel}${existing.counterTimeSlot ? ` (${existing.counterTimeSlot})` : ''}.${dto.note?.trim() ? ` ${dto.note.trim()}` : ''}`,
          ),
        ] as unknown as Prisma.InputJsonValue,
      };
      agentNotifTitle = `New Date Approved: ${existing.activityName}`;
      agentNotifBody = `${coord.fullName} approved your reschedule request. "${existing.activityName}" is now active for ${newDateLabel}${existing.counterTimeSlot ? ` (${existing.counterTimeSlot})` : ''}.`;
      farmerNotif = {
        title: `Farm Visit Scheduled: ${existing.activityName}`,
        body: `Ward Agent ${existing.wardAgent.fullName} is scheduled to visit on ${newDateLabel}${existing.counterTimeSlot ? ` (${existing.counterTimeSlot})` : ''}.`,
      };
    } else {
      const nextStatus = dto.cancelActivity ? 'CANCELLED' : 'PROPOSED';
      data = {
        counterDate: null,
        counterTimeSlot: null,
        status: nextStatus,
        coordinatorNote: dto.note?.trim() || existing.coordinatorNote,
        timelineEvents: [
          ...currentEvents,
          buildTimelineEvent(
            'RESCHEDULE_DECLINED',
            dto.cancelActivity ? 'Reschedule Declined & Activity Cancelled' : 'Reschedule Declined (Original Date Kept)',
            coord.fullName,
            'LGA_COORDINATOR',
            dto.note?.trim() || 'Requested date was declined by the LGA Coordinator.',
          ),
        ] as unknown as Prisma.InputJsonValue,
      };
      agentNotifTitle = `Reschedule Declined: ${existing.activityName}`;
      agentNotifBody = dto.cancelActivity
        ? `${coord.fullName} declined your reschedule request and cancelled "${existing.activityName}".`
        : `${coord.fullName} declined the proposed date for "${existing.activityName}". Original date remains.${dto.note?.trim() ? ` Note: ${dto.note.trim()}` : ''}`;
    }

    const updated = await this.prisma.visitBooking.update({
      where: { id: existing.id },
      data,
      include: activityBookingInclude,
    });

    if (existing.wardAgent.mobileAccount?.id) {
      const notif = await this.prisma.mobileNotification.create({
        data: {
          accountId: existing.wardAgent.mobileAccount.id,
          type: 'ACTIVITY_UPDATE',
          title: agentNotifTitle,
          body: agentNotifBody,
          data: { bookingId: updated.id, status: updated.status },
        },
      });
      this.messaging.emitNotificationToAccount(existing.wardAgent.mobileAccount.id, notif);
      void this.push.notifyAccount(existing.wardAgent.mobileAccount.id, {
        title: notif.title,
        body: notif.body,
        channelId: 'nfsg_messages',
        highPriority: true,
        data: { type: 'ACTIVITY_UPDATE', bookingId: updated.id },
      });
    }

    if (farmerNotif && existing.farmer.mobileAccount?.id) {
      const notif = await this.prisma.mobileNotification.create({
        data: {
          accountId: existing.farmer.mobileAccount.id,
          type: 'VISIT_BOOKING',
          title: farmerNotif.title,
          body: farmerNotif.body,
          data: { bookingId: updated.id, status: updated.status },
        },
      });
      this.messaging.emitNotificationToAccount(existing.farmer.mobileAccount.id, notif);
      void this.push.notifyAccount(existing.farmer.mobileAccount.id, {
        title: notif.title,
        body: notif.body,
        channelId: 'nfsg_messages',
        data: { type: 'VISIT_BOOKING', bookingId: updated.id },
      });
    }

    return formatActivityBooking(updated);
  }

  async cancelActivityAssignment(account: AuthedMobileAccount, bookingId: string, note?: string) {
    const s = this.scope(account);
    const coord = account.lgaCoordinator!;
    const existing = await this.prisma.visitBooking.findFirst({
      where: {
        id: bookingId,
        OR: [
          { lgaCoordinatorId: coord.id },
          { wardAgent: { state: ieq(s.state), lgaJurisdiction: ieq(s.lga) } },
        ],
      },
      include: activityBookingInclude,
    });
    if (!existing) throw new NotFoundException('Activity assignment not found');
    const currentEvents = readJsonArray<ActivityTimelineEvent>(existing.timelineEvents);
    const updated = await this.prisma.visitBooking.update({
      where: { id: existing.id },
      data: {
        status: 'CANCELLED',
        coordinatorNote: note?.trim() || existing.coordinatorNote,
        timelineEvents: [
          ...currentEvents,
          buildTimelineEvent(
            'CANCELLED',
            'Activity Cancelled',
            coord.fullName,
            'LGA_COORDINATOR',
            note?.trim() || 'Cancelled by LGA Coordinator.',
          ),
        ] as unknown as Prisma.InputJsonValue,
      },
      include: activityBookingInclude,
    });
    if (existing.wardAgent.mobileAccount?.id) {
      const notif = await this.prisma.mobileNotification.create({
        data: {
          accountId: existing.wardAgent.mobileAccount.id,
          type: 'ACTIVITY_UPDATE',
          title: `Activity Cancelled: ${existing.activityName}`,
          body: `${coord.fullName} cancelled "${existing.activityName}".`,
          data: { bookingId: updated.id, status: 'CANCELLED' },
        },
      });
      this.messaging.emitNotificationToAccount(existing.wardAgent.mobileAccount.id, notif);
    }
    return formatActivityBooking(updated);
  }

  /** LGA Coordinator drops a note on the activity (tagged with coordinator avatar & name). */
  async addAssignmentNote(account: AuthedMobileAccount, bookingId: string, rawNote: string) {
    const s = this.scope(account);
    const coord = account.lgaCoordinator!;
    const note = rawNote.trim();
    if (!note) throw new BadRequestException('Enter a note first');

    const existing = await this.prisma.visitBooking.findFirst({
      where: {
        id: bookingId,
        OR: [
          { lgaCoordinatorId: coord.id },
          { wardAgent: { state: ieq(s.state), lgaJurisdiction: ieq(s.lga) } },
        ],
      },
      include: activityBookingInclude,
    });
    if (!existing) throw new NotFoundException('Activity assignment not found');

    const currentEvents = readJsonArray<ActivityTimelineEvent>(existing.timelineEvents);
    const updated = await this.prisma.visitBooking.update({
      where: { id: existing.id },
      data: {
        coordinatorNote: note,
        timelineEvents: [
          ...currentEvents,
          buildTimelineEvent(
            'COORDINATOR_NOTE',
            'Coordinator Note',
            coord.fullName,
            'LGA_COORDINATOR',
            note,
            { actorAvatarUrl: account.avatarUrl },
          ),
        ] as unknown as Prisma.InputJsonValue,
      },
      include: activityBookingInclude,
    });

    if (existing.wardAgent.mobileAccount?.id) {
      const notif = await this.prisma.mobileNotification.create({
        data: {
          accountId: existing.wardAgent.mobileAccount.id,
          type: 'ACTIVITY_UPDATE',
          title: `Note on ${existing.activityName}`,
          body: `${coord.fullName}: "${note}"`,
          data: { bookingId: updated.id, status: updated.status },
        },
      });
      this.messaging.emitNotificationToAccount(existing.wardAgent.mobileAccount.id, notif);
      void this.push.notifyAccount(existing.wardAgent.mobileAccount.id, {
        title: notif.title,
        body: notif.body,
        channelId: 'nfsg_messages',
        data: { type: 'ACTIVITY_UPDATE', bookingId: updated.id },
      });
    }

    return formatActivityBooking(updated);
  }

  /** LGA Coordinator specifically reviews (approves or rejects with recommendation) the farm geo-mapping. */
  async reviewAssignmentGeoMapping(
    account: AuthedMobileAccount,
    bookingId: string,
    dto: ReviewGeoMappingDto,
  ) {
    const s = this.scope(account);
    const coord = account.lgaCoordinator!;
    const note = dto.note?.trim() || '';
    if (dto.decision === 'REJECTED' && !note) {
      throw new BadRequestException('Add a recommendation note explaining what needs to be re-mapped.');
    }

    const existing = await this.prisma.visitBooking.findFirst({
      where: {
        id: bookingId,
        OR: [
          { lgaCoordinatorId: coord.id },
          { wardAgent: { state: ieq(s.state), lgaJurisdiction: ieq(s.lga) } },
        ],
      },
      include: activityBookingInclude,
    });
    if (!existing) throw new NotFoundException('Activity assignment not found');

    const formattedExisting = formatActivityBooking(existing);
    const geo = formattedExisting.geoMapping;
    if (!geo) {
      throw new BadRequestException('No recorded farm geo-mapping found for this activity yet.');
    }

    // Apply farm/measurement review using existing LGA farm review logic
    await this.reviewFarm(account, geo.farmId, {
      decision: dto.decision === 'APPROVED' ? 'VERIFIED' : 'REJECTED',
      measurementId: dto.measurementId || geo.measurementId,
      note: note || undefined,
      extraPhotos: readJsonArray<string>(existing.photos),
    });

    const nowIso = new Date().toISOString();
    const currentObjectives = readJsonArray<ActivityObjective>(existing.objectives);
    const currentEvents = readJsonArray<ActivityTimelineEvent>(existing.timelineEvents);

    const nextObjectives = currentObjectives.map((o) => {
      if (!isGeoMappingObjective(o)) return o;
      return {
        ...o,
        kind: 'GEOMAPPING' as const,
        completed: dto.decision === 'APPROVED',
        completedAt: dto.decision === 'APPROVED' ? o.completedAt || nowIso : null,
        reviewStatus: dto.decision,
        reviewNote: note || null,
        reviewedByName: coord.fullName,
        reviewedByAvatarUrl: account.avatarUrl ?? null,
        reviewedAt: nowIso,
      };
    });

    const updated = await this.prisma.visitBooking.update({
      where: { id: existing.id },
      data: {
        coordinatorNote: note || existing.coordinatorNote,
        objectives: nextObjectives as unknown as Prisma.InputJsonValue,
        timelineEvents: [
          ...currentEvents,
          buildTimelineEvent(
            dto.decision === 'APPROVED' ? 'GEOMAPPING_APPROVED' : 'GEOMAPPING_REJECTED',
            dto.decision === 'APPROVED'
              ? `Geo-Mapping Approved (${geo.farmName})`
              : `Geo-Mapping Needs Revision (${geo.farmName})`,
            coord.fullName,
            'LGA_COORDINATOR',
            note ||
              (dto.decision === 'APPROVED'
                ? `Farm boundary verified (${geo.areaHa} ha).`
                : 'Geo-mapping rejected by LGA Coordinator.'),
            { actorAvatarUrl: account.avatarUrl },
          ),
        ] as unknown as Prisma.InputJsonValue,
      },
      include: activityBookingInclude,
    });

    if (existing.wardAgent.mobileAccount?.id) {
      const notif = await this.prisma.mobileNotification.create({
        data: {
          accountId: existing.wardAgent.mobileAccount.id,
          type: 'ACTIVITY_UPDATE',
          title:
            dto.decision === 'APPROVED'
              ? `Geo-Mapping Approved: ${existing.activityName}`
              : `Geo-Mapping Rejected: ${existing.activityName}`,
          body:
            dto.decision === 'APPROVED'
              ? `${coord.fullName} approved your geo-mapping for ${geo.farmName}.`
              : `${coord.fullName} rejected the geo-mapping for ${geo.farmName}. Recommendation: "${note}"`,
          data: { bookingId: updated.id, status: updated.status },
        },
      });
      this.messaging.emitNotificationToAccount(existing.wardAgent.mobileAccount.id, notif);
      void this.push.notifyAccount(existing.wardAgent.mobileAccount.id, {
        title: notif.title,
        body: notif.body,
        channelId: 'nfsg_messages',
        highPriority: true,
        data: { type: 'ACTIVITY_UPDATE', bookingId: updated.id },
      });
    }

    return formatActivityBooking(updated);
  }

  /** LGA Coordinator approves every action (including farm geo-mapping if pending) and closes the activity. */
  async approveAndCloseAssignment(account: AuthedMobileAccount, bookingId: string, rawNote?: string) {
    const s = this.scope(account);
    const coord = account.lgaCoordinator!;
    const note = rawNote?.trim() || '';

    const existing = await this.prisma.visitBooking.findFirst({
      where: {
        id: bookingId,
        OR: [
          { lgaCoordinatorId: coord.id },
          { wardAgent: { state: ieq(s.state), lgaJurisdiction: ieq(s.lga) } },
        ],
      },
      include: activityBookingInclude,
    });
    if (!existing) throw new NotFoundException('Activity assignment not found');

    const formattedExisting = formatActivityBooking(existing);
    const geo = formattedExisting.geoMapping;
    if (geo && geo.farmStatus !== 'VERIFIED' && geo.reviewStatus !== 'REJECTED') {
      try {
        await this.reviewFarm(account, geo.farmId, {
          decision: 'VERIFIED',
          measurementId: geo.measurementId,
          note: note || `Approved and closed via activity "${existing.activityName}"`,
          extraPhotos: readJsonArray<string>(existing.photos),
        });
      } catch {
        // Continue closing activity even if farm was already verified
      }
    }

    const nowIso = new Date().toISOString();
    const currentObjectives = readJsonArray<ActivityObjective>(existing.objectives);
    const currentEvents = readJsonArray<ActivityTimelineEvent>(existing.timelineEvents);

    const closedObjectives = currentObjectives.map((o) => ({
      ...o,
      completed: true,
      completedAt: o.completedAt || nowIso,
      reviewStatus: 'APPROVED' as const,
      reviewedByName: coord.fullName,
      reviewedByAvatarUrl: account.avatarUrl ?? null,
      reviewedAt: nowIso,
    }));

    const updated = await this.prisma.visitBooking.update({
      where: { id: existing.id },
      data: {
        status: 'COMPLETED',
        coordinatorNote: note || existing.coordinatorNote,
        objectives: closedObjectives as unknown as Prisma.InputJsonValue,
        timelineEvents: [
          ...currentEvents,
          buildTimelineEvent(
            'ACTIVITY_APPROVED_CLOSED',
            'Activity Approved & Closed',
            coord.fullName,
            'LGA_COORDINATOR',
            note || 'All tasks and farm records approved by the LGA Coordinator.',
            { actorAvatarUrl: account.avatarUrl },
          ),
        ] as unknown as Prisma.InputJsonValue,
      },
      include: activityBookingInclude,
    });

    if (existing.wardAgent.mobileAccount?.id) {
      const notif = await this.prisma.mobileNotification.create({
        data: {
          accountId: existing.wardAgent.mobileAccount.id,
          type: 'ACTIVITY_UPDATE',
          title: `Activity Approved: ${existing.activityName}`,
          body: `${coord.fullName} approved every action and closed "${existing.activityName}" for ${existing.farmer.fullName}.`,
          data: { bookingId: updated.id, status: 'COMPLETED' },
        },
      });
      this.messaging.emitNotificationToAccount(existing.wardAgent.mobileAccount.id, notif);
      void this.push.notifyAccount(existing.wardAgent.mobileAccount.id, {
        title: notif.title,
        body: notif.body,
        channelId: 'nfsg_messages',
        highPriority: true,
        data: { type: 'ACTIVITY_UPDATE', bookingId: updated.id },
      });
    }

    if (existing.farmer.mobileAccount?.id) {
      const fNotif = await this.prisma.mobileNotification.create({
        data: {
          accountId: existing.farmer.mobileAccount.id,
          type: 'VISIT_BOOKING',
          title: `Farm Activity Completed: ${existing.activityName}`,
          body: `Your farm activity "${existing.activityName}" has been reviewed and approved by ${coord.fullName}.`,
          data: { bookingId: updated.id, status: 'COMPLETED' },
        },
      });
      this.messaging.emitNotificationToAccount(existing.farmer.mobileAccount.id, fNotif);
    }

    return formatActivityBooking(updated);
  }
}
