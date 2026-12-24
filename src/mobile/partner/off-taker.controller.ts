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

@ApiTags('Mobile Off-Takers')
@ApiBearerAuth('JWT-auth')
@Public()
@UseGuards(MobileAuthGuard)
@MobileRoles('OFF_TAKER')
@Controller('mobile/off-taker')
export class OffTakerController {
  constructor(private partnerService: PartnerService) {}

  @Get('profile')
  @AllowPendingAccount()
  @AllowIncompleteOnboarding()
  @ApiOperation({ summary: 'Get Off-Taker company profile, warehouses, and commodity requirements' })
  getProfile(@CurrentMobileAccount() account: AuthedMobileAccount) {
    return this.partnerService.getOffTakerProfile(account);
  }

  @Patch('profile')
  @AllowPendingAccount()
  @AllowIncompleteOnboarding()
  @ApiOperation({ summary: 'Save draft or submit Off-Taker company profile for approval' })
  updateProfile(@CurrentMobileAccount() account: AuthedMobileAccount, @Body() body: Record<string, any>) {
    return this.partnerService.updateOffTakerProfile(account, body);
  }

  @Post('warehouses')
  @AllowPendingAccount()
  @AllowIncompleteOnboarding()
  addWarehouse(@CurrentMobileAccount() account: AuthedMobileAccount, @Body() body: Record<string, any>) {
    return this.partnerService.addWarehouse(account, body);
  }

  @Delete('warehouses/:id')
  @AllowPendingAccount()
  @AllowIncompleteOnboarding()
  deleteWarehouse(@CurrentMobileAccount() account: AuthedMobileAccount, @Param('id') id: string) {
    return this.partnerService.deleteWarehouse(account, id);
  }

  @Post('commodity-requirements')
  @AllowPendingAccount()
  @AllowIncompleteOnboarding()
  addCommodityRequirement(@CurrentMobileAccount() account: AuthedMobileAccount, @Body() body: Record<string, any>) {
    return this.partnerService.addCommodityRequirement(account, body);
  }

  @Delete('commodity-requirements/:id')
  @AllowPendingAccount()
  @AllowIncompleteOnboarding()
  deleteCommodityRequirement(@CurrentMobileAccount() account: AuthedMobileAccount, @Param('id') id: string) {
    return this.partnerService.deleteCommodityRequirement(account, id);
  }

  @Get('procurement-requests')
  @AllowPendingAccount()
  @AllowIncompleteOnboarding()
  @ApiOperation({ summary: 'List Off-Taker procurement requests' })
  listRequests(@CurrentMobileAccount() account: AuthedMobileAccount) {
    return this.partnerService.listProcurementRequests(account);
  }

  @Post('procurement-requests')
  @ApiOperation({ summary: 'Submit a procurement request and email dpo@farmerssupportgroup.com' })
  createRequest(@CurrentMobileAccount() account: AuthedMobileAccount, @Body() body: Record<string, any>) {
    return this.partnerService.createProcurementRequest(account, body);
  }

  @Patch('procurement-requests/:id/cancel')
  @AllowPendingAccount()
  @AllowIncompleteOnboarding()
  @ApiOperation({ summary: 'Cancel an active procurement request' })
  cancelRequest(@CurrentMobileAccount() account: AuthedMobileAccount, @Param('id') id: string) {
    return this.partnerService.cancelProcurementRequest(account, id);
  }

  @Post('procurement-requests/:id/retry-email')
  retryEmail(@CurrentMobileAccount() account: AuthedMobileAccount, @Param('id') id: string) {
    return this.partnerService.retryProcurementEmail(account, id);
  }

  @Get('dashboard')
  @AllowPendingAccount()
  @AllowIncompleteOnboarding()
  @ApiOperation({ summary: 'Operational dashboard for Off-Takers' })
  dashboard(@CurrentMobileAccount() account: AuthedMobileAccount) {
    return this.partnerService.getOffTakerDashboard(account);
  }
}
