import { Body, Controller, Get, Patch, UseGuards } from '@nestjs/common';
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

  @Get('dashboard')
  @ApiOperation({ summary: 'Operational dashboard for approved Agro-Dealers' })
  dashboard(@CurrentMobileAccount() account: AuthedMobileAccount) {
    return this.partnerService.getAgroDealerDashboard(account);
  }
}
