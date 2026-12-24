import { Body, Controller, Delete, Get, Param, Patch, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Public } from '../../common/decorators/public.decorator';
import {
  AllowIncompleteOnboarding,
  AllowPendingAccount,
  AuthedMobileAccount,
  CurrentMobileAccount,
  MobileAuthGuard,
  MobileRoles,
} from '../common/mobile-auth.guard';
import { PartnerService } from './partner.service';

@ApiTags('Mobile Agro-Dealers')
@ApiBearerAuth('JWT-auth')
@Public()
@UseGuards(MobileAuthGuard)
@MobileRoles('AGRO_DEALER')
@Controller('mobile/agro-dealer')
export class AgroDealerController {
  constructor(private partnerService: PartnerService) {}

  @Get('profile')
  @AllowPendingAccount()
  @AllowIncompleteOnboarding()
  @ApiOperation({ summary: 'Get Agro-Dealer profile (including draft/pending state)' })
  getProfile(@CurrentMobileAccount() account: AuthedMobileAccount) {
    return this.partnerService.getAgroDealerProfile(account);
  }

  @Patch('profile')
  @AllowPendingAccount()
  @AllowIncompleteOnboarding()
  @ApiOperation({ summary: 'Save draft or submit Agro-Dealer profile for administrative approval' })
  updateProfile(@CurrentMobileAccount() account: AuthedMobileAccount, @Body() body: Record<string, any>) {
    return this.partnerService.updateAgroDealerProfile(account, body);
  }

  @Get('catalog')
  @AllowPendingAccount()
  @AllowIncompleteOnboarding()
  @ApiOperation({ summary: 'List Agro-Dealer store catalog items' })
  listCatalog(@CurrentMobileAccount() account: AuthedMobileAccount) {
    return this.partnerService.listAgroDealerCatalog(account);
  }

  @Post('catalog')
  @AllowPendingAccount()
  @AllowIncompleteOnboarding()
  @ApiOperation({ summary: 'Add an item to Agro-Dealer store catalog' })
  addCatalogItem(@CurrentMobileAccount() account: AuthedMobileAccount, @Body() body: Record<string, any>) {
    return this.partnerService.addAgroDealerCatalogItem(account, body);
  }

  @Patch('catalog/:itemId')
  @AllowPendingAccount()
  @AllowIncompleteOnboarding()
  @ApiOperation({ summary: 'Update an item in Agro-Dealer store catalog' })
  updateCatalogItem(
    @CurrentMobileAccount() account: AuthedMobileAccount,
    @Param('itemId') itemId: string,
    @Body() body: Record<string, any>,
  ) {
    return this.partnerService.updateAgroDealerCatalogItem(account, itemId, body);
  }

  @Delete('catalog/:itemId')
  @AllowPendingAccount()
  @AllowIncompleteOnboarding()
  @ApiOperation({ summary: 'Remove an item from Agro-Dealer store catalog' })
  deleteCatalogItem(@CurrentMobileAccount() account: AuthedMobileAccount, @Param('itemId') itemId: string) {
    return this.partnerService.deleteAgroDealerCatalogItem(account, itemId);
  }

  @Get('dashboard')
  @AllowPendingAccount()
  @AllowIncompleteOnboarding()
  @ApiOperation({ summary: 'Operational dashboard for Agro-Dealers' })
  dashboard(@CurrentMobileAccount() account: AuthedMobileAccount) {
    return this.partnerService.getAgroDealerDashboard(account);
  }
}
