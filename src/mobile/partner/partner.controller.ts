import { Controller, ForbiddenException, Get, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Public } from '../../common/decorators/public.decorator';
import { PrismaService } from '../../prisma/prisma.service';
import { AuthedMobileAccount, CurrentMobileAccount, MobileAuthGuard, MobileRoles, ieq } from '../common/mobile-auth.guard';

@ApiTags('Mobile Partners (Suppliers & Distributors)')
@ApiBearerAuth('JWT-auth')
@Public()
@UseGuards(MobileAuthGuard)
@MobileRoles('SUPPLIER', 'DISTRIBUTOR')
@Controller('mobile/partner')
export class MobilePartnerController {
  constructor(private prisma: PrismaService) {}

  @Get('dashboard')
  @ApiOperation({ summary: 'Partner operational overview for approved Suppliers and Distributors' })
  async dashboard(@CurrentMobileAccount() account: AuthedMobileAccount) {
    const announcements = await this.prisma.announcement.findMany({
      where: { isPublished: true },
      orderBy: { publishedAt: 'desc' },
      take: 5,
      select: { id: true, title: true, summary: true, category: true, publishedAt: true },
    });

    if (account.role === 'SUPPLIER' && account.supplier) {
      const s = account.supplier;
      const totalFarmers = await this.prisma.farmer.count({ where: { status: 'APPROVED' } });
      return {
        category: 'SUPPLIER',
        profile: {
          partnerId: s.supplierId,
          contactName: s.repName,
          companyName: s.companyName,
          rcNumber: s.rcNumber,
          inputAvailable: s.inputAvailable,
          address: s.address,
          status: s.status,
        },
        metrics: {
          approvedFarmersNetwork: totalFarmers,
          inputsListed: s.inputAvailable.length,
        },
        announcements,
      };
    }

    if (account.role === 'DISTRIBUTOR' && account.distributor) {
      const d = account.distributor;
      const stateFarmers = await this.prisma.farmer.count({
        where: { state: ieq(d.state), status: 'APPROVED' },
      });
      return {
        category: 'DISTRIBUTOR',
        profile: {
          partnerId: d.distributorId,
          contactName: d.name,
          companyName: d.companyName,
          rcNumber: d.rcNumber,
          state: d.state,
          lgaCovered: d.lgaCovered,
          storeAddress: d.storeAddress,
          status: d.status,
        },
        metrics: {
          stateFarmersCovered: stateFarmers,
        },
        announcements,
      };
    }

    throw new ForbiddenException('Partner record not linked');
  }
}
