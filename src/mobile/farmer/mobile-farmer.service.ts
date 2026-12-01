import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { createHmac } from 'crypto';
import { MeasurementSource, Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { FarmersService } from '../../farmers/farmers.service';
import { MobileTokenService } from '../common/mobile-token.service';
import { AuthedMobileAccount, mobileAccountInclude } from '../common/mobile-auth.guard';
import {
  deduplicateVertices,
  findSelfIntersections,
  isValidPolygon,
  polygonMetrics,
  sqmToAcres,
  sqmToHa,
} from '../common/geo.util';
import { buildSession } from '../auth/session.builder';
import { normalizePhone } from '../common/phone.util';
import {
  CreateFarmDto,
  FarmerProfileUpdateDto,
  FarmerRegisterDto,
  MeasurementDto,
  UpdateFarmDto,
} from '../dto/mobile.dto';

@Injectable()
export class MobileFarmerService {
  constructor(
    private prisma: PrismaService,
    private farmers: FarmersService,
    private tokens: MobileTokenService,
  ) {}

  private requireFarmer(account: AuthedMobileAccount) {
    if (!account.farmer) throw new ForbiddenException('Complete or link your farmer registration first');
    return account.farmer;
  }

  /** New farmers (no existing record). Re-uses the existing registration service — it rejects duplicates. */
  async register(account: AuthedMobileAccount, dto: FarmerRegisterDto) {
    if (account.farmerId) throw new ConflictException('Your account is already linked to a registration');
    if (account.claimStatus !== 'NONE') {
      throw new ConflictException('A registration already exists for this number. Confirm ownership instead of registering again.');
    }
    const national = account.phoneNumber
      ? account.phoneNumber.startsWith('+234')
        ? `0${account.phoneNumber.slice(4)}`
        : account.phoneNumber
      : dto.phoneNumber;
    if (!national) {
      throw new BadRequestException('Enter your 11-digit mobile number starting with 0');
    }
    const normalized = normalizePhone(national);
    const created = await this.farmers.register({
      ...dto,
      phoneNumber: national,
      email: account.email,
    } as any);
    const farmer = await this.prisma.farmer.findUnique({ where: { memberId: created.memberId } });
    if (!farmer) throw new NotFoundException('Registration could not be loaded');
    const updated = await this.prisma.mobileAccount.update({
      where: { id: account.id },
      data: {
        farmerId: farmer.id,
        claimStatus: 'VERIFIED',
        ninStatus: dto.nin ? 'PENDING' : account.ninStatus,
        ...(!account.phoneNumber && normalized ? { phoneNumber: normalized.e164 } : {}),
      },
      include: mobileAccountInclude,
    });
    return { memberId: created.memberId, session: await buildSession(this.prisma, updated) };
  }

  async getProfile(account: AuthedMobileAccount) {
    return buildSession(this.prisma, account);
  }

  /** Farmers may complete missing information. Identity, phone and name changes require NFSG staff. */
  async updateProfile(account: AuthedMobileAccount, dto: FarmerProfileUpdateDto) {
    const f = this.requireFarmer(account);
    const data: Prisma.FarmerUpdateInput = {};
    const editable: (keyof FarmerProfileUpdateDto)[] = [
      'gender',
      'dateOfBirth',
      'commodity',
      'farmSize',
      'farmersAssociation',
      'groupLeaderName',
      'leaderPhoneNumber',
    ];
    for (const k of editable) if (dto[k] !== undefined) (data as any)[k] = dto[k];
    // Location defines ward-agent jurisdiction: only fill when empty on the record.
    for (const k of ['state', 'lga', 'ward'] as const) {
      if (dto[k] !== undefined) {
        if ((f as any)[k] && (f as any)[k].trim().toLowerCase() !== dto[k]!.trim().toLowerCase()) {
          throw new ForbiddenException('Contact your ward agent or NFSG support to change your registered location');
        }
        if (!(f as any)[k]) (data as any)[k] = dto[k];
      }
    }
    if (!f.email) data.email = account.email; // verified via OTP
    await this.prisma.farmer.update({ where: { id: f.id }, data });
    const refreshed = await this.prisma.mobileAccount.findUniqueOrThrow({ where: { id: account.id }, include: mobileAccountInclude });
    return buildSession(this.prisma, refreshed);
  }

  /**
   * NIN submission. No identity provider (NIMC / Dojah / Prembly etc.) is integrated yet,
   * so the status becomes PENDING until a provider adapter or NFSG staff confirms it.
   */
  async submitNin(account: AuthedMobileAccount, nin: string) {
    const f = this.requireFarmer(account);
    if (f.nin && f.nin !== nin) {
      throw new BadRequestException('This NIN does not match the one on your registration. Contact NFSG support.');
    }
    if (!f.nin) await this.prisma.farmer.update({ where: { id: f.id }, data: { nin } });
    const updated = await this.prisma.mobileAccount.update({
      where: { id: account.id },
      data: { ninStatus: account.ninStatus === 'VERIFIED' ? 'VERIFIED' : 'PENDING' },
      include: mobileAccountInclude,
    });
    return { status: updated.ninStatus, provider: 'NOT_CONFIGURED', session: await buildSession(this.prisma, updated) };
  }

  /** BVN is never stored in clear text; only a keyed hash + last 4 digits. */
  async submitBvn(account: AuthedMobileAccount, bvn: string) {
    this.requireFarmer(account);
    const bvnHash = createHmac('sha256', this.tokens.otpPepper).update(`bvn:${bvn}`).digest('hex');
    const updated = await this.prisma.mobileAccount.update({
      where: { id: account.id },
      data: { bvnHash, bvnLast4: bvn.slice(-4), bvnStatus: 'PENDING' },
      include: mobileAccountInclude,
    });
    return { status: updated.bvnStatus, provider: 'NOT_CONFIGURED', session: await buildSession(this.prisma, updated) };
  }

  // ── Farms ──────────────────────────────────────────────────────────────────

  private farmInclude = {
    measurements: { orderBy: { createdAt: 'desc' as const }, take: 5 },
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
    visits: {
      orderBy: { visitedAt: 'desc' as const },
      take: 5,
      select: { id: true, status: true, visitedAt: true, recommendation: true, cropCondition: true, reviewNote: true },
    },
  };

  private formatFarmerFarm<T extends { status: string; measurements?: any[] }>(farm: T): T {
    if (!farm.measurements) return farm;
    // Once verified, show the approved measurement(s) (whether Farmer or Ward Agent).
    // Before verification, show the farmer's own drafted/submitted measurement(s) on their profile,
    // keeping unapproved Ward Agent checks hidden until approved.
    if (farm.status === 'VERIFIED') {
      const approved = farm.measurements.filter((m) => m.reviewStatus === 'APPROVED');
      return {
        ...farm,
        measurements: approved.length > 0 ? approved : farm.measurements.filter((m) => m.source === 'FARMER'),
      };
    }
    return {
      ...farm,
      measurements: farm.measurements.filter(
        (m) => m.source !== 'AGENT' || m.reviewStatus === 'APPROVED',
      ),
    };
  }

  async listFarms(account: AuthedMobileAccount) {
    const f = this.requireFarmer(account);
    const farms = await this.prisma.farm.findMany({
      where: { farmerId: f.id },
      orderBy: [{ isPrimary: 'desc' }, { createdAt: 'asc' }],
      include: {
        measurements: { orderBy: { createdAt: 'desc' }, take: 5 },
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
    });
    return farms.map((farm) => this.formatFarmerFarm(farm));
  }

  private async ownFarm(account: AuthedMobileAccount, id: string) {
    const f = this.requireFarmer(account);
    const farm = await this.prisma.farm.findFirst({ where: { id, farmerId: f.id }, include: this.farmInclude });
    if (!farm) throw new NotFoundException('Farm not found');
    return this.formatFarmerFarm(farm);
  }

  getFarm(account: AuthedMobileAccount, id: string) {
    return this.ownFarm(account, id);
  }

  async createFarm(account: AuthedMobileAccount, dto: CreateFarmDto) {
    const f = this.requireFarmer(account);
    const count = await this.prisma.farm.count({ where: { farmerId: f.id } });
    if (count >= 20) throw new BadRequestException('You can register up to 20 farms from the app');
    const isPrimary = dto.isPrimary ?? count === 0;
    if (isPrimary) await this.prisma.farm.updateMany({ where: { farmerId: f.id }, data: { isPrimary: false } });
    return this.prisma.farm.create({
      data: {
        farmerId: f.id,
        name: dto.name,
        commodity: dto.commodity,
        state: dto.state ?? f.state,
        lga: dto.lga ?? f.lga,
        ward: dto.ward ?? f.ward,
        address: dto.address,
        latitude: dto.latitude,
        longitude: dto.longitude,
        declaredAreaHa: dto.declaredAreaHa,
        isPrimary,
      },
      include: this.farmInclude,
    });
  }

  async updateFarm(account: AuthedMobileAccount, id: string, dto: UpdateFarmDto) {
    const farm = await this.ownFarm(account, id);
    if (farm.status === 'VERIFIED' && (dto.latitude !== undefined || dto.longitude !== undefined || dto.declaredAreaHa !== undefined)) {
      throw new ForbiddenException('Verified farms cannot change location or size. Contact your ward agent.');
    }
    if (dto.isPrimary) await this.prisma.farm.updateMany({ where: { farmerId: farm.farmerId }, data: { isPrimary: false } });
    return this.prisma.farm.update({ where: { id }, data: dto, include: this.farmInclude });
  }

  async deleteFarm(account: AuthedMobileAccount, id: string) {
    const farm = await this.ownFarm(account, id);
    if (farm.status !== 'DRAFT' && farm.status !== 'REJECTED') {
      throw new ForbiddenException('Only draft or rejected farms can be removed');
    }
    await this.prisma.farm.delete({ where: { id } });
    return { success: true };
  }

  async addMeasurement(account: AuthedMobileAccount, id: string, dto: MeasurementDto) {
    const farm = await this.ownFarm(account, id);
    if (farm.status === 'VERIFIED') throw new ForbiddenException('This farm is already verified');
    const m = await saveMeasurement(this.prisma, farm.id, 'FARMER', account.id, dto);
    const updated = await this.prisma.farm.update({
      where: { id: farm.id },
      data: {
        measuredAreaHa: sqmToHa(m.areaSqm),
        latitude: farm.latitude ?? polygonMetrics(dto.polygon as any).centroid.latitude,
        longitude: farm.longitude ?? polygonMetrics(dto.polygon as any).centroid.longitude,
        status: 'SUBMITTED',
        submittedAt: new Date(),
        reviewNote: null,
      },
      include: this.farmInclude,
    });
    return {
      measurement: m,
      farm: this.formatFarmerFarm(updated),
      metrics: {
        areaSqm: m.areaSqm,
        areaHa: sqmToHa(m.areaSqm),
        areaAcres: sqmToAcres(m.areaSqm),
        perimeterM: m.perimeterM,
      },
    };
  }

  async submitFarm(account: AuthedMobileAccount, id: string) {
    const farm = await this.ownFarm(account, id);
    if (farm.status !== 'DRAFT' && farm.status !== 'REJECTED') {
      throw new BadRequestException('This farm has already been submitted');
    }
    if (farm.latitude == null || farm.longitude == null) throw new BadRequestException('Add the farm location before submitting');
    if (!farm.measuredAreaHa && !farm.declaredAreaHa) throw new BadRequestException('Measure the farm or enter its size before submitting');
    return this.prisma.farm.update({
      where: { id },
      data: { status: 'SUBMITTED', submittedAt: new Date(), reviewNote: null },
      include: this.farmInclude,
    });
  }
}

/** Persists a measurement, recomputing area server-side (client values are never trusted). Idempotent via clientId. */
export async function saveMeasurement(
  prisma: PrismaService,
  farmId: string,
  source: MeasurementSource,
  accountId: string,
  dto: MeasurementDto & { wardAgentId?: string; photos?: string[] },
) {
  if (!isValidPolygon(dto.polygon)) throw new BadRequestException('Boundary must contain at least 3 valid points');
  const { cleaned } = deduplicateVertices(dto.polygon, 0.5);
  if (cleaned.length < 3) {
    throw new BadRequestException('Boundary must contain at least 3 distinct corners');
  }
  const selfInt = findSelfIntersections(cleaned);
  if (selfInt.count > 0) {
    throw new BadRequestException('Farm boundary crosses itself. Please fix the crossing corners before saving.');
  }
  if (dto.clientId) {
    const existing = await prisma.farmMeasurement.findUnique({ where: { clientId: dto.clientId } });
    if (existing) {
      if (existing.farmId !== farmId) throw new ConflictException('Duplicate measurement id');
      return existing;
    }
  }
  const { areaSqm, perimeterM } = polygonMetrics(cleaned);
  if (areaSqm < 10) throw new BadRequestException('The measured area is too small. Walk the full boundary of the farm.');
  if (areaSqm > 100_000 * 10_000) throw new BadRequestException('The measured area is unrealistically large');
  return prisma.farmMeasurement.create({
    data: {
      farmId,
      source,
      accountId,
      method: dto.method ?? 'GPS_WALK',
      areaSqm,
      perimeterM,
      polygon: cleaned,
      rawTrack: dto.rawTrack ?? undefined,
      avgAccuracyM: dto.avgAccuracyM,
      pointCount: cleaned.length,
      startedAt: dto.startedAt ? new Date(dto.startedAt) : undefined,
      completedAt: dto.completedAt ? new Date(dto.completedAt) : undefined,
      clientId: dto.clientId,
      wardAgentId: dto.wardAgentId ?? null,
      photos: Array.isArray(dto.photos) && dto.photos.length ? dto.photos : undefined,
      reviewStatus: 'PENDING',
    },
  });
}
