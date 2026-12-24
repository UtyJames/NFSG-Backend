import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { AdminUser, Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { normalizePhone } from '../common/phone.util';
import { ContentStudioService } from '../content/content-studio.service';
import { MobileUploadService } from '../content/mobile-upload.service';
import {
  AnnouncementDto,
  ClaimDecisionDto,
  CommodityPriceDto,
  FarmReviewDto,
  IdentityDecisionDto,
  OpportunityDto,
  PageQueryDto,
  VisitReviewDto,
} from '../dto/mobile.dto';

type Admin = Pick<AdminUser, 'id' | 'role' | 'fullName' | 'username' | 'email'>;

/**
 * Mobile administrative endpoints. NOT @Public — protected by the existing global admin
 * JwtAuthGuard, so only STAFF / SUPER_ADMIN tokens from /api/admin/auth/login are accepted.
 */
@ApiTags('Mobile Admin')
@ApiBearerAuth('JWT-auth')
@Controller('mobile/admin')
export class MobileAdminController {
  constructor(
    private prisma: PrismaService,
    private studio: ContentStudioService,
    private uploads: MobileUploadService,
  ) {}

  private superOnly(user: Admin) {
    if (!user || user.role !== 'SUPER_ADMIN') {
      throw new ForbiddenException('Only Super Admins can perform this action');
    }
  }

  private assertAdmin(user: Admin) {
    if (!user || (user.role !== 'SUPER_ADMIN' && user.role !== 'STAFF')) {
      throw new ForbiddenException('Admin privileges required');
    }
  }

  private notify(accountId: string | undefined | null, title: string, body: string, type: string, data?: any) {
    if (!accountId) return;
    return this.prisma.mobileNotification.create({ data: { accountId, title, body, type, data } });
  }

  @Get('me')
  me(@CurrentUser() user: Admin) {
    const isSuper = user.role === 'SUPER_ADMIN';
    return {
      id: user.id,
      fullName: user.fullName,
      username: user.username,
      email: user.email,
      role: user.role,
      permissions: {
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
      },
    };
  }

  @Get('overview')
  async overview() {
    const [farmsByStatus, visitsPending, accountsByRole, pendingClaims, pendingApprovals] = await Promise.all([
      this.prisma.farm.groupBy({ by: ['status'], _count: { _all: true } }),
      this.prisma.fieldVisit.count({ where: { status: 'SUBMITTED' } }),
      this.prisma.mobileAccount.groupBy({ by: ['role'], _count: { _all: true } }),
      this.prisma.mobileAccount.count({ where: { claimStatus: 'PENDING_ADMIN' } }),
      this.prisma.mobileAccount.count({ where: { status: 'PENDING_APPROVAL' } }),
    ]);
    return {
      farms: Object.fromEntries(farmsByStatus.map((f) => [f.status, f._count._all])),
      visitsPending,
      accounts: Object.fromEntries(accountsByRole.map((a) => [a.role, a._count._all])),
      pendingClaims,
      pendingApprovals,
    };
  }

  // ── Farm verification ─────────────────────────────────────────────────────

  @Get('farms')
  async farms(@Query() q: PageQueryDto) {
    const where: Prisma.FarmWhereInput = q.status ? { status: q.status as any } : { status: { in: ['SUBMITTED', 'UNDER_REVIEW'] } };
    if (q.search) where.OR = [{ name: { contains: q.search, mode: 'insensitive' } }, { farmer: { fullName: { contains: q.search, mode: 'insensitive' } } }];
    const page = q.page ?? 1;
    const limit = q.limit ?? 20;
    const [total, items] = await Promise.all([
      this.prisma.farm.count({ where }),
      this.prisma.farm.findMany({
        where,
        orderBy: { submittedAt: 'asc' },
        skip: (page - 1) * limit,
        take: limit,
        include: {
          farmer: { select: { id: true, fullName: true, memberId: true, state: true, lga: true, ward: true } },
          _count: { select: { visits: true, measurements: true } },
        },
      }),
    ]);
    return { items, total, page, limit, hasMore: page * limit < total };
  }

  @Get('farms/:id')
  async farm(@Param('id') id: string) {
    const farm = await this.prisma.farm.findUnique({
      where: { id },
      include: {
        farmer: { select: { id: true, fullName: true, memberId: true, phoneNumber: true, state: true, lga: true, ward: true, farmSize: true } },
        measurements: { orderBy: { createdAt: 'desc' } },
        visits: { orderBy: { visitedAt: 'desc' }, include: { measurement: true } },
      },
    });
    if (!farm) throw new NotFoundException('Farm not found');
    return farm;
  }

  @Patch('farms/:id/review')
  async reviewFarm(@Param('id') id: string, @Body() body: FarmReviewDto, @CurrentUser() user: Admin) {
    const farm = await this.prisma.farm.findUnique({
      where: { id },
      include: {
        farmer: { include: { mobileAccount: true } },
        measurements: { where: { source: 'AGENT' }, orderBy: { createdAt: 'desc' }, take: 5 },
      },
    });
    if (!farm) throw new NotFoundException('Farm not found');
    const latestAgentMeas = farm.measurements[0] ?? null;
    const computedHa = latestAgentMeas ? +(latestAgentMeas.areaSqm / 10000).toFixed(4) : null;
    const verifiedAreaHa =
      body.decision === 'VERIFIED' ? body.verifiedAreaHa ?? computedHa ?? farm.measuredAreaHa : farm.verifiedAreaHa;
    if (body.decision === 'VERIFIED' && verifiedAreaHa == null) {
      throw new BadRequestException('Provide the verified area');
    }
    if (latestAgentMeas && (body.decision === 'VERIFIED' || body.decision === 'REJECTED')) {
      await this.prisma.farmMeasurement.update({
        where: { id: latestAgentMeas.id },
        data: {
          reviewStatus: body.decision === 'VERIFIED' ? 'APPROVED' : 'REJECTED',
          reviewedByRole: 'ADMIN',
          reviewedById: user.id,
          reviewedByName: user.fullName || 'NFSG Admin',
          reviewedAt: new Date(),
          reviewNote: body.note ?? null,
        },
      });
      if (body.decision === 'VERIFIED') {
        await this.prisma.farmMeasurement.updateMany({
          where: { farmId: id, id: { not: latestAgentMeas.id } },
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
        verifiedBy: user.id,
        ...(body.decision === 'VERIFIED' && latestAgentMeas?.wardAgentId
          ? { mappedByAgentId: latestAgentMeas.wardAgentId }
          : {}),
        ...(body.decision === 'VERIFIED' && latestAgentMeas?.photos
          ? { photos: latestAgentMeas.photos as any }
          : {}),
      },
    });
    await this.notify(
      farm.farmer.mobileAccount?.id,
      body.decision === 'VERIFIED' ? 'Farm verified' : body.decision === 'REJECTED' ? 'Farm needs attention' : 'Farm under review',
      body.decision === 'VERIFIED'
        ? `${farm.name} has been verified by NFSG.`
        : body.decision === 'REJECTED'
          ? `${farm.name} could not be verified.${body.note ? ' ' + body.note : ''}`
          : `${farm.name} is being reviewed by NFSG.`,
      'FARM_REVIEW',
      { farmId: id },
    );
    return updated;
  }

  @Get('visits')
  visits(@Query() q: PageQueryDto) {
    return this.prisma.fieldVisit.findMany({
      where: { status: (q.status as any) || 'SUBMITTED' },
      orderBy: { visitedAt: 'desc' },
      take: q.limit ?? 50,
      include: { farm: { select: { id: true, name: true, farmer: { select: { fullName: true, memberId: true } } } }, measurement: true },
    });
  }

  @Patch('visits/:id/review')
  async reviewVisit(@Param('id') id: string, @Body() body: VisitReviewDto, @CurrentUser() user: Admin) {
    const visit = await this.prisma.fieldVisit.findUnique({ where: { id } });
    if (!visit) throw new NotFoundException('Visit not found');
    const updated = await this.prisma.fieldVisit.update({
      where: { id },
      data: { status: body.decision, reviewNote: body.note ?? null, reviewedBy: user.id, reviewedAt: new Date() },
    });
    await this.notify(visit.agentAccountId, `Visit ${body.decision.toLowerCase()}`, body.note || 'Your field visit report was reviewed.', 'VISIT_REVIEW', { visitId: id });
    return updated;
  }

  // ── Accounts: record-claim assistance & identity ──────────────────────────

  @Get('accounts')
  accounts(@Query() q: PageQueryDto) {
    const where: Prisma.MobileAccountWhereInput = {};
    if (q.status === 'PENDING_ADMIN') where.claimStatus = 'PENDING_ADMIN';
    else if (q.status) where.status = q.status as any;
    if (q.search) where.OR = [{ phoneNumber: { contains: q.search } }, { email: { contains: q.search, mode: 'insensitive' } }];
    return this.prisma.mobileAccount.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: q.limit ?? 50,
      select: {
        id: true, phoneNumber: true, email: true, role: true, status: true, claimStatus: true, claimNote: true,
        ninStatus: true, bvnStatus: true, createdAt: true,
        farmer: { select: { fullName: true, memberId: true } },
        wardAgent: { select: { fullName: true, ward: true, lgaJurisdiction: true, status: true } },
        lgaCoordinator: { select: { fullName: true, lgaJurisdiction: true, status: true } },
      },
    });
  }

  @Get('accounts/:id/candidates')
  async candidates(@Param('id') id: string) {
    const account = await this.prisma.mobileAccount.findUnique({ where: { id } });
    if (!account) throw new NotFoundException('Account not found');
    if (!account.phoneNumber) return [];
    const p = normalizePhone(account.phoneNumber, account.phoneNumber.startsWith('+234') ? '+234' : account.phoneNumber.slice(0, 4));
    return this.prisma.farmer.findMany({
      where: { phoneNumber: { in: p?.candidates ?? [] } },
      select: { id: true, fullName: true, memberId: true, state: true, lga: true, ward: true, email: true, createdAt: true, mobileAccount: { select: { id: true } } },
    });
  }

  @Post('accounts/:id/claim')
  async decideClaim(@Param('id') id: string, @Body() body: ClaimDecisionDto) {
    const account = await this.prisma.mobileAccount.findUnique({ where: { id } });
    if (!account) throw new NotFoundException('Account not found');
    if (body.decision === 'REJECT') {
      await this.prisma.mobileAccount.update({ where: { id }, data: { claimStatus: 'NONE', claimNote: body.note ?? null } });
      await this.notify(id, 'Record link declined', body.note || 'We could not link your existing registration. You may register as a new farmer.', 'CLAIM');
      return { success: true };
    }
    if (!body.farmerId) throw new BadRequestException('farmerId is required');
    if (!account.phoneNumber) {
      throw new BadRequestException('This account has no verified phone number to match candidates');
    }
    const p = normalizePhone(account.phoneNumber, account.phoneNumber.startsWith('+234') ? '+234' : account.phoneNumber.slice(0, 4));
    const farmer = await this.prisma.farmer.findFirst({
      where: { id: body.farmerId, phoneNumber: { in: p?.candidates ?? [] } },
      include: { mobileAccount: true },
    });
    if (!farmer) throw new BadRequestException('Farmer record does not match this account phone number');
    if (farmer.mobileAccount) throw new BadRequestException('Record already linked to another account');
    await this.prisma.mobileAccount.update({ where: { id }, data: { farmerId: farmer.id, claimStatus: 'VERIFIED' } });
    await this.notify(id, 'Registration linked', 'Your existing NFSG registration is now linked to your account.', 'CLAIM');
    return { success: true };
  }

  @Patch('accounts/:id/identity')
  async identity(@Param('id') id: string, @Body() body: IdentityDecisionDto) {
    const data = body.field === 'nin' ? { ninStatus: body.status } : { bvnStatus: body.status };
    return this.prisma.mobileAccount.update({ where: { id }, data, select: { id: true, ninStatus: true, bvnStatus: true } });
  }

  // ── Content Studio (Opportunities & News / Insights) ──────────────────────

  @Post('studio/upload')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 15 * 1024 * 1024 } }))
  async uploadStudioAsset(@UploadedFile() file?: Express.Multer.File) {
    if (!file) throw new BadRequestException('No file uploaded');
    // Disallow SVG to prevent stored script execution on the public media origin
    if (!/^(image\/(jpeg|jpg|png|webp|gif)|video\/(mp4|webm|quicktime)|application\/pdf)$/i.test(file.mimetype)) {
      throw new BadRequestException('Only images (JPG, PNG, WebP, GIF), videos (MP4/WebM), or PDFs are allowed');
    }
    const { url } = await this.uploads.save(file, 'studio');
    const kind = file.mimetype.startsWith('video/')
      ? 'video'
      : file.mimetype === 'application/pdf'
        ? 'pdf'
        : 'image';
    return {
      url,
      type: kind,
      mimeType: file.mimetype,
      name: file.originalname,
      sizeBytes: file.size,
    };
  }

  @Post('studio/audience-estimate')
  audienceEstimate(@Body() body: { states?: string[]; commodities?: string[]; targetRoles?: string[] }) {
    return this.studio.estimateAudience(body?.states, body?.commodities, body?.targetRoles);
  }

  @Get('announcements')
  announcements(
    @Query('status') status?: string,
    @Query('category') category?: string,
    @Query('search') search?: string,
  ) {
    return this.studio.listAnnouncements({ status, category, search });
  }

  @Get('announcements/:id')
  announcement(@Param('id') id: string) {
    return this.studio.getAnnouncement(id);
  }

  @Post('announcements')
  createAnnouncement(@Body() body: AnnouncementDto, @CurrentUser() user: Admin) {
    return this.studio.createAnnouncement(body, user.id);
  }

  @Patch('announcements/:id')
  updateAnnouncement(@Param('id') id: string, @Body() body: Record<string, any>) {
    return this.studio.updateAnnouncement(id, body);
  }

  @Delete('announcements/:id')
  deleteAnnouncement(@Param('id') id: string, @CurrentUser() user: Admin) {
    this.assertAdmin(user);
    return this.studio.deleteAnnouncement(id);
  }

  @Patch('announcements/:id/publish')
  async publish(@Param('id') id: string, @Body() body: { isPublished?: boolean; notifyFarmers?: boolean }) {
    const isPublished = body?.isPublished !== false;
    return this.studio.updateAnnouncement(id, {
      isPublished,
      ...(body?.notifyFarmers !== undefined ? { notifyFarmers: body.notifyFarmers } : {}),
    });
  }

  @Post('announcements/:id/remind')
  remindAnnouncement(@Param('id') id: string, @Body() body?: { message?: string }) {
    return this.studio.sendAnnouncementReminder(id, body?.message);
  }

  @Get('opportunities')
  opportunities(
    @Query('status') status?: string,
    @Query('type') type?: string,
    @Query('search') search?: string,
  ) {
    return this.studio.listOpportunities({ status, type, search });
  }

  @Get('opportunities/:id')
  opportunity(@Param('id') id: string) {
    return this.studio.getOpportunity(id);
  }

  @Post('opportunities')
  createOpportunity(@Body() body: OpportunityDto, @CurrentUser() user: Admin) {
    return this.studio.createOpportunity(body, user.id);
  }

  @Patch('opportunities/:id')
  updateOpportunity(@Param('id') id: string, @Body() body: Record<string, any>) {
    return this.studio.updateOpportunity(id, body);
  }

  @Delete('opportunities/:id')
  deleteOpportunity(@Param('id') id: string, @CurrentUser() user: Admin) {
    this.assertAdmin(user);
    return this.studio.deleteOpportunity(id);
  }

  @Post('opportunities/:id/remind')
  remindOpportunity(@Param('id') id: string, @CurrentUser() user: Admin, @Body() body?: { message?: string }) {
    this.assertAdmin(user);
    return this.studio.sendOpportunityReminder(id, body?.message);
  }

  @Post('market-prices')
  createPrice(@Body() body: CommodityPriceDto, @CurrentUser() user: Admin) {
    this.superOnly(user);
    return this.prisma.commodityPrice.create({ data: { ...body, observedAt: new Date(body.observedAt) } });
  }
}
