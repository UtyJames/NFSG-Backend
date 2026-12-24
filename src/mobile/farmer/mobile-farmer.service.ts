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
  FarmerRespondBookingDto,
  MeasurementDto,
  UpdateFarmDto,
} from '../dto/mobile.dto';
import { MessagingService } from '../messaging/messaging.service';
import { PushNotificationService } from '../messaging/push-notification.service';

@Injectable()
export class MobileFarmerService {
  constructor(
    private prisma: PrismaService,
    private farmers: FarmersService,
    private tokens: MobileTokenService,
    private messaging: MessagingService,
    private push: PushNotificationService,
  ) {}

  private requireFarmer(account: AuthedMobileAccount) {
    if (!account.farmer) throw new ForbiddenException('Complete or link your farmer registration first');
    return account.farmer;
  }

  /** New farmers (no existing record). Re-uses the existing registration service — it rejects duplicates. */
  async register(account: AuthedMobileAccount, dto: FarmerRegisterDto) {
    if (!account.emailVerifiedAt || !account.email || account.email.endsWith('.invalid')) {
      throw new ForbiddenException('Verify your email address with OTP before creating your farmer profile.');
    }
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
    const created = await this.farmers.register(
      {
        ...dto,
        phoneNumber: national,
        email: account.email,
      } as any,
      { skipEmailOtpCheck: true, emailVerifiedAt: account.emailVerifiedAt },
    );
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
   * NIN submission. Once VERIFIED by NFSG admin, it is permanently locked.
   * While NOT_SUBMITTED, PENDING, or REJECTED, the farmer can edit and resubmit.
   */
  async submitNin(account: AuthedMobileAccount, nin: string) {
    const f = this.requireFarmer(account);
    if (account.ninStatus === 'VERIFIED') {
      throw new ForbiddenException('Your NIN has already been verified and can no longer be edited.');
    }
    await this.prisma.farmer.update({ where: { id: f.id }, data: { nin } });
    const updated = await this.prisma.mobileAccount.update({
      where: { id: account.id },
      data: { ninStatus: 'PENDING' },
      include: mobileAccountInclude,
    });
    return { status: updated.ninStatus, provider: 'NOT_CONFIGURED', session: await buildSession(this.prisma, updated) };
  }

  /**
   * BVN is never stored in clear text; only a keyed hash + last 4 digits.
   * Once VERIFIED by NFSG admin, it is locked; while PENDING or REJECTED, the farmer can edit and resubmit.
   */
  async submitBvn(account: AuthedMobileAccount, bvn: string) {
    this.requireFarmer(account);
    if (account.bvnStatus === 'VERIFIED') {
      throw new ForbiddenException('Your BVN has already been verified and can no longer be edited.');
    }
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

  async listVisitBookings(account: AuthedMobileAccount) {
    const f = this.requireFarmer(account);
    const rows = await this.prisma.visitBooking.findMany({
      where: { farmerId: f.id },
      orderBy: [{ scheduledDate: 'asc' }, { createdAt: 'desc' }],
      take: 50,
      include: {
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
        farm: { select: { id: true, name: true, commodity: true } },
      },
    });
    return rows.map(({ wardAgent, ...rest }) => ({
      ...rest,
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
    }));
  }

  async respondToVisitBooking(
    account: AuthedMobileAccount,
    bookingId: string,
    dto: FarmerRespondBookingDto,
  ) {
    const f = this.requireFarmer(account);
    const existing = await this.prisma.visitBooking.findFirst({
      where: { id: bookingId, farmerId: f.id },
      include: {
        wardAgent: { include: { mobileAccount: { select: { id: true } } } },
        farm: { select: { name: true } },
      },
    });
    if (!existing) throw new NotFoundException('Visit booking not found');

    let data: Prisma.VisitBookingUpdateInput = {};
    let notifTitle = 'Farmer Responded to Visit';
    let notifBody = '';

    if (dto.decision === 'ACCEPT') {
      data = {
        status: 'ACCEPTED',
        farmerNote: dto.note?.trim() || null,
        respondedAt: new Date(),
      };
      const label = existing.scheduledDate.toLocaleDateString('en-NG', { day: 'numeric', month: 'short', year: 'numeric' });
      notifTitle = 'Visit Date Accepted';
      notifBody = `${f.fullName} accepted your visit on ${label}${existing.timeSlot ? ` (${existing.timeSlot})` : ''}.`;
    } else if (dto.decision === 'REJECT') {
      data = {
        status: 'REJECTED',
        farmerNote: dto.note?.trim() || null,
        respondedAt: new Date(),
      };
      notifTitle = 'Visit Date Declined';
      notifBody = `${f.fullName} declined the proposed visit date.${dto.note?.trim() ? ` Note: ${dto.note.trim()}` : ''}`;
    } else if (dto.decision === 'RESCHEDULE') {
      if (!dto.counterDate) {
        throw new BadRequestException('Select your preferred new date');
      }
      const nextDate = new Date(dto.counterDate);
      if (Number.isNaN(nextDate.getTime())) {
        throw new BadRequestException('Enter a valid date');
      }
      data = {
        status: 'RESCHEDULE_REQUESTED',
        proposedBy: 'FARMER',
        counterDate: nextDate,
        counterTimeSlot: dto.counterTimeSlot?.trim() || null,
        farmerNote: dto.note?.trim() || null,
        respondedAt: new Date(),
      };
      const label = nextDate.toLocaleDateString('en-NG', { day: 'numeric', month: 'short', year: 'numeric' });
      notifTitle = 'Farmer Proposed New Visit Date';
      notifBody = `${f.fullName} requested to move the visit to ${label}${dto.counterTimeSlot ? ` (${dto.counterTimeSlot})` : ''}.${dto.note?.trim() ? ` Note: ${dto.note.trim()}` : ''}`;
    }

    const updated = await this.prisma.visitBooking.update({
      where: { id: existing.id },
      data,
    });

    if (existing.wardAgent.mobileAccount?.id) {
      const notif = await this.prisma.mobileNotification.create({
        data: {
          accountId: existing.wardAgent.mobileAccount.id,
          type: 'VISIT_BOOKING',
          title: notifTitle,
          body: notifBody,
          data: { bookingId: updated.id, farmerId: f.id, decision: dto.decision },
        },
      });
      this.messaging.emitNotificationToAccount(existing.wardAgent.mobileAccount.id, notif);
      void this.push.notifyAccount(existing.wardAgent.mobileAccount.id, {
        title: notif.title,
        body: notif.body,
        channelId: 'nfsg_messages',
        data: { type: 'VISIT_BOOKING', bookingId: updated.id },
      });
    }

    return updated;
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
