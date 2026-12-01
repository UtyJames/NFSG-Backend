import { Body, Controller, Delete, ForbiddenException, Get, Param, Patch, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Public } from '../../common/decorators/public.decorator';
import { PrismaService } from '../../prisma/prisma.service';
import {
  AllowIncompleteOnboarding,
  AllowPendingAccount,
  AuthedMobileAccount,
  CurrentMobileAccount,
  MobileAuthGuard,
  MobileRoles,
  ieq,
} from '../common/mobile-auth.guard';
import { PartnerService } from './partner.service';

@ApiTags('Mobile Partners (Suppliers & Distributors)')
@ApiBearerAuth('JWT-auth')
@Public()
@UseGuards(MobileAuthGuard)
@MobileRoles('SUPPLIER', 'DISTRIBUTOR')
@Controller('mobile/partner')
export class MobilePartnerController {
  constructor(
    private prisma: PrismaService,
    private partnerService: PartnerService,
  ) {}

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
      const [totalFarmers, products] = await Promise.all([
        this.prisma.farmer.count({ where: { status: 'APPROVED' } }),
        this.prisma.supplierProduct.findMany({
          where: { supplierId: s.id },
          orderBy: { createdAt: 'desc' },
        }),
      ]);
      return {
        category: 'SUPPLIER',
        profile: {
          partnerId: s.supplierId,
          supplierType: s.supplierType,
          contactName: s.repName,
          companyName: s.companyName,
          rcNumber: s.rcNumber,
          inputAvailable: s.inputAvailable,
          address: s.address,
          state: s.state,
          lga: s.lga,
          description: s.description,
          logoUrl: s.logoUrl,
          status: s.status,
        },
        products,
        metrics: {
          approvedFarmersNetwork: totalFarmers,
          totalProducts: products.length,
          approvedProducts: products.filter((p) => p.status === 'APPROVED').length,
          pendingProducts: products.filter((p) => p.status === 'PENDING' || p.status === 'INFO_REQUESTED').length,
        },
        announcements,
      };
    }

    if (account.role === 'DISTRIBUTOR' && account.distributor) {
      const d = account.distributor;
      const stateFarmers = await this.prisma.farmer.count({
        where: { state: ieq(d.state || ''), status: 'APPROVED' },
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

  @Get('supplier/profile')
  @MobileRoles('SUPPLIER')
  @AllowPendingAccount()
  @AllowIncompleteOnboarding()
  getSupplierProfile(@CurrentMobileAccount() account: AuthedMobileAccount) {
    return this.partnerService.getSupplierProfile(account);
  }

  @Patch('supplier/profile')
  @MobileRoles('SUPPLIER')
  @AllowPendingAccount()
  @AllowIncompleteOnboarding()
  updateSupplierProfile(@CurrentMobileAccount() account: AuthedMobileAccount, @Body() body: Record<string, any>) {
    return this.partnerService.updateSupplierProfile(account, body);
  }

  @Get('supplier/products')
  @MobileRoles('SUPPLIER')
  @AllowPendingAccount()
  @AllowIncompleteOnboarding()
  listSupplierProducts(@CurrentMobileAccount() account: AuthedMobileAccount) {
    return this.partnerService.listSupplierProducts(account);
  }

  @Post('supplier/products')
  @MobileRoles('SUPPLIER')
  @AllowPendingAccount()
  @AllowIncompleteOnboarding()
  createSupplierProduct(@CurrentMobileAccount() account: AuthedMobileAccount, @Body() body: Record<string, any>) {
    return this.partnerService.createSupplierProduct(account, body);
  }

  @Patch('supplier/products/:id')
  @MobileRoles('SUPPLIER')
  @AllowPendingAccount()
  @AllowIncompleteOnboarding()
  updateSupplierProduct(
    @CurrentMobileAccount() account: AuthedMobileAccount,
    @Param('id') id: string,
    @Body() body: Record<string, any>,
  ) {
    return this.partnerService.updateSupplierProduct(account, id, body);
  }

  @Delete('supplier/products/:id')
  @MobileRoles('SUPPLIER')
  @AllowPendingAccount()
  @AllowIncompleteOnboarding()
  deleteSupplierProduct(@CurrentMobileAccount() account: AuthedMobileAccount, @Param('id') id: string) {
    return this.partnerService.deleteSupplierProduct(account, id);
  }
}
