import { Body, Controller, Get, Patch, Post, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Request } from 'express';
import { Public } from '../../common/decorators/public.decorator';
import {
  AllowIncompleteOnboarding,
  AllowPendingAccount,
  AuthedMobileAccount,
  CurrentMobileAccount,
  MobileAuthGuard,
} from '../common/mobile-auth.guard';
import {
  AssistDto,
  ClaimDto,
  CompleteOnboardingDto,
  LookupDto,
  OtpRequestDto,
  OtpVerifyDto,
  PreferencesDto,
  RefreshDto,
} from '../dto/mobile.dto';
import { MobileAuthService } from './mobile-auth.service';

export const clientIp = (req: Request) =>
  ((req.headers['x-forwarded-for'] as string) || '').split(',')[0].trim() || req.ip || 'unknown';

@ApiTags('Mobile Auth')
@Public()
@Controller('mobile/auth')
export class MobileAuthController {
  constructor(private auth: MobileAuthService) {}

  @Post('lookup')
  @ApiOperation({ summary: 'Start a neutral identity challenge (never reveals whether a contact exists)' })
  lookup(@Body() body: LookupDto, @Req() req: Request) {
    return this.auth.lookup(body, clientIp(req));
  }

  @Post('otp/request')
  @ApiOperation({ summary: 'Send a 6-digit OTP by SMS (when configured) or email' })
  requestOtp(@Body() body: OtpRequestDto, @Req() req: Request) {
    return this.auth.requestOtp(body.lookupToken, body.email, clientIp(req));
  }

  @Post('otp/verify')
  @ApiOperation({ summary: 'Verify OTP, identify database role/category, and receive session tokens' })
  verifyOtp(@Body() body: OtpVerifyDto, @Req() req: Request) {
    return this.auth.verifyOtp(body.challengeId, body.code, clientIp(req));
  }

  @Post('refresh')
  @ApiOperation({ summary: 'Rotate refresh token' })
  refresh(@Body() body: RefreshDto) {
    return this.auth.refresh(body.refreshToken);
  }

  @Post('logout')
  logout(@Body() body: RefreshDto) {
    return this.auth.logout(body.refreshToken);
  }
}

@ApiTags('Mobile Me')
@ApiBearerAuth('JWT-auth')
@Public()
@UseGuards(MobileAuthGuard)
@AllowPendingAccount()
@AllowIncompleteOnboarding()
@Controller('mobile/me')
export class MobileMeController {
  constructor(private auth: MobileAuthService) {}

  @Get()
  @ApiOperation({ summary: 'Current mobile session, verified database role, assignment and onboarding state' })
  me(@CurrentMobileAccount() account: AuthedMobileAccount) {
    return this.auth.getSession(account);
  }

  @Get('onboarding')
  @ApiOperation({ summary: 'Role-specific onboarding completion checklist and missing requirements' })
  onboarding(@CurrentMobileAccount() account: AuthedMobileAccount) {
    return this.auth.getOnboardingStatus(account);
  }

  @Patch('preferences')
  preferences(@CurrentMobileAccount() account: AuthedMobileAccount, @Body() body: PreferencesDto) {
    return this.auth.updatePreferences(account, body.dashboardPrefs);
  }

  @Post('claim')
  @ApiOperation({ summary: 'Prove ownership of an existing farmer record with NIN, VIN, or Member ID' })
  claim(@CurrentMobileAccount() account: AuthedMobileAccount, @Body() body: ClaimDto) {
    return this.auth.claim(account, body.idNumber, body.nin, body.phoneNumber);
  }

  @Post('claim/assist')
  @ApiOperation({ summary: 'Request administrative assistance linking an existing record' })
  assist(@CurrentMobileAccount() account: AuthedMobileAccount, @Body() body: AssistDto) {
    return this.auth.requestAssistance(account, body.note);
  }

  @Post('onboarding/complete')
  @ApiOperation({ summary: 'Complete role-specific onboarding without altering verified database role' })
  completeOnboarding(@CurrentMobileAccount() account: AuthedMobileAccount, @Body() body: CompleteOnboardingDto) {
    return this.auth.completeOnboarding(account, body);
  }
}
