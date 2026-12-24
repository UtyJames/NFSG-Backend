import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { MailService } from '../mail/mail.service';
import { RegistrationsFilterDto, UpdateStatusDto } from './dto/admin.dto';
import { RegistrationStatus } from '@prisma/client';
import { generateId, generateVerificationCode } from '../common/utils/id.util';

type RegistrationType = 'farmer' | 'supplier' | 'distributor' | 'lga-coordinator' | 'ward-agent' | 'agro-dealer' | 'off-taker';

@Injectable()
export class AdminService {
  constructor(
    private prisma: PrismaService,
    private mail: MailService,
  ) {}

  // ------- Dashboard Metrics -----------------------------------------------

  async getDashboardStats() {
    // Nigeria (WAT = UTC+1) midnight boundary for "New Today"
    const WAT_OFFSET_MS = 60 * 60 * 1000;
    const nowWat = new Date(Date.now() + WAT_OFFSET_MS);
    const startOfToday = new Date(
      Date.UTC(nowWat.getUTCFullYear(), nowWat.getUTCMonth(), nowWat.getUTCDate()) - WAT_OFFSET_MS,
    );
    const last24h = new Date(Date.now() - 24 * 60 * 60 * 1000);

    const [
      farmers,
      awaitingDistributionFarmers,
      uploadedFarmers,
      suppliers,
      distributors,
      lgaCoordinators,
      wardAgents,
      agroDealers,
      offTakers,
      pendingProducts,
      openProcurement,
      // Today counts per role
      todayFarmers,
      todaySuppliers,
      todayDistributors,
      todayLgaCoords,
      todayWardAgents,
      todayAgroDealers,
      todayOffTakers,
      // Last 24h counts per role
      live24Farmers,
      live24Suppliers,
      live24Distributors,
      live24LgaCoords,
      live24WardAgents,
      live24AgroDealers,
      live24OffTakers,
      // Latest live signups across all 7 roles
      recentFarmers,
      recentSuppliers,
      recentDistributors,
      recentLgaCoords,
      recentWardAgents,
      recentAgroDealers,
      recentOffTakers,
      mobileAccountsCount,
    ] = await Promise.all([
      this.prisma.farmer.groupBy({ by: ['status'], _count: { _all: true } }),
      this.prisma.farmer.count({ where: { category: 'AWAITING_DISTRIBUTION' } }),
      this.prisma.farmer.count({ where: { category: 'UPLOADED' } }),
      this.prisma.supplier.groupBy({ by: ['status'], _count: { _all: true } }),
      this.prisma.distributor.groupBy({ by: ['status'], _count: { _all: true } }),
      this.prisma.lgaCoordinator.groupBy({ by: ['status'], _count: { _all: true } }),
      this.prisma.wardAgent.groupBy({ by: ['status'], _count: { _all: true } }),
      this.prisma.agroDealer.groupBy({ by: ['status'], _count: { _all: true } }),
      this.prisma.offTaker.groupBy({ by: ['status'], _count: { _all: true } }),
      this.prisma.supplierProduct.count({ where: { status: 'PENDING' } }),
      this.prisma.procurementRequest.count({ where: { status: { in: ['SUBMITTED', 'UNDER_REVIEW'] } } }),
      // Today
      this.prisma.farmer.count({ where: { createdAt: { gte: startOfToday } } }),
      this.prisma.supplier.count({ where: { createdAt: { gte: startOfToday } } }),
      this.prisma.distributor.count({ where: { createdAt: { gte: startOfToday } } }),
      this.prisma.lgaCoordinator.count({ where: { createdAt: { gte: startOfToday } } }),
      this.prisma.wardAgent.count({ where: { createdAt: { gte: startOfToday } } }),
      this.prisma.agroDealer.count({ where: { createdAt: { gte: startOfToday } } }),
      this.prisma.offTaker.count({ where: { createdAt: { gte: startOfToday } } }),
      // Last 24h
      this.prisma.farmer.count({ where: { createdAt: { gte: last24h } } }),
      this.prisma.supplier.count({ where: { createdAt: { gte: last24h } } }),
      this.prisma.distributor.count({ where: { createdAt: { gte: last24h } } }),
      this.prisma.lgaCoordinator.count({ where: { createdAt: { gte: last24h } } }),
      this.prisma.wardAgent.count({ where: { createdAt: { gte: last24h } } }),
      this.prisma.agroDealer.count({ where: { createdAt: { gte: last24h } } }),
      this.prisma.offTaker.count({ where: { createdAt: { gte: last24h } } }),
      // Latest signups
      this.prisma.farmer.findMany({
        take: 6,
        orderBy: { createdAt: 'desc' },
        select: { id: true, fullName: true, memberId: true, state: true, lga: true, status: true, createdAt: true, mobileAccount: { select: { avatarUrl: true } } },
      }),
      this.prisma.supplier.findMany({
        take: 4,
        orderBy: { createdAt: 'desc' },
        select: { id: true, companyName: true, repName: true, supplierId: true, state: true, lga: true, status: true, createdAt: true, mobileAccount: { select: { avatarUrl: true } } },
      }),
      this.prisma.distributor.findMany({
        take: 4,
        orderBy: { createdAt: 'desc' },
        select: { id: true, companyName: true, name: true, distributorId: true, state: true, lgaCovered: true, status: true, createdAt: true, mobileAccount: { select: { avatarUrl: true } } },
      }),
      this.prisma.lgaCoordinator.findMany({
        take: 4,
        orderBy: { createdAt: 'desc' },
        select: { id: true, fullName: true, coordinatorId: true, state: true, lgaJurisdiction: true, status: true, createdAt: true, mobileAccount: { select: { avatarUrl: true } } },
      }),
      this.prisma.wardAgent.findMany({
        take: 4,
        orderBy: { createdAt: 'desc' },
        select: { id: true, fullName: true, agentId: true, state: true, lgaJurisdiction: true, ward: true, status: true, createdAt: true, mobileAccount: { select: { avatarUrl: true } } },
      }),
      this.prisma.agroDealer.findMany({
        take: 4,
        orderBy: { createdAt: 'desc' },
        select: { id: true, businessName: true, ownerName: true, agroDealerId: true, state: true, lga: true, status: true, createdAt: true, mobileAccount: { select: { avatarUrl: true } } },
      }),
      this.prisma.offTaker.findMany({
        take: 4,
        orderBy: { createdAt: 'desc' },
        select: { id: true, companyName: true, contactName: true, offTakerId: true, state: true, lga: true, status: true, createdAt: true, logoUrl: true, mobileAccount: { select: { avatarUrl: true } } },
      }),
      this.prisma.mobileAccount.count(),
    ]);

    const toMap = (groups: { status: RegistrationStatus; _count: { _all: number } }[]) => ({
      total: groups.reduce((s, g) => s + g._count._all, 0),
      pending: groups.find(g => g.status === 'PENDING')?._count._all || 0,
      approved: groups.find(g => g.status === 'APPROVED')?._count._all || 0,
      declined: groups.find(g => g.status === 'DECLINED')?._count._all || 0,
      infoRequested: groups.find(g => g.status === 'INFO_REQUESTED')?._count._all || 0,
    });

    const todayByRole = {
      farmers: todayFarmers,
      wardAgents: todayWardAgents,
      lgaCoordinators: todayLgaCoords,
      suppliers: todaySuppliers,
      distributors: todayDistributors,
      agroDealers: todayAgroDealers,
      offTakers: todayOffTakers,
    };
    const todayTotal = Object.values(todayByRole).reduce((s, n) => s + n, 0);

    const live24hByRole = {
      farmers: live24Farmers,
      wardAgents: live24WardAgents,
      lgaCoordinators: live24LgaCoords,
      suppliers: live24Suppliers,
      distributors: live24Distributors,
      agroDealers: live24AgroDealers,
      offTakers: live24OffTakers,
    };
    const live24hTotal = Object.values(live24hByRole).reduce((s, n) => s + n, 0);

    const liveFeed = [
      ...recentFarmers.map((r) => ({
        id: r.id,
        type: 'farmer',
        name: r.fullName,
        sub: r.memberId,
        state: r.state,
        lga: r.lga,
        status: r.status,
        avatarUrl: r.mobileAccount?.avatarUrl || null,
        createdAt: r.createdAt,
      })),
      ...recentWardAgents.map((r) => ({
        id: r.id,
        type: 'ward-agent',
        name: r.fullName,
        sub: r.agentId,
        state: r.state,
        lga: r.lgaJurisdiction || r.ward,
        status: r.status,
        avatarUrl: r.mobileAccount?.avatarUrl || null,
        createdAt: r.createdAt,
      })),
      ...recentLgaCoords.map((r) => ({
        id: r.id,
        type: 'lga-coordinator',
        name: r.fullName,
        sub: r.coordinatorId,
        state: r.state,
        lga: r.lgaJurisdiction,
        status: r.status,
        avatarUrl: r.mobileAccount?.avatarUrl || null,
        createdAt: r.createdAt,
      })),
      ...recentSuppliers.map((r) => ({
        id: r.id,
        type: 'supplier',
        name: r.companyName || r.repName,
        sub: r.supplierId,
        state: r.state,
        lga: r.lga,
        status: r.status,
        avatarUrl: r.mobileAccount?.avatarUrl || null,
        createdAt: r.createdAt,
      })),
      ...recentDistributors.map((r) => ({
        id: r.id,
        type: 'distributor',
        name: r.companyName || r.name,
        sub: r.distributorId,
        state: r.state,
        lga: r.lgaCovered,
        status: r.status,
        avatarUrl: r.mobileAccount?.avatarUrl || null,
        createdAt: r.createdAt,
      })),
      ...recentAgroDealers.map((r) => ({
        id: r.id,
        type: 'agro-dealer',
        name: r.businessName || r.ownerName,
        sub: r.agroDealerId,
        state: r.state,
        lga: r.lga,
        status: r.status,
        avatarUrl: r.mobileAccount?.avatarUrl || null,
        createdAt: r.createdAt,
      })),
      ...recentOffTakers.map((r) => ({
        id: r.id,
        type: 'off-taker',
        name: r.companyName || r.contactName,
        sub: r.offTakerId,
        state: r.state,
        lga: r.lga,
        status: r.status,
        avatarUrl: r.logoUrl || r.mobileAccount?.avatarUrl || null,
        createdAt: r.createdAt,
      })),
    ]
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
      .slice(0, 8);

    return {
      farmers: {
        ...toMap(farmers),
        awaitingDistribution: awaitingDistributionFarmers,
        uploaded: uploadedFarmers,
      },
      suppliers: toMap(suppliers),
      distributors: toMap(distributors),
      lgaCoordinators: toMap(lgaCoordinators),
      wardAgents: toMap(wardAgents),
      agroDealers: toMap(agroDealers),
      offTakers: toMap(offTakers),
      pendingProducts,
      openProcurement,
      todayRegistrations: {
        total: todayTotal,
        since: startOfToday.toISOString(),
        byRole: todayByRole,
      },
      liveRegistrations: {
        last24hTotal: live24hTotal,
        byRole: live24hByRole,
        recent: liveFeed,
      },
      appDownloads: {
        total: null,
        mobileAccounts: mobileAccountsCount,
        tracked: false,
      },
    };
  }

  // ------- List All Registrations (paginated + filtered) -------------------

  async listRegistrations(filter: RegistrationsFilterDto) {
    const page = filter.page ?? 1;
    const limit = Math.min(filter.limit ?? 20, 100);
    const skip = (page - 1) * limit;

    const types: RegistrationType[] = filter.type
      ? [filter.type]
      : ['farmer', 'supplier', 'distributor', 'lga-coordinator', 'ward-agent', 'agro-dealer', 'off-taker'];

    if (types.length === 1) {
      const [total, rows] = await Promise.all([
        this.countType(types[0], filter),
        this.queryType(types[0], filter, skip, limit),
      ]);
      return {
        data: rows.map((r) => ({ ...r, _type: types[0] })),
        page,
        limit,
        total,
      };
    }

    // For multi-table "All types" view, fetch the top (skip + limit) rows per table
    // (capped for performance) so merge-sorting and slicing [skip, skip + limit) never drops smaller tables.
    const windowSize = Math.min(skip + limit, 500);
    const [countResults, pagedResults] = await Promise.all([
      Promise.all(types.map(type => this.countType(type, filter))),
      Promise.all(types.map(type => this.queryType(type, filter, 0, windowSize))),
    ]);

    const total = countResults.reduce((s, c) => s + c, 0);

    const results: unknown[] = [];
    for (let i = 0; i < types.length; i++) {
      results.push(...pagedResults[i].map(r => ({ ...r, _type: types[i] })));
    }

    results.sort((a: any, b: any) =>
      new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
    );

    return {
      data: results.slice(skip, skip + limit),
      page,
      limit,
      total,
    };
  }

  private async countType(type: RegistrationType, filter: RegistrationsFilterDto): Promise<number> {
    const where: Record<string, unknown> = {};
    if (filter.status) where.status = filter.status;

    switch (type) {
      case 'farmer': {
        if (filter.state) where.state = { equals: filter.state, mode: "insensitive" };
        if (filter.lga) where.lga = { equals: filter.lga, mode: "insensitive" };
        if (filter.search) {
          where.OR = [
            { fullName: { contains: filter.search, mode: "insensitive" } },
            { memberId: { contains: filter.search, mode: "insensitive" } },
            { phoneNumber: { contains: filter.search } },
          ];
        }
        return this.prisma.farmer.count({ where });
      }
      case 'supplier': {
        const supplierAnd: Record<string, unknown>[] = [];
        if (filter.state) {
          supplierAnd.push({
            OR: [
              { state: { equals: filter.state, mode: 'insensitive' } },
              { address: { contains: filter.state, mode: 'insensitive' } },
            ],
          });
        }
        if (filter.lga) {
          supplierAnd.push({
            OR: [
              { lga: { equals: filter.lga, mode: 'insensitive' } },
              { address: { contains: filter.lga, mode: 'insensitive' } },
            ],
          });
        }
        if (filter.search) {
          supplierAnd.push({
            OR: [
              { repName: { contains: filter.search, mode: 'insensitive' } },
              { companyName: { contains: filter.search, mode: 'insensitive' } },
              { supplierId: { contains: filter.search, mode: 'insensitive' } },
              { phoneNumber: { contains: filter.search } },
            ],
          });
        }
        if (supplierAnd.length) where.AND = supplierAnd;
        return this.prisma.supplier.count({ where });
      }
      case 'distributor': {
        if (filter.state) where.state = { equals: filter.state, mode: "insensitive" };
        if (filter.lga) where.lgaCovered = { contains: filter.lga, mode: "insensitive" };
        if (filter.search) {
          where.OR = [
            { name: { contains: filter.search, mode: "insensitive" } },
            { companyName: { contains: filter.search, mode: "insensitive" } },
            { distributorId: { contains: filter.search, mode: "insensitive" } },
            { phoneNumber: { contains: filter.search } },
          ];
        }
        return this.prisma.distributor.count({ where });
      }
      case 'lga-coordinator': {
        if (filter.state) where.state = { equals: filter.state, mode: "insensitive" };
        if (filter.lga) where.lgaJurisdiction = { equals: filter.lga, mode: "insensitive" };
        if (filter.search) {
          where.OR = [
            { fullName: { contains: filter.search, mode: "insensitive" } },
            { coordinatorId: { contains: filter.search, mode: "insensitive" } },
            { phoneNumber: { contains: filter.search } },
            { nin: { contains: filter.search } },
          ];
        }
        return this.prisma.lgaCoordinator.count({ where });
      }
      case 'ward-agent': {
        if (filter.state) where.state = { equals: filter.state, mode: "insensitive" };
        if (filter.lga) where.lgaJurisdiction = { equals: filter.lga, mode: "insensitive" };
        if (filter.search) {
          where.OR = [
            { fullName: { contains: filter.search, mode: "insensitive" } },
            { agentId: { contains: filter.search, mode: "insensitive" } },
            { phoneNumber: { contains: filter.search } },
            { nin: { contains: filter.search } },
          ];
        }
        return this.prisma.wardAgent.count({ where });
      }
      case 'agro-dealer': {
        if (filter.state) where.state = { equals: filter.state, mode: 'insensitive' };
        if (filter.lga) where.lga = { equals: filter.lga, mode: 'insensitive' };
        if (filter.search) {
          where.OR = [
            { businessName: { contains: filter.search, mode: 'insensitive' } },
            { ownerName: { contains: filter.search, mode: 'insensitive' } },
            { agroDealerId: { contains: filter.search, mode: 'insensitive' } },
            { phoneNumber: { contains: filter.search } },
          ];
        }
        return this.prisma.agroDealer.count({ where });
      }
      case 'off-taker': {
        if (filter.state) where.state = { equals: filter.state, mode: 'insensitive' };
        if (filter.lga) where.lga = { equals: filter.lga, mode: 'insensitive' };
        if (filter.search) {
          where.OR = [
            { companyName: { contains: filter.search, mode: 'insensitive' } },
            { contactName: { contains: filter.search, mode: 'insensitive' } },
            { offTakerId: { contains: filter.search, mode: 'insensitive' } },
            { phoneNumber: { contains: filter.search } },
            { officialEmail: { contains: filter.search, mode: 'insensitive' } },
            { cacNumber: { contains: filter.search, mode: 'insensitive' } },
          ];
        }
        return this.prisma.offTaker.count({ where });
      }
      default:
        return 0;
    }
  }

  private async queryType(
    type: RegistrationType,
    filter: RegistrationsFilterDto,
    skip: number,
    take: number,
  ) {
    const where: Record<string, unknown> = {};
    if (filter.status) where.status = filter.status;

    switch (type) {
      case 'farmer': {
        if (filter.state) where.state = { equals: filter.state, mode: 'insensitive' };
        if (filter.lga) where.lga = { equals: filter.lga, mode: 'insensitive' };
        if (filter.search) {
          where.OR = [
            { fullName: { contains: filter.search, mode: 'insensitive' } },
            { memberId: { contains: filter.search, mode: 'insensitive' } },
            { phoneNumber: { contains: filter.search } },
          ];
        }
        return this.prisma.farmer.findMany({
          where,
          skip,
          take,
          orderBy: { createdAt: 'desc' },
          include: {
            mobileAccount: { select: { avatarUrl: true, status: true } },
            _count: { select: { farms: true, visitBookings: true } },
          },
        });
      }
      case 'supplier': {
        const supplierAnd: Record<string, unknown>[] = [];
        if (filter.state) {
          supplierAnd.push({
            OR: [
              { state: { equals: filter.state, mode: 'insensitive' } },
              { address: { contains: filter.state, mode: 'insensitive' } },
            ],
          });
        }
        if (filter.lga) {
          supplierAnd.push({
            OR: [
              { lga: { equals: filter.lga, mode: 'insensitive' } },
              { address: { contains: filter.lga, mode: 'insensitive' } },
            ],
          });
        }
        if (filter.search) {
          supplierAnd.push({
            OR: [
              { repName: { contains: filter.search, mode: 'insensitive' } },
              { companyName: { contains: filter.search, mode: 'insensitive' } },
              { supplierId: { contains: filter.search, mode: 'insensitive' } },
              { phoneNumber: { contains: filter.search } },
            ],
          });
        }
        if (supplierAnd.length) where.AND = supplierAnd;
        return this.prisma.supplier.findMany({
          where,
          skip,
          take,
          orderBy: { createdAt: 'desc' },
          include: {
            mobileAccount: { select: { avatarUrl: true, status: true } },
            _count: { select: { products: true } },
          },
        });
      }
      case 'distributor': {
        if (filter.state) where.state = { equals: filter.state, mode: 'insensitive' };
        if (filter.lga) where.lgaCovered = { contains: filter.lga, mode: 'insensitive' };
        if (filter.search) {
          where.OR = [
            { name: { contains: filter.search, mode: 'insensitive' } },
            { companyName: { contains: filter.search, mode: 'insensitive' } },
            { distributorId: { contains: filter.search, mode: 'insensitive' } },
            { phoneNumber: { contains: filter.search } },
          ];
        }
        return this.prisma.distributor.findMany({
          where,
          skip,
          take,
          orderBy: { createdAt: 'desc' },
          include: {
            mobileAccount: { select: { avatarUrl: true, status: true } },
          },
        });
      }
      case 'lga-coordinator': {
        if (filter.state) where.state = { equals: filter.state, mode: 'insensitive' };
        if (filter.lga) where.lgaJurisdiction = { equals: filter.lga, mode: 'insensitive' };
        if (filter.search) {
          where.OR = [
            { fullName: { contains: filter.search, mode: 'insensitive' } },
            { coordinatorId: { contains: filter.search, mode: 'insensitive' } },
            { phoneNumber: { contains: filter.search } },
            { nin: { contains: filter.search } },
          ];
        }
        return this.prisma.lgaCoordinator.findMany({
          where,
          skip,
          take,
          orderBy: { createdAt: 'desc' },
          include: {
            mobileAccount: { select: { avatarUrl: true, status: true } },
            _count: { select: { visitAssignments: true } },
          },
        });
      }
      case 'ward-agent': {
        if (filter.state) where.state = { equals: filter.state, mode: 'insensitive' };
        if (filter.lga) where.lgaJurisdiction = { equals: filter.lga, mode: 'insensitive' };
        if (filter.search) {
          where.OR = [
            { fullName: { contains: filter.search, mode: 'insensitive' } },
            { agentId: { contains: filter.search, mode: 'insensitive' } },
            { phoneNumber: { contains: filter.search } },
            { nin: { contains: filter.search } },
          ];
        }
        return this.prisma.wardAgent.findMany({
          where,
          skip,
          take,
          orderBy: { createdAt: 'desc' },
          include: {
            mobileAccount: { select: { avatarUrl: true, status: true } },
            _count: { select: { mappedFarms: true, visitBookings: true, assignedFarmers: true } },
          },
        });
      }
      case 'agro-dealer': {
        if (filter.state) where.state = { equals: filter.state, mode: 'insensitive' };
        if (filter.lga) where.lga = { equals: filter.lga, mode: 'insensitive' };
        if (filter.search) {
          where.OR = [
            { businessName: { contains: filter.search, mode: 'insensitive' } },
            { ownerName: { contains: filter.search, mode: 'insensitive' } },
            { agroDealerId: { contains: filter.search, mode: 'insensitive' } },
            { phoneNumber: { contains: filter.search } },
          ];
        }
        return this.prisma.agroDealer.findMany({
          where,
          skip,
          take,
          orderBy: { createdAt: 'desc' },
          include: {
            mobileAccount: { select: { avatarUrl: true, status: true } },
          },
        });
      }
      case 'off-taker': {
        if (filter.state) where.state = { equals: filter.state, mode: 'insensitive' };
        if (filter.lga) where.lga = { equals: filter.lga, mode: 'insensitive' };
        if (filter.search) {
          where.OR = [
            { companyName: { contains: filter.search, mode: 'insensitive' } },
            { contactName: { contains: filter.search, mode: 'insensitive' } },
            { offTakerId: { contains: filter.search, mode: 'insensitive' } },
            { phoneNumber: { contains: filter.search } },
            { officialEmail: { contains: filter.search, mode: 'insensitive' } },
            { cacNumber: { contains: filter.search, mode: 'insensitive' } },
          ];
        }
        return this.prisma.offTaker.findMany({
          where,
          skip,
          take,
          orderBy: { createdAt: 'desc' },
          include: {
            warehouses: {
              select: { id: true, name: true, state: true, lga: true },
              orderBy: { createdAt: 'asc' },
            },
            commodityRequirements: {
              select: { id: true, commodity: true, requiredQuantity: true, unit: true, deliveryPeriod: true },
              orderBy: { createdAt: 'asc' },
            },
            mobileAccount: {
              select: { id: true, avatarUrl: true, status: true, onboardingCompletedAt: true, lastLoginAt: true },
            },
            _count: {
              select: {
                warehouses: true,
                commodityRequirements: true,
                procurementRequests: true,
              },
            },
          },
        });
      }
      default:
        return [];
    }
  }

  // ------- Single Registration Detail --------------------------------------

  async getRegistration(type: RegistrationType, id: string) {
    let record: any = null;
    const accountSelect = {
      id: true,
      avatarUrl: true,
      status: true,
      emailVerifiedAt: true,
      onboardingCompletedAt: true,
      phoneNumber: true,
      email: true,
      ninStatus: true,
      bvnStatus: true,
      bvnLast4: true,
      claimStatus: true,
      lastLoginAt: true,
    } as const;

    switch (type) {
      case 'farmer': {
        const farmer = await this.prisma.farmer.findUnique({
          where: { id },
          include: {
            mobileAccount: { select: accountSelect },
            farms: {
              orderBy: [{ isPrimary: 'desc' }, { updatedAt: 'desc' }],
              include: {
                mappedByAgent: {
                  select: { id: true, agentId: true, fullName: true, ward: true, lgaJurisdiction: true, state: true },
                },
                measurements: { orderBy: { createdAt: 'desc' }, take: 5 },
                visits: { orderBy: { visitedAt: 'desc' }, take: 10 },
              },
            },
            agentAssignment: {
              include: {
                wardAgent: {
                  select: {
                    id: true,
                    agentId: true,
                    fullName: true,
                    phoneNumber: true,
                    email: true,
                    ward: true,
                    lgaJurisdiction: true,
                    state: true,
                    status: true,
                    mobileAccount: { select: { avatarUrl: true } },
                  },
                },
              },
            },
            visitBookings: {
              orderBy: { scheduledDate: 'desc' },
              take: 30,
              include: {
                wardAgent: {
                  select: { id: true, agentId: true, fullName: true, phoneNumber: true, ward: true },
                },
                farm: { select: { id: true, name: true, commodity: true, status: true } },
              },
            },
          },
        });
        if (farmer) {
          const fieldVisits = await this.prisma.fieldVisit.findMany({
            where: { farmerId: id },
            orderBy: { visitedAt: 'desc' },
            take: 25,
            include: {
              farm: { select: { id: true, name: true, commodity: true } },
              measurement: { select: { id: true, areaSqm: true, perimeterM: true, source: true } },
            },
          });
          record = { ...farmer, fieldVisits };
        }
        break;
      }
      case 'supplier':
        record = await this.prisma.supplier.findUnique({
          where: { id },
          include: {
            mobileAccount: { select: accountSelect },
            products: { orderBy: { createdAt: 'desc' } },
          },
        });
        break;
      case 'distributor':
        record = await this.prisma.distributor.findUnique({
          where: { id },
          include: { mobileAccount: { select: accountSelect } },
        });
        break;
      case 'lga-coordinator': {
        const coord = await this.prisma.lgaCoordinator.findUnique({
          where: { id },
          include: {
            mobileAccount: { select: accountSelect },
            visitAssignments: {
              orderBy: { scheduledDate: 'desc' },
              take: 40,
              include: {
                wardAgent: { select: { id: true, agentId: true, fullName: true, ward: true, phoneNumber: true } },
                farmer: { select: { id: true, memberId: true, fullName: true, ward: true } },
                farm: { select: { id: true, name: true, commodity: true, status: true } },
              },
            },
          },
        });
        if (coord) {
          const stateMatch = { equals: coord.state, mode: 'insensitive' as const };
          const lgaMatch = { equals: coord.lgaJurisdiction, mode: 'insensitive' as const };
          const [
            totalFarmers,
            approvedFarmers,
            wardAgents,
            lgaFarms,
            lgaActivities,
          ] = await Promise.all([
            this.prisma.farmer.count({ where: { state: stateMatch, lga: lgaMatch } }),
            this.prisma.farmer.count({ where: { state: stateMatch, lga: lgaMatch, status: 'APPROVED' } }),
            this.prisma.wardAgent.findMany({
              where: { state: stateMatch, lgaJurisdiction: lgaMatch },
              orderBy: { createdAt: 'desc' },
              take: 60,
              include: {
                mobileAccount: { select: { avatarUrl: true, status: true } },
                _count: { select: { mappedFarms: true, visitBookings: true, assignedFarmers: true } },
              },
            }),
            this.prisma.farm.findMany({
              where: {
                OR: [
                  { state: stateMatch, lga: lgaMatch },
                  { farmer: { state: stateMatch, lga: lgaMatch } },
                ],
              },
              orderBy: { updatedAt: 'desc' },
              take: 50,
              include: {
                farmer: { select: { id: true, memberId: true, fullName: true, ward: true } },
                mappedByAgent: { select: { id: true, agentId: true, fullName: true } },
                measurements: { orderBy: { createdAt: 'desc' }, take: 2 },
              },
            }),
            this.prisma.visitBooking.findMany({
              where: {
                OR: [
                  { lgaCoordinatorId: id },
                  { wardAgent: { state: stateMatch, lgaJurisdiction: lgaMatch } },
                ],
              },
              orderBy: { scheduledDate: 'desc' },
              take: 40,
              include: {
                wardAgent: { select: { id: true, agentId: true, fullName: true, ward: true } },
                farmer: { select: { id: true, memberId: true, fullName: true, ward: true } },
                farm: { select: { id: true, name: true, commodity: true, status: true } },
              },
            }),
          ]);

          const verifiedFarms = lgaFarms.filter((f) => f.status === 'VERIFIED').length;
          const completedActivities = lgaActivities.filter((a) => a.status === 'COMPLETED').length;
          record = {
            ...coord,
            lgaStats: {
              totalFarmers,
              approvedFarmers,
              wardAgentsCount: wardAgents.length,
              approvedWardAgents: wardAgents.filter((w) => w.status === 'APPROVED').length,
              totalFarms: lgaFarms.length,
              verifiedFarms,
              totalActivities: lgaActivities.length,
              completedActivities,
            },
            wardAgents,
            lgaActivities,
            lgaMappedFarms: lgaFarms,
          };
        }
        break;
      }
      case 'ward-agent': {
        const agent = await this.prisma.wardAgent.findUnique({
          where: { id },
          include: {
            mobileAccount: { select: accountSelect },
            mappedFarms: {
              orderBy: { updatedAt: 'desc' },
              take: 50,
              include: {
                farmer: { select: { id: true, memberId: true, fullName: true, ward: true } },
                measurements: { orderBy: { createdAt: 'desc' }, take: 3 },
              },
            },
            visitBookings: {
              orderBy: { scheduledDate: 'desc' },
              take: 40,
              include: {
                farmer: { select: { id: true, memberId: true, fullName: true, ward: true, phoneNumber: true } },
                farm: { select: { id: true, name: true, commodity: true, status: true } },
                lgaCoordinator: { select: { id: true, coordinatorId: true, fullName: true } },
              },
            },
            assignedFarmers: {
              orderBy: { assignedAt: 'desc' },
              take: 40,
              include: {
                farmer: {
                  select: { id: true, memberId: true, fullName: true, phoneNumber: true, ward: true, commodity: true, status: true },
                },
              },
            },
          },
        });
        if (agent) {
          const [fieldVisits, agentMeasurements] = await Promise.all([
            this.prisma.fieldVisit.findMany({
              where: { wardAgentId: id },
              orderBy: { visitedAt: 'desc' },
              take: 30,
              include: {
                farm: { select: { id: true, name: true, commodity: true, status: true } },
                measurement: { select: { id: true, areaSqm: true, perimeterM: true } },
              },
            }),
            this.prisma.farmMeasurement.findMany({
              where: { wardAgentId: id },
              orderBy: { createdAt: 'desc' },
              take: 40,
              include: {
                farm: {
                  include: {
                    farmer: { select: { id: true, memberId: true, fullName: true, ward: true } },
                    measurements: { orderBy: { createdAt: 'desc' }, take: 2 },
                  },
                },
              },
            }),
          ]);
          const farmMap = new Map<string, any>();
          for (const f of agent.mappedFarms) farmMap.set(f.id, f);
          for (const m of agentMeasurements) {
            if (m.farm && !farmMap.has(m.farm.id)) farmMap.set(m.farm.id, m.farm);
          }
          record = {
            ...agent,
            mappedFarms: Array.from(farmMap.values()),
            fieldVisits,
          };
        }
        break;
      }
      case 'agro-dealer':
        record = await this.prisma.agroDealer.findUnique({
          where: { id },
          include: { mobileAccount: { select: accountSelect } },
        });
        break;
      case 'off-taker':
        record = await this.prisma.offTaker.findUnique({
          where: { id },
          include: {
            warehouses: { orderBy: { createdAt: 'asc' } },
            commodityRequirements: { orderBy: { createdAt: 'asc' } },
            procurementRequests: {
              include: { warehouse: { select: { id: true, name: true, lga: true, state: true } } },
              orderBy: { createdAt: 'desc' },
            },
            mobileAccount: { select: accountSelect },
          },
        });
        break;
      default:
        throw new BadRequestException('Invalid registration type');
    }

    if (!record) {
      throw new NotFoundException(`Registration of type ${type} with ID ${id} not found`);
    }

    return { ...(record as object), _type: type };
  }

  // ------- Independent Farmer Credential Verification (NIN / BVN / Email / Claim) ----------

  async reviewFarmerCredential(
    farmerId: string,
    body: { field: 'nin' | 'bvn' | 'email' | 'claim'; decision: 'VERIFIED' | 'REJECTED' | 'FAILED' | 'PENDING'; note?: string },
  ) {
    const field = body?.field;
    const rawDecision = body?.decision;
    if (!['nin', 'bvn', 'email', 'claim'].includes(field)) {
      throw new BadRequestException('Credential field must be "nin", "bvn", "email", or "claim"');
    }
    if (!['VERIFIED', 'REJECTED', 'FAILED', 'PENDING'].includes(rawDecision)) {
      throw new BadRequestException('Decision must be VERIFIED, REJECTED, FAILED, or PENDING');
    }
    const isRejected = rawDecision === 'REJECTED' || rawDecision === 'FAILED';
    const decision = isRejected ? 'REJECTED' : rawDecision;

    const farmer = await this.prisma.farmer.findUnique({
      where: { id: farmerId },
      include: {
        mobileAccount: {
          select: {
            id: true,
            ninStatus: true,
            bvnStatus: true,
            bvnLast4: true,
            claimStatus: true,
            status: true,
            avatarUrl: true,
            emailVerifiedAt: true,
            lastLoginAt: true,
          },
        },
      },
    });
    if (!farmer) throw new NotFoundException('Farmer not found');

    if (field === 'email') {
      if (!farmer.email && !farmer.mobileAccount?.id && decision === 'VERIFIED') {
        throw new BadRequestException('Cannot verify email because no email is on file for this farmer.');
      }
      const nextVerifiedAt = decision === 'VERIFIED' ? new Date() : null;
      await this.prisma.farmer.update({
        where: { id: farmer.id },
        data: { emailVerifiedAt: nextVerifiedAt },
      });
      let updatedAccount: any = null;
      if (farmer.mobileAccount) {
        updatedAccount = await this.prisma.mobileAccount.update({
          where: { id: farmer.mobileAccount.id },
          data: { emailVerifiedAt: nextVerifiedAt },
          select: {
            id: true,
            avatarUrl: true,
            status: true,
            emailVerifiedAt: true,
            onboardingCompletedAt: true,
            phoneNumber: true,
            email: true,
            ninStatus: true,
            bvnStatus: true,
            bvnLast4: true,
            claimStatus: true,
            lastLoginAt: true,
          },
        });
      }
      return {
        farmerId: farmer.id,
        field,
        decision,
        emailVerifiedAt: nextVerifiedAt,
        mobileAccount: updatedAccount,
      };
    }

    if (!farmer.mobileAccount) {
      throw new BadRequestException(
        'This farmer has not linked a mobile account yet; credential verification status is stored once they sign in on the app.',
      );
    }

    if (field === 'nin' && !farmer.nin && decision === 'VERIFIED') {
      throw new BadRequestException('Cannot approve NIN because no NIN has been submitted by this farmer.');
    }
    if (field === 'bvn' && !farmer.mobileAccount.bvnLast4 && decision === 'VERIFIED') {
      throw new BadRequestException('Cannot approve BVN because no BVN has been submitted by this farmer.');
    }

    const identityDecision = isRejected ? 'FAILED' : decision;
    const data: Record<string, any> =
      field === 'nin'
        ? { ninStatus: identityDecision }
        : field === 'bvn'
          ? { bvnStatus: identityDecision }
          : { claimStatus: decision === 'VERIFIED' ? 'VERIFIED' : isRejected ? 'NONE' : 'PENDING_ADMIN' };

    const updatedAccount = await this.prisma.mobileAccount.update({
      where: { id: farmer.mobileAccount.id },
      data,
      select: {
        id: true,
        avatarUrl: true,
        status: true,
        emailVerifiedAt: true,
        onboardingCompletedAt: true,
        phoneNumber: true,
        email: true,
        ninStatus: true,
        bvnStatus: true,
        bvnLast4: true,
        claimStatus: true,
        lastLoginAt: true,
      },
    });

    const label = field === 'claim' ? 'Account Claim' : field.toUpperCase();
    const noteText = body.note?.trim() ? ` ${body.note.trim()}` : '';
    const title =
      decision === 'VERIFIED'
        ? `${label} Verified`
        : decision === 'REJECTED'
          ? `${label} Needs Attention`
          : `${label} Under Review`;
    const notifBody =
      decision === 'VERIFIED'
        ? `Your ${label} has been approved by NFSG and locked on your profile.`
        : decision === 'REJECTED'
          ? `Your ${label} could not be verified. Please edit and resubmit it in Complete Profile.${noteText}`
          : `Your ${label} status was moved back to Pending Review.${noteText}`;

    await this.prisma.mobileNotification.create({
      data: {
        accountId: farmer.mobileAccount.id,
        title,
        body: notifBody,
        type: 'IDENTITY_REVIEW',
        data: { field, decision, note: body.note?.trim() || null },
      },
    });

    return {
      farmerId: farmer.id,
      field,
      decision,
      mobileAccount: updatedAccount,
    };
  }

  // ------- Update Registration Fields (Super Admin Edit) -------------------

  async updateRegistration(
    type: RegistrationType,
    id: string,
    data: Record<string, any>,
  ) {
    let updated: unknown;

    switch (type) {
      case 'farmer': {
        const {
          fullName,
          gender,
          dateOfBirth,
          phoneNumber,
          email,
          nin,
          vin,
          state,
          lga,
          ward,
          commodity,
          farmSize,
          groupLeaderName,
          leaderPhoneNumber,
          farmersAssociation,
        } = data;

        updated = await this.prisma.farmer.update({
          where: { id },
          data: {
            ...(fullName !== undefined ? { fullName } : {}),
            ...(gender !== undefined ? { gender } : {}),
            ...(dateOfBirth !== undefined ? { dateOfBirth } : {}),
            ...(phoneNumber !== undefined ? { phoneNumber } : {}),
            ...(email !== undefined ? { email } : {}),
            ...(nin !== undefined ? { nin } : {}),
            ...(vin !== undefined ? { vin } : {}),
            ...(state !== undefined ? { state } : {}),
            ...(lga !== undefined ? { lga } : {}),
            ...(ward !== undefined ? { ward } : {}),
            ...(commodity !== undefined ? { commodity } : {}),
            ...(farmSize !== undefined ? { farmSize } : {}),
            ...(groupLeaderName !== undefined ? { groupLeaderName } : {}),
            ...(leaderPhoneNumber !== undefined ? { leaderPhoneNumber } : {}),
            ...(farmersAssociation !== undefined ? { farmersAssociation } : {}),
          },
        });
        break;
      }
      case 'supplier': {
        const {
          repName,
          phoneNumber,
          email,
          nin,
          companyName,
          rcNumber,
          regulatoryBody,
          regulatoryBodyRegNumber,
          inputAvailable,
          taxNumber,
          address,
        } = data;

        updated = await this.prisma.supplier.update({
          where: { id },
          data: {
            ...(repName !== undefined ? { repName } : {}),
            ...(phoneNumber !== undefined ? { phoneNumber } : {}),
            ...(email !== undefined ? { email } : {}),
            ...(nin !== undefined ? { nin } : {}),
            ...(companyName !== undefined ? { companyName } : {}),
            ...(rcNumber !== undefined ? { rcNumber } : {}),
            ...(regulatoryBody !== undefined ? { regulatoryBody } : {}),
            ...(regulatoryBodyRegNumber !== undefined ? { regulatoryBodyRegNumber } : {}),
            ...(inputAvailable !== undefined ? { inputAvailable } : {}),
            ...(taxNumber !== undefined ? { taxNumber } : {}),
            ...(address !== undefined ? { address } : {}),
          },
        });
        break;
      }
      case 'distributor': {
        const {
          name,
          phoneNumber,
          email,
          storeAddress,
          state,
          lgaCovered,
          companyName,
          rcNumber,
        } = data;

        updated = await this.prisma.distributor.update({
          where: { id },
          data: {
            ...(name !== undefined ? { name } : {}),
            ...(phoneNumber !== undefined ? { phoneNumber } : {}),
            ...(email !== undefined ? { email } : {}),
            ...(storeAddress !== undefined ? { storeAddress } : {}),
            ...(state !== undefined ? { state } : {}),
            ...(lgaCovered !== undefined ? { lgaCovered } : {}),
            ...(companyName !== undefined ? { companyName } : {}),
            ...(rcNumber !== undefined ? { rcNumber } : {}),
          },
        });
        break;
      }
      case 'lga-coordinator': {
        const {
          fullName,
          phoneNumber,
          email,
          nin,
          appointmentSlipRef,
          state,
          lgaJurisdiction,
          vin,
          recommendedBy,
        } = data;

        updated = await this.prisma.lgaCoordinator.update({
          where: { id },
          data: {
            ...(fullName !== undefined ? { fullName } : {}),
            ...(phoneNumber !== undefined ? { phoneNumber } : {}),
            ...(email !== undefined ? { email } : {}),
            ...(nin !== undefined ? { nin } : {}),
            ...(appointmentSlipRef !== undefined ? { appointmentSlipRef } : {}),
            ...(state !== undefined ? { state } : {}),
            ...(lgaJurisdiction !== undefined ? { lgaJurisdiction } : {}),
            ...(vin !== undefined ? { vin } : {}),
            ...(recommendedBy !== undefined ? { recommendedBy } : {}),
          },
        });
        break;
      }
      case 'ward-agent': {
        const {
          fullName,
          phoneNumber,
          email,
          nin,
          appointmentSlipRef,
          state,
          lgaJurisdiction,
          ward,
          vin,
          recommendedBy,
        } = data;

        updated = await this.prisma.wardAgent.update({
          where: { id },
          data: {
            ...(fullName !== undefined ? { fullName } : {}),
            ...(phoneNumber !== undefined ? { phoneNumber } : {}),
            ...(email !== undefined ? { email } : {}),
            ...(nin !== undefined ? { nin } : {}),
            ...(appointmentSlipRef !== undefined ? { appointmentSlipRef } : {}),
            ...(state !== undefined ? { state } : {}),
            ...(lgaJurisdiction !== undefined ? { lgaJurisdiction } : {}),
            ...(ward !== undefined ? { ward } : {}),
            ...(vin !== undefined ? { vin } : {}),
            ...(recommendedBy !== undefined ? { recommendedBy } : {}),
          },
        });
        break;
      }
      case 'agro-dealer': {
        const {
          businessName,
          businessType,
          cacNumber,
          ownerName,
          phoneNumber,
          email,
          businessAddress,
          state,
          lga,
          description,
          productCategories,
        } = data;

        updated = await this.prisma.agroDealer.update({
          where: { id },
          data: {
            ...(businessName !== undefined ? { businessName } : {}),
            ...(businessType !== undefined ? { businessType } : {}),
            ...(cacNumber !== undefined ? { cacNumber } : {}),
            ...(ownerName !== undefined ? { ownerName } : {}),
            ...(phoneNumber !== undefined ? { phoneNumber } : {}),
            ...(email !== undefined ? { email } : {}),
            ...(businessAddress !== undefined ? { businessAddress } : {}),
            ...(state !== undefined ? { state } : {}),
            ...(lga !== undefined ? { lga } : {}),
            ...(description !== undefined ? { description } : {}),
            ...(Array.isArray(productCategories) ? { productCategories } : {}),
          },
        });
        break;
      }
      case 'off-taker': {
        const {
          companyName,
          companyType,
          cacNumber,
          contactName,
          contactRole,
          officialEmail,
          phoneNumber,
          companyAddress,
          state,
          lga,
          description,
        } = data;

        updated = await this.prisma.offTaker.update({
          where: { id },
          data: {
            ...(companyName !== undefined ? { companyName } : {}),
            ...(companyType !== undefined ? { companyType } : {}),
            ...(cacNumber !== undefined ? { cacNumber } : {}),
            ...(contactName !== undefined ? { contactName } : {}),
            ...(contactRole !== undefined ? { contactRole } : {}),
            ...(officialEmail !== undefined ? { officialEmail } : {}),
            ...(phoneNumber !== undefined ? { phoneNumber } : {}),
            ...(companyAddress !== undefined ? { companyAddress } : {}),
            ...(state !== undefined ? { state } : {}),
            ...(lga !== undefined ? { lga } : {}),
            ...(description !== undefined ? { description } : {}),
          },
          include: {
            warehouses: { orderBy: { createdAt: 'asc' } },
            commodityRequirements: { orderBy: { createdAt: 'asc' } },
            procurementRequests: {
              include: { warehouse: { select: { id: true, name: true, lga: true, state: true } } },
              orderBy: { createdAt: 'desc' },
            },
            mobileAccount: {
              select: {
                id: true,
                status: true,
                onboardingCompletedAt: true,
                phoneNumber: true,
                email: true,
                lastLoginAt: true,
              },
            },
          },
        });
        break;
      }
      default:
        throw new BadRequestException('Invalid registration type');
    }
    return { ...(updated as object), _type: type };
  }

  // ------- Update Registration Status --------------------------------------

  async updateStatus(type: RegistrationType, id: string, dto: UpdateStatusDto) {
    const updateData = { status: dto.status, adminNote: dto.note ?? null };
    const partnerUpdateData =
      dto.status === 'APPROVED' ? { ...updateData, isDraft: false } : updateData;
    let updated: any;
    let mailPayload: {
      email?: string | null;
      name: string;
      registrationId: string;
      registrationType: string;
    } | null = null;
    let linkedAccountWhere: Record<string, string> | null = null;

    switch (type) {
      case 'farmer':
        updated = await this.prisma.farmer.update({ where: { id }, data: updateData });
        mailPayload = {
          email: updated.email,
          name: updated.fullName,
          registrationId: updated.memberId,
          registrationType: 'Farmer',
        };
        linkedAccountWhere = { farmerId: id };
        break;

      case 'supplier':
        updated = await this.prisma.supplier.update({ where: { id }, data: partnerUpdateData });
        mailPayload = {
          email: updated.email,
          name: updated.repName,
          registrationId: updated.supplierId,
          registrationType: 'Supplier',
        };
        linkedAccountWhere = { supplierId: id };
        break;

      case 'distributor':
        updated = await this.prisma.distributor.update({ where: { id }, data: updateData });
        mailPayload = {
          email: updated.email,
          name: updated.name,
          registrationId: updated.distributorId,
          registrationType: 'Distributor',
        };
        linkedAccountWhere = { distributorId: id };
        break;

      case 'lga-coordinator':
        updated = await this.prisma.lgaCoordinator.update({ where: { id }, data: updateData });
        mailPayload = {
          email: updated.email,
          name: updated.fullName,
          registrationId: updated.coordinatorId,
          registrationType: 'LGA Coordinator',
        };
        linkedAccountWhere = { lgaCoordinatorId: id };
        break;

      case 'ward-agent':
        updated = await this.prisma.wardAgent.update({ where: { id }, data: updateData });
        mailPayload = {
          email: updated.email,
          name: updated.fullName,
          registrationId: updated.agentId,
          registrationType: 'Ward Agent',
        };
        linkedAccountWhere = { wardAgentId: id };
        break;

      case 'agro-dealer':
        updated = await this.prisma.agroDealer.update({ where: { id }, data: partnerUpdateData });
        mailPayload = {
          email: updated.email,
          name: updated.ownerName,
          registrationId: updated.agroDealerId,
          registrationType: 'Agro-Dealer',
        };
        linkedAccountWhere = { agroDealerId: id };
        break;

      case 'off-taker':
        updated = await this.prisma.offTaker.update({
          where: { id },
          data: partnerUpdateData,
          include: {
            warehouses: { orderBy: { createdAt: 'asc' } },
            commodityRequirements: { orderBy: { createdAt: 'asc' } },
            procurementRequests: {
              include: { warehouse: { select: { id: true, name: true, lga: true, state: true } } },
              orderBy: { createdAt: 'desc' },
            },
            mobileAccount: {
              select: {
                id: true,
                status: true,
                onboardingCompletedAt: true,
                phoneNumber: true,
                email: true,
                lastLoginAt: true,
              },
            },
          },
        });
        mailPayload = {
          email: updated.officialEmail,
          name: updated.contactName,
          registrationId: updated.offTakerId,
          registrationType: 'Off-Taker',
        };
        linkedAccountWhere = { offTakerId: id };
        break;

      default:
        throw new BadRequestException('Invalid registration type');
    }

    // Sync linked MobileAccount status immediately and notify in-app
    let approvedAccountAvatarUrl: string | null = null;
    if (linkedAccountWhere && (dto.status === 'APPROVED' || dto.status === 'DECLINED' || dto.status === 'INFO_REQUESTED')) {
      try {
        const linkedAccount = await this.prisma.mobileAccount.findFirst({
          where: linkedAccountWhere,
          select: { id: true, status: true, avatarUrl: true },
        });
        approvedAccountAvatarUrl = linkedAccount?.avatarUrl ?? null;
        if (linkedAccount && linkedAccount.status !== 'DELETED' && linkedAccount.status !== 'SUSPENDED') {
          const nextMobileStatus = dto.status === 'APPROVED' ? 'ACTIVE' : 'PENDING_APPROVAL';
          await this.prisma.mobileAccount.update({
            where: { id: linkedAccount.id },
            data: { status: nextMobileStatus },
          });
          await this.prisma.mobileNotification.create({
            data: {
              accountId: linkedAccount.id,
              type: 'ACCOUNT_STATUS',
              title:
                dto.status === 'APPROVED'
                  ? `${mailPayload?.registrationType ?? 'Account'} Approved`
                  : dto.status === 'DECLINED'
                    ? `${mailPayload?.registrationType ?? 'Account'} Declined`
                    : 'Additional Information Requested',
              body:
                dto.status === 'APPROVED'
                  ? `Your ${mailPayload?.registrationType ?? 'NFSG'} registration (${mailPayload?.registrationId ?? ''}) has been approved. Full access is now enabled.`
                  : dto.note?.trim()
                    ? `Update on your ${mailPayload?.registrationType ?? 'NFSG'} registration: ${dto.note.trim()}`
                    : `Your ${mailPayload?.registrationType ?? 'NFSG'} registration status was updated to ${dto.status}.`,
              data: { type, id, status: dto.status },
            },
          });
        }
      } catch {
        // Non-blocking: registration status is already updated
      }
    }

    // Notify LGA Coordinators in the same State + LGA when a new Ward Agent is approved
    if (type === 'ward-agent' && dto.status === 'APPROVED' && updated?.state && updated?.lgaJurisdiction) {
      try {
        const cleanLga = String(updated.lgaJurisdiction).trim();
        const strippedLga = cleanLga.replace(/\s+lga$/i, '').trim();
        const lgaVariants = [...new Set([cleanLga, strippedLga, `${strippedLga} LGA`].filter(Boolean))];
        const coordinators = await this.prisma.lgaCoordinator.findMany({
          where: {
            state: { equals: String(updated.state).trim(), mode: 'insensitive' },
            OR: lgaVariants.map((v) => ({
              lgaJurisdiction: { equals: v, mode: 'insensitive' },
            })),
            mobileAccount: { isNot: null },
          },
          include: {
            mobileAccount: { select: { id: true, status: true } },
          },
        });

        for (const coord of coordinators) {
          if (!coord.mobileAccount?.id || coord.mobileAccount.status === 'DELETED') continue;
          await this.prisma.mobileNotification.create({
            data: {
              accountId: coord.mobileAccount.id,
              type: 'WARD_AGENT_APPROVED',
              title: 'New Ward Agent Joined Your LGA!',
              body: `${updated.fullName}${updated.ward ? ` (${updated.ward} Ward)` : ''} has been approved and added to your LGA team. Say hello or assign their first farm activity!`,
              data: {
                type: 'WARD_AGENT_APPROVED',
                wardAgentId: updated.id,
                agentId: updated.agentId,
                fullName: updated.fullName,
                ward: updated.ward || '',
                lga: updated.lgaJurisdiction,
                state: updated.state,
                phoneNumber: updated.phoneNumber || '',
                email: updated.email || '',
                avatarUrl: approvedAccountAvatarUrl,
                joinedAt: updated.createdAt ? new Date(updated.createdAt).toISOString() : new Date().toISOString(),
              },
            },
          });
        }
      } catch {
        // Non-blocking: ward agent approval already succeeded
      }
    }

    // Send status email without failing the approval if mail transport is unavailable
    if (mailPayload?.email && (dto.status === 'APPROVED' || dto.status === 'DECLINED')) {
      try {
        await this.mail.sendStatusUpdate({
          email: mailPayload.email,
          name: mailPayload.name,
          registrationId: mailPayload.registrationId,
          registrationType: mailPayload.registrationType,
          status: dto.status,
          note: dto.note,
        });
      } catch {
        // Non-blocking: registration status update succeeded
      }
    }

    return { ...updated, _type: type };
  }

  async listSupplierProducts(filter: { status?: string; supplierId?: string; search?: string }) {
    const where: Record<string, any> = {};
    if (filter.status) where.status = filter.status;
    if (filter.supplierId) where.supplierId = filter.supplierId;
    if (filter.search) {
      where.OR = [
        { name: { contains: filter.search, mode: 'insensitive' } },
        { category: { contains: filter.search, mode: 'insensitive' } },
        { nafdacNumber: { contains: filter.search, mode: 'insensitive' } },
      ];
    }
    const products = await this.prisma.supplierProduct.findMany({
      where,
      include: {
        supplier: {
          select: { id: true, supplierId: true, companyName: true, repName: true, status: true },
        },
      },
      orderBy: { createdAt: 'desc' },
    });
    return { products };
  }

  async updateSupplierProductStatus(id: string, status: RegistrationStatus, note?: string) {
    const product = await this.prisma.supplierProduct.update({
      where: { id },
      data: {
        status,
        adminNote: note ?? null,
        reviewedAt: new Date(),
      },
      include: {
        supplier: { select: { id: true, supplierId: true, companyName: true, repName: true, status: true } },
      },
    });
    return { product };
  }

  async listProcurementRequests(filter: { status?: string; search?: string }) {
    const where: Record<string, any> = {};
    if (filter.status) where.status = filter.status;
    if (filter.search) {
      where.OR = [
        { requestCode: { contains: filter.search, mode: 'insensitive' } },
        { commodity: { contains: filter.search, mode: 'insensitive' } },
      ];
    }
    const requests = await this.prisma.procurementRequest.findMany({
      where,
      include: {
        offTaker: {
          select: { id: true, offTakerId: true, companyName: true, contactName: true, officialEmail: true, phoneNumber: true },
        },
        warehouse: true,
      },
      orderBy: { createdAt: 'desc' },
    });
    return { requests };
  }

  async updateProcurementRequestStatus(id: string, status: string, adminNote?: string) {
    const request = await this.prisma.procurementRequest.update({
      where: { id },
      data: {
        status,
        ...(adminNote !== undefined ? { adminNote } : {}),
      },
      include: {
        offTaker: {
          select: { id: true, offTakerId: true, companyName: true, contactName: true, officialEmail: true, phoneNumber: true },
        },
        warehouse: true,
      },
    });
    return { request };
  }

  async retryProcurementRequestEmail(id: string) {
    const existing = await this.prisma.procurementRequest.findUnique({
      where: { id },
      include: { offTaker: true },
    });
    if (!existing) throw new NotFoundException('Procurement request not found');
    const mailRes = await this.mail.sendProcurementRequestNotification({
      requestCode: existing.requestCode,
      offTakerId: existing.offTaker.offTakerId,
      companyName: existing.offTaker.companyName,
      contactName: existing.offTaker.contactName,
      officialEmail: existing.offTaker.officialEmail,
      phoneNumber: existing.offTaker.phoneNumber,
      commodity: existing.commodity,
      quantity: existing.quantity,
      unit: existing.unit,
      qualityRequirements: existing.qualityRequirements,
      variety: existing.variety,
      moistureContent: existing.moistureContent,
      deliveryAddress: existing.deliveryAddress,
      deliveryPeriod: existing.deliveryPeriod,
      notes: existing.notes,
    });
    const request = await this.prisma.procurementRequest.update({
      where: { id },
      data: mailRes.ok
        ? { emailSentAt: new Date(), emailError: null }
        : { emailError: mailRes.error || 'Email delivery failed' },
    });
    return { request, emailDelivered: mailRes.ok };
  }
  // ------- Chart Data -------------------------------------------------------

  private normalizeStateName(raw?: string | null): string | null {
    const clean = (raw || '').trim().replace(/\s+state$/i, '').trim();
    if (!clean || clean.toLowerCase() === 'n/a' || clean.toLowerCase() === 'unknown') return null;
    const low = clean.toLowerCase();
    if (low === 'fct' || low.includes('federal capital') || low === 'abuja' || low === 'fct abuja' || low === 'fct - abuja') {
      return 'FCT';
    }
    if (low === 'nassarawa' || low === 'nasarawa') return 'Nasarawa';
    if (low === 'akwa-ibom' || low === 'akwa ibom') return 'Akwa Ibom';
    if (low === 'cross-river' || low === 'cross river') return 'Cross River';
    return clean
      .split(/\s+/)
      .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
      .join(' ');
  }

  async getChartData() {
    const sixMonthsAgo = new Date();
    sixMonthsAgo.setMonth(sixMonthsAgo.getMonth() - 5);
    sixMonthsAgo.setDate(1);
    sixMonthsAgo.setHours(0, 0, 0, 0);

    const [
      farmersByState,
      suppliersByState,
      distributorsByState,
      lgaCoordinatorsByState,
      wardAgentsByState,
      agroDealersByState,
      offTakersByState,
      farmerStatuses,
      supplierStatuses,
      distributorStatuses,
      lgaStatuses,
      wardStatuses,
      agroDealerStatuses,
      offTakerStatuses,
      farmerMonthlyRaw,
      nonFarmerMonthlyRaw,
      totalFarms,
      verifiedFarms,
      verifiedHaAgg,
      totalActivities,
      completedActivities,
    ] = await Promise.all([
      this.prisma.farmer.groupBy({ by: ['state'], _count: { _all: true } }),
      this.prisma.supplier.groupBy({ by: ['state'], _count: { _all: true } }),
      this.prisma.distributor.groupBy({ by: ['state'], _count: { _all: true } }),
      this.prisma.lgaCoordinator.groupBy({ by: ['state'], _count: { _all: true } }),
      this.prisma.wardAgent.groupBy({ by: ['state'], _count: { _all: true } }),
      this.prisma.agroDealer.groupBy({ by: ['state'], _count: { _all: true } }),
      this.prisma.offTaker.groupBy({ by: ['state'], _count: { _all: true } }),
      this.prisma.farmer.groupBy({ by: ['status'], _count: { _all: true } }),
      this.prisma.supplier.groupBy({ by: ['status'], _count: { _all: true } }),
      this.prisma.distributor.groupBy({ by: ['status'], _count: { _all: true } }),
      this.prisma.lgaCoordinator.groupBy({ by: ['status'], _count: { _all: true } }),
      this.prisma.wardAgent.groupBy({ by: ['status'], _count: { _all: true } }),
      this.prisma.agroDealer.groupBy({ by: ['status'], _count: { _all: true } }),
      this.prisma.offTaker.groupBy({ by: ['status'], _count: { _all: true } }),
      this.prisma.$queryRaw<{ month: string; count: bigint }[]>`
        SELECT to_char(date_trunc('month', "createdAt"), 'YYYY-MM') AS month, COUNT(*)::bigint AS count
        FROM farmers
        WHERE "createdAt" >= ${sixMonthsAgo}
        GROUP BY 1 ORDER BY 1 ASC
      `,
      this.prisma.$queryRaw<{ month: string; count: bigint }[]>`
        SELECT month, SUM(cnt)::bigint AS count FROM (
          SELECT to_char(date_trunc('month', "createdAt"), 'YYYY-MM') AS month, COUNT(*)::bigint AS cnt FROM suppliers WHERE "createdAt" >= ${sixMonthsAgo} GROUP BY 1
          UNION ALL
          SELECT to_char(date_trunc('month', "createdAt"), 'YYYY-MM') AS month, COUNT(*)::bigint AS cnt FROM distributors WHERE "createdAt" >= ${sixMonthsAgo} GROUP BY 1
          UNION ALL
          SELECT to_char(date_trunc('month', "createdAt"), 'YYYY-MM') AS month, COUNT(*)::bigint AS cnt FROM lga_coordinators WHERE "createdAt" >= ${sixMonthsAgo} GROUP BY 1
          UNION ALL
          SELECT to_char(date_trunc('month', "createdAt"), 'YYYY-MM') AS month, COUNT(*)::bigint AS cnt FROM ward_agents WHERE "createdAt" >= ${sixMonthsAgo} GROUP BY 1
          UNION ALL
          SELECT to_char(date_trunc('month', "createdAt"), 'YYYY-MM') AS month, COUNT(*)::bigint AS cnt FROM agro_dealers WHERE "createdAt" >= ${sixMonthsAgo} GROUP BY 1
          UNION ALL
          SELECT to_char(date_trunc('month', "createdAt"), 'YYYY-MM') AS month, COUNT(*)::bigint AS cnt FROM off_takers WHERE "createdAt" >= ${sixMonthsAgo} GROUP BY 1
        ) t GROUP BY month ORDER BY month ASC
      `,
      this.prisma.farm.count(),
      this.prisma.farm.count({ where: { status: 'VERIFIED' } }),
      this.prisma.farm.aggregate({ where: { status: 'VERIFIED' }, _sum: { verifiedAreaHa: true } }),
      this.prisma.visitBooking.count(),
      this.prisma.visitBooking.count({ where: { status: 'COMPLETED' } }),
    ]);

    type StateAgg = {
      state: string;
      total: number;
      farmers: number;
      suppliers: number;
      distributors: number;
      lgaCoordinators: number;
      wardAgents: number;
      agroDealers: number;
      offTakers: number;
    };

    const stateMap = new Map<string, StateAgg>();
    const addRoleStates = (
      rows: { state: string | null; _count: { _all: number } }[],
      key: Exclude<keyof StateAgg, 'state' | 'total'>,
    ) => {
      for (const r of rows) {
        const st = this.normalizeStateName(r.state);
        if (!st) continue;
        const entry = stateMap.get(st) || {
          state: st,
          total: 0,
          farmers: 0,
          suppliers: 0,
          distributors: 0,
          lgaCoordinators: 0,
          wardAgents: 0,
          agroDealers: 0,
          offTakers: 0,
        };
        entry[key] += r._count._all;
        entry.total += r._count._all;
        stateMap.set(st, entry);
      }
    };

    addRoleStates(farmersByState, 'farmers');
    addRoleStates(suppliersByState, 'suppliers');
    addRoleStates(distributorsByState, 'distributors');
    addRoleStates(lgaCoordinatorsByState, 'lgaCoordinators');
    addRoleStates(wardAgentsByState, 'wardAgents');
    addRoleStates(agroDealersByState, 'agroDealers');
    addRoleStates(offTakersByState, 'offTakers');

    const allStates = Array.from(stateMap.values()).sort((a, b) => b.total - a.total);
    const topByRole = (key: Exclude<keyof StateAgg, 'state' | 'total'>) =>
      allStates
        .filter((s) => s[key] > 0)
        .sort((a, b) => b[key] - a[key])
        .slice(0, 12)
        .map((s) => ({ state: s.state, count: s[key] }));

    const sumStatus = (groups: { status: RegistrationStatus; _count: { _all: number } }[]) => ({
      total: groups.reduce((s, g) => s + g._count._all, 0),
      approved: groups.find((g) => g.status === 'APPROVED')?._count._all || 0,
      pending: groups.find((g) => g.status === 'PENDING')?._count._all || 0,
      declined: groups.find((g) => g.status === 'DECLINED')?._count._all || 0,
      infoRequested: groups.find((g) => g.status === 'INFO_REQUESTED')?._count._all || 0,
    });

    const roleStatusPairs = [
      { key: 'farmer', role: 'Farmers', ...sumStatus(farmerStatuses) },
      { key: 'supplier', role: 'Suppliers', ...sumStatus(supplierStatuses) },
      { key: 'distributor', role: 'Distributors', ...sumStatus(distributorStatuses) },
      { key: 'lga-coordinator', role: 'LGA Coord.', ...sumStatus(lgaStatuses) },
      { key: 'ward-agent', role: 'Ward Agents', ...sumStatus(wardStatuses) },
      { key: 'agro-dealer', role: 'Agro-Dealers', ...sumStatus(agroDealerStatuses) },
      { key: 'off-taker', role: 'Off-Takers', ...sumStatus(offTakerStatuses) },
    ];

    // Build contiguous 6-month series
    const farmerMonthMap = new Map(farmerMonthlyRaw.map((r) => [r.month, Number(r.count)]));
    const otherMonthMap = new Map(nonFarmerMonthlyRaw.map((r) => [r.month, Number(r.count)]));
    const monthlyTrend: { month: string; label: string; farmers: number; fieldAndPartners: number; total: number }[] = [];
    for (let i = 0; i < 6; i++) {
      const dt = new Date(sixMonthsAgo.getFullYear(), sixMonthsAgo.getMonth() + i, 1);
      const ym = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}`;
      const fCount = farmerMonthMap.get(ym) || 0;
      const oCount = otherMonthMap.get(ym) || 0;
      monthlyTrend.push({
        month: ym,
        label: dt.toLocaleDateString('en-GB', { month: 'short', year: '2-digit' }),
        farmers: fCount,
        fieldAndPartners: oCount,
        total: fCount + oCount,
      });
    }

    return {
      allStates,
      stateBreakdown: {
        all: allStates.slice(0, 12).map((s) => ({ state: s.state, count: s.total })),
        farmers: topByRole('farmers'),
        suppliers: topByRole('suppliers'),
        distributors: topByRole('distributors'),
        lgaCoordinators: topByRole('lgaCoordinators'),
        wardAgents: topByRole('wardAgents'),
        agroDealers: topByRole('agroDealers'),
        offTakers: topByRole('offTakers'),
      },
      typeRatio: [
        { name: 'Farmers', typeParam: 'farmer', value: roleStatusPairs[0].total, color: '#10b981' },
        { name: 'Suppliers', typeParam: 'supplier', value: roleStatusPairs[1].total, color: '#3b82f6' },
        { name: 'Distributors', typeParam: 'distributor', value: roleStatusPairs[2].total, color: '#f59e0b' },
        { name: 'LGA Coordinators', typeParam: 'lga-coordinator', value: roleStatusPairs[3].total, color: '#8b5cf6' },
        { name: 'Ward Agents', typeParam: 'ward-agent', value: roleStatusPairs[4].total, color: '#0284c7' },
        { name: 'Agro-Dealers', typeParam: 'agro-dealer', value: roleStatusPairs[5].total, color: '#0d9488' },
        { name: 'Off-Takers', typeParam: 'off-taker', value: roleStatusPairs[6].total, color: '#e11d48' },
      ],
      statusByRole: roleStatusPairs,
      monthlyTrend,
      fieldSummary: {
        totalFarms,
        verifiedFarms,
        verifiedHectares: Number((verifiedHaAgg._sum.verifiedAreaHa ?? 0).toFixed(2)),
        totalActivities,
        completedActivities,
      },
    };
  }

  // ------- Bulk Upload Farmers ----------------------------------------------

  async bulkUploadFarmers(records: any[]) {
    if (!Array.isArray(records) || records.length === 0) {
      throw new BadRequestException('No records provided for upload');
    }

    let insertedCount = 0;
    const batchSize = 1000;

    for (let i = 0; i < records.length; i += batchSize) {
      const chunk = records.slice(i, i + batchSize);
      const dataToInsert = chunk.map((row) => {
        const fullName = String(row.fullName || row.name || row.farmerName || 'Unnamed Farmer').trim();
        const phoneNumber = String(row.phoneNumber || row.phone || row.mobile || 'N/A').trim();

        return {
          memberId: generateId('NFSG', 2026),
          verificationCode: generateVerificationCode(),
          fullName,
          phoneNumber,
          gender: row.gender ? String(row.gender).trim() : null,
          dateOfBirth: row.dateOfBirth ? String(row.dateOfBirth).trim() : null,
          email: row.email ? String(row.email).trim() : null,
          nin: row.nin ? String(row.nin).trim() : null,
          vin: row.vin ? String(row.vin).trim() : null,
          state: row.state ? String(row.state).trim() : 'N/A',
          lga: row.lga ? String(row.lga).trim() : 'N/A',
          ward: row.ward ? String(row.ward).trim() : 'N/A',
          commodity: row.commodity ? String(row.commodity).trim() : 'N/A',
          farmSize: row.farmSize ? String(row.farmSize).trim() : 'N/A',
          groupLeaderName: row.groupLeaderName ? String(row.groupLeaderName).trim() : null,
          leaderPhoneNumber: row.leaderPhoneNumber ? String(row.leaderPhoneNumber).trim() : null,
          farmersAssociation: row.farmersAssociation ? String(row.farmersAssociation).trim() : null,
          status: RegistrationStatus.APPROVED,
          category: 'UPLOADED',
        };
      });

      try {
        const res = await this.prisma.farmer.createMany({
          data: dataToInsert,
          skipDuplicates: true,
        });
        insertedCount += res.count;
      } catch (err) {
        console.warn('createMany batch failed, falling back to row create', err);
        for (const item of dataToInsert) {
          try {
            await this.prisma.farmer.create({ data: item });
            insertedCount++;
          } catch (e) {
            // Ignore individual duplicates
          }
        }
      }
    }

    return {
      success: true,
      count: insertedCount,
      totalReceived: records.length,
      message: `Successfully uploaded ${insertedCount.toLocaleString()} farmer records.`,
    };
  }

  // ------- Farm Mapping & Verification Approvals ---------------------------

  async listFarms(params: { status?: string; search?: string; state?: string; lga?: string }) {
    const where: any = {};
    if (params.status && params.status !== 'ALL') {
      where.status = params.status;
    } else if (!params.status) {
      where.status = { in: ['UNDER_REVIEW', 'SUBMITTED', 'VERIFIED', 'REJECTED'] };
    }
    if (params.state) where.state = { equals: params.state, mode: 'insensitive' };
    if (params.lga) where.lga = { equals: params.lga, mode: 'insensitive' };
    if (params.search?.trim()) {
      const s = params.search.trim();
      where.OR = [
        { name: { contains: s, mode: 'insensitive' } },
        { commodity: { contains: s, mode: 'insensitive' } },
        { farmer: { fullName: { contains: s, mode: 'insensitive' } } },
        { farmer: { memberId: { contains: s, mode: 'insensitive' } } },
        { mappedByAgent: { fullName: { contains: s, mode: 'insensitive' } } },
      ];
    }

    const farms = await this.prisma.farm.findMany({
      where,
      orderBy: [{ submittedAt: 'desc' }, { updatedAt: 'desc' }],
      take: 150,
      include: {
        farmer: {
          select: {
            id: true,
            memberId: true,
            fullName: true,
            phoneNumber: true,
            state: true,
            lga: true,
            ward: true,
            farmSize: true,
            nin: true,
            mobileAccount: { select: { bvnLast4: true, ninStatus: true, bvnStatus: true } },
          },
        },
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
          },
        },
        measurements: {
          orderBy: { createdAt: 'desc' },
          take: 5,
        },
      },
    });

    // Attach ward agent info from the latest AGENT measurement when mappedByAgent isn't set yet
    const agentIds = Array.from(
      new Set(
        farms
          .flatMap((f) => f.measurements.map((m) => m.wardAgentId))
          .filter((id): id is string => !!id),
      ),
    );
    const agents = agentIds.length
      ? await this.prisma.wardAgent.findMany({
          where: { id: { in: agentIds } },
          select: {
            id: true,
            agentId: true,
            fullName: true,
            phoneNumber: true,
            email: true,
            ward: true,
            lgaJurisdiction: true,
            state: true,
          },
        })
      : [];
    const agentMap = new Map(agents.map((a) => [a.id, a]));

    return farms.map((f) => {
      const latestAgentMeas = f.measurements.find((m) => m.source === 'AGENT');
      const latestFarmerMeas = f.measurements.find((m) => m.source === 'FARMER');
      const agent =
        f.mappedByAgent ||
        (latestAgentMeas?.wardAgentId ? agentMap.get(latestAgentMeas.wardAgentId) ?? null : null);
      const { nin, mobileAccount, ...farmerSafe } = f.farmer;
      return {
        ...f,
        farmer: {
          ...farmerSafe,
          ninMasked: nin ? `${'*'.repeat(Math.max(4, nin.length - 4))}${nin.slice(-4)}` : null,
          bvnMasked: mobileAccount?.bvnLast4 ? `*******${mobileAccount.bvnLast4}` : null,
          ninStatus: mobileAccount?.ninStatus ?? null,
          bvnStatus: mobileAccount?.bvnStatus ?? null,
        },
        agent,
        latestAgentMeasurement: latestAgentMeas ?? null,
        latestFarmerMeasurement: latestFarmerMeas ?? null,
      };
    });
  }

  async getFarmDetail(id: string) {
    const farm = await this.prisma.farm.findUnique({
      where: { id },
      include: {
        farmer: {
          select: {
            id: true,
            memberId: true,
            fullName: true,
            phoneNumber: true,
            email: true,
            state: true,
            lga: true,
            ward: true,
            farmSize: true,
            nin: true,
            mobileAccount: { select: { bvnLast4: true, ninStatus: true, bvnStatus: true } },
          },
        },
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
          },
        },
        measurements: { orderBy: { createdAt: 'desc' } },
        visits: { orderBy: { visitedAt: 'desc' }, include: { measurement: true } },
      },
    });
    if (!farm) throw new NotFoundException('Farm not found');

    const latestAgentMeas = farm.measurements.find((m) => m.source === 'AGENT');
    const latestFarmerMeas = farm.measurements.find((m) => m.source === 'FARMER');
    let agent = farm.mappedByAgent;
    if (!agent && latestAgentMeas?.wardAgentId) {
      agent = await this.prisma.wardAgent.findUnique({
        where: { id: latestAgentMeas.wardAgentId },
        select: {
          id: true,
          agentId: true,
          fullName: true,
          phoneNumber: true,
          email: true,
          ward: true,
          lgaJurisdiction: true,
          state: true,
        },
      });
    }
    const { nin, mobileAccount, ...farmerSafe } = farm.farmer;
    return {
      ...farm,
      farmer: {
        ...farmerSafe,
        ninMasked: nin ? `${'*'.repeat(Math.max(4, nin.length - 4))}${nin.slice(-4)}` : null,
        bvnMasked: mobileAccount?.bvnLast4 ? `*******${mobileAccount.bvnLast4}` : null,
        ninStatus: mobileAccount?.ninStatus ?? null,
        bvnStatus: mobileAccount?.bvnStatus ?? null,
      },
      agent,
      latestAgentMeasurement: latestAgentMeas ?? null,
      latestFarmerMeasurement: latestFarmerMeas ?? null,
    };
  }

  async reviewFarm(
    id: string,
    body: {
      decision: 'VERIFIED' | 'REJECTED' | 'UNDER_REVIEW';
      verifiedAreaHa?: number;
      note?: string;
      measurementId?: string;
      approvedSource?: 'FARMER' | 'AGENT';
    },
    reviewerName = 'NFSG Admin',
  ) {
    const farm = await this.prisma.farm.findUnique({
      where: { id },
      include: {
        farmer: { include: { mobileAccount: true } },
        measurements: { orderBy: { createdAt: 'desc' }, take: 10 },
      },
    });
    if (!farm) throw new NotFoundException('Farm not found');

    const agentMeas = farm.measurements.find((m) => m.source === 'AGENT') ?? null;
    const farmerMeas = farm.measurements.find((m) => m.source === 'FARMER') ?? null;
    const targetMeas =
      (body.measurementId ? farm.measurements.find((m) => m.id === body.measurementId) : null) ||
      (body.approvedSource === 'FARMER'
        ? farmerMeas
        : body.approvedSource === 'AGENT'
          ? agentMeas
          : agentMeas || farmerMeas) ||
      null;

    const computedHa = targetMeas ? +(targetMeas.areaSqm / 10000).toFixed(4) : null;
    const verifiedAreaHa =
      body.decision === 'VERIFIED'
        ? body.verifiedAreaHa ?? computedHa ?? farm.measuredAreaHa
        : farm.verifiedAreaHa;

    if (body.decision === 'VERIFIED' && verifiedAreaHa == null) {
      throw new BadRequestException('Provide the verified area');
    }

    if (targetMeas && (body.decision === 'VERIFIED' || body.decision === 'REJECTED')) {
      await this.prisma.farmMeasurement.update({
        where: { id: targetMeas.id },
        data: {
          reviewStatus: body.decision === 'VERIFIED' ? 'APPROVED' : 'REJECTED',
          reviewedByRole: 'ADMIN',
          reviewedByName: reviewerName,
          reviewedAt: new Date(),
          reviewNote: body.note ?? null,
        },
      });
      // When approving one source (e.g. Farmer OR Ward Agent), supersede older pending records so the approved one stays authoritative.
      if (body.decision === 'VERIFIED') {
        await this.prisma.farmMeasurement.updateMany({
          where: { farmId: id, id: { not: targetMeas.id } },
          data: { reviewStatus: 'SUPERSEDED' },
        });
      }
    }

    const updated = await this.prisma.farm.update({
      where: { id },
      data: {
        status: body.decision,
        reviewNote: body.note ?? null,
        verifiedAreaHa,
        verifiedAt: body.decision === 'VERIFIED' ? new Date() : null,
        verifiedBy: reviewerName,
        ...(body.decision === 'VERIFIED' && targetMeas?.source === 'AGENT' && targetMeas.wardAgentId
          ? { mappedByAgentId: targetMeas.wardAgentId }
          : body.decision === 'VERIFIED' && targetMeas?.source === 'FARMER'
            ? { mappedByAgentId: null, ...(computedHa != null ? { measuredAreaHa: computedHa } : {}) }
            : {}),
        ...(body.decision === 'VERIFIED' && targetMeas?.photos
          ? { photos: targetMeas.photos as any }
          : {}),
      },
    });

    if (body.decision === 'VERIFIED' || body.decision === 'REJECTED') {
      const candidates = await this.prisma.message.findMany({
        where: { metadata: { path: ['type'], equals: 'FARM_MAPPING_REVIEW' } },
        orderBy: { createdAt: 'desc' },
        take: 50,
      });
      for (const msg of candidates) {
        const meta = (msg.metadata as Record<string, any>) || {};
        if ((targetMeas && meta.measurementId === targetMeas.id) || meta.farmId === id) {
          await this.prisma.message.update({
            where: { id: msg.id },
            data: {
              metadata: {
                ...meta,
                status: body.decision,
                reviewedByName: reviewerName,
                reviewedAt: new Date().toISOString(),
                ...(body.note ? { reviewNote: body.note } : {}),
              },
            },
          });
        }
      }
    }

    if (farm.farmer.mobileAccount?.id) {
      await this.prisma.mobileNotification.create({
        data: {
          accountId: farm.farmer.mobileAccount.id,
          type: 'FARM_REVIEW',
          title:
            body.decision === 'VERIFIED'
              ? 'Farm verified'
              : body.decision === 'REJECTED'
                ? 'Farm needs attention'
                : 'Farm under review',
          body:
            body.decision === 'VERIFIED'
              ? `${farm.name} has been verified (${verifiedAreaHa} ha) by NFSG.`
              : body.decision === 'REJECTED'
                ? `${farm.name} could not be verified.${body.note ? ' ' + body.note : ''}`
                : `${farm.name} is being reviewed by NFSG.`,
          data: { farmId: id },
        },
      });
    }

    return updated;
  }

  // ------- Web Admin Visit Activity Assignments ----------------------------

  async listVisitAssignments(filter: {
    status?: string;
    state?: string;
    lga?: string;
    wardAgentId?: string;
  }) {
    const where: Record<string, any> = {};
    if (filter.status) where.status = filter.status;
    if (filter.wardAgentId) where.wardAgentId = filter.wardAgentId;
    if (filter.state || filter.lga) {
      where.wardAgent = {
        ...(filter.state ? { state: { equals: filter.state.trim(), mode: 'insensitive' } } : {}),
        ...(filter.lga ? { lgaJurisdiction: { equals: filter.lga.trim(), mode: 'insensitive' } } : {}),
      };
    }
    return this.prisma.visitBooking.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: 100,
      include: {
        wardAgent: { select: { id: true, agentId: true, fullName: true, state: true, lgaJurisdiction: true, ward: true } },
        lgaCoordinator: { select: { id: true, coordinatorId: true, fullName: true } },
        farmer: { select: { id: true, memberId: true, fullName: true, state: true, lga: true, ward: true, commodity: true } },
        farm: { select: { id: true, name: true, commodity: true, status: true } },
      },
    });
  }

  async createVisitAssignment(body: {
    activityName: string;
    wardAgentId: string;
    farmerId: string;
    farmId?: string;
    scheduledDate: string;
    timeSlot?: string;
    purpose?: string;
    objectives?: string[];
    note?: string;
    assignedByName?: string;
  }) {
    const activityName = String(body.activityName || '').trim();
    if (!activityName) throw new BadRequestException('Activity name is required');
    const scheduled = new Date(body.scheduledDate);
    if (Number.isNaN(scheduled.getTime())) throw new BadRequestException('Valid scheduledDate is required');

    const [farmer, wardAgent] = await Promise.all([
      this.prisma.farmer.findUnique({ where: { id: body.farmerId } }),
      this.prisma.wardAgent.findUnique({
        where: { id: body.wardAgentId },
        include: { mobileAccount: { select: { id: true } } },
      }),
    ]);
    if (!farmer) throw new NotFoundException('Farmer not found');
    if (!wardAgent) throw new NotFoundException('Ward Agent not found');

    const objectives = (
      body.objectives?.length
        ? body.objectives
        : ['Verify farm boundary', 'Capture farm photos', 'Record crop condition & report']
    )
      .map((t) => String(t).trim())
      .filter(Boolean)
      .map((text, idx) => ({ id: `obj-${Date.now()}-${idx}`, text, completed: false, completedAt: null }));

    const actorName = body.assignedByName?.trim() || 'NFSG Admin';
    const dateLabel = scheduled.toLocaleDateString('en-NG', { day: 'numeric', month: 'short', year: 'numeric' });
    const timelineEvents = [
      {
        id: `evt-${Date.now()}`,
        type: 'ASSIGNED',
        title: `Activity Assigned: ${activityName}`,
        detail: `Scheduled for ${dateLabel}${body.timeSlot ? ` (${body.timeSlot})` : ''} with ${objectives.length} objective(s). Waiting for Ward Agent to accept.`,
        actorName,
        actorRole: 'ADMIN',
        createdAt: new Date().toISOString(),
      },
    ];

    const created = await this.prisma.visitBooking.create({
      data: {
        activityName,
        assignedByRole: 'ADMIN',
        assignedByName: actorName,
        wardAgentId: wardAgent.id,
        agentAccountId: wardAgent.mobileAccount?.id || '',
        farmerId: farmer.id,
        farmId: body.farmId || null,
        scheduledDate: scheduled,
        timeSlot: body.timeSlot?.trim() || null,
        purpose: body.purpose?.trim() || activityName,
        objectives: objectives as any,
        photos: [] as any,
        timelineEvents: timelineEvents as any,
        coordinatorNote: body.note?.trim() || null,
        status: 'PROPOSED',
        proposedBy: 'ADMIN',
      },
    });

    if (wardAgent.mobileAccount?.id) {
      await this.prisma.mobileNotification.create({
        data: {
          accountId: wardAgent.mobileAccount.id,
          type: 'ACTIVITY_ASSIGNED',
          title: `New Farm Activity: ${activityName}`,
          body: `${actorName} assigned you to ${farmer.fullName} on ${dateLabel}. Open to accept, reschedule, or decline.`,
          data: { bookingId: created.id, farmerId: farmer.id, activityName },
        },
      });
    }

    return created;
  }

  async reviewVisitAssignmentReschedule(
    id: string,
    body: { decision: 'APPROVE' | 'DECLINE'; note?: string; cancelActivity?: boolean },
  ) {
    const existing = await this.prisma.visitBooking.findUnique({
      where: { id },
      include: {
        wardAgent: { include: { mobileAccount: { select: { id: true } } } },
        farmer: { include: { mobileAccount: { select: { id: true } } } },
      },
    });
    if (!existing) throw new NotFoundException('Visit assignment not found');
    if (existing.status !== 'RESCHEDULE_REQUESTED' || !existing.counterDate) {
      throw new BadRequestException('No pending reschedule request on this activity');
    }

    const events = Array.isArray(existing.timelineEvents) ? (existing.timelineEvents as any[]) : [];
    const newDateLabel = existing.counterDate.toLocaleDateString('en-NG', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    });

    const approved = body.decision === 'APPROVE';
    const now = new Date();
    const updated = await this.prisma.visitBooking.update({
      where: { id },
      data: approved
        ? {
            scheduledDate: existing.counterDate,
            timeSlot: existing.counterTimeSlot ?? existing.timeSlot,
            counterDate: null,
            counterTimeSlot: null,
            status: 'ACCEPTED',
            acceptedAt: now,
            respondedAt: now,
            coordinatorNote: body.note?.trim() || existing.coordinatorNote,
            timelineEvents: [
              ...events,
              {
                id: `evt-${Date.now()}`,
                type: 'RESCHEDULE_APPROVED',
                title: 'Reschedule Approved — Activity Active',
                detail: `New date confirmed: ${newDateLabel}${existing.counterTimeSlot ? ` (${existing.counterTimeSlot})` : ''}.`,
                actorName: 'NFSG Admin',
                actorRole: 'ADMIN',
                createdAt: now.toISOString(),
              },
            ] as any,
          }
        : {
            counterDate: null,
            counterTimeSlot: null,
            status: body.cancelActivity ? 'CANCELLED' : 'PROPOSED',
            coordinatorNote: body.note?.trim() || existing.coordinatorNote,
            timelineEvents: [
              ...events,
              {
                id: `evt-${Date.now()}`,
                type: 'RESCHEDULE_DECLINED',
                title: body.cancelActivity ? 'Reschedule Declined & Cancelled' : 'Reschedule Declined',
                detail: body.note?.trim() || 'Reschedule request was declined.',
                actorName: 'NFSG Admin',
                actorRole: 'ADMIN',
                createdAt: now.toISOString(),
              },
            ] as any,
          },
    });

    if (existing.wardAgent.mobileAccount?.id) {
      await this.prisma.mobileNotification.create({
        data: {
          accountId: existing.wardAgent.mobileAccount.id,
          type: 'ACTIVITY_UPDATE',
          title: approved
            ? `New Date Approved: ${existing.activityName}`
            : `Reschedule Declined: ${existing.activityName}`,
          body: approved
            ? `NFSG Admin approved your reschedule request for ${newDateLabel}.`
            : `NFSG Admin declined your reschedule request.${body.note ? ` Note: ${body.note}` : ''}`,
          data: { bookingId: updated.id, status: updated.status },
        },
      });
    }

    return updated;
  }
}
