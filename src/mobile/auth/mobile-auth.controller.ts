import { Body, Controller, Delete, Get, Patch, Post, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Request } from 'express';
import { Public } from '../../common/decorators/public.decorator';
import { RateLimit } from '../../common/guards/rate-limit.guard';
import {
  AllowIncompleteOnboarding,
  AllowPendingAccount,
  AuthedMobileAccount,
  CurrentMobileAccount,
  MobileAuthGuard,
} from '../common/mobile-auth.guard';
import {
  AssistDto,
  BiometricSettingDto,
  ClaimDto,
  CompleteOnboardingDto,
  LookupDto,
  OtpRequestDto,
  OtpVerifyDto,
  PinLoginDto,
  PinSetupDto,
  PreferencesDto,
  RefreshDto,
  RegisterStartDto,
  UpdateAvatarDto,
} from '../dto/mobile.dto';
import { MobileAuthService } from './mobile-auth.service';

export const clientIp = (req: Request) =>
  ((req.headers['x-forwarded-for'] as string) || '').split(',')[0].trim() || req.ip || 'unknown';

@ApiTags('Public Email OTP')
@Public()
@Controller('public/email-otp')
export class PublicEmailOtpController {
  constructor(private auth: MobileAuthService) {}

  @RateLimit(10, 600, 'public-email-otp-req')
  @Post('request')
  @ApiOperation({ summary: 'Send a 6-digit Email OTP before recording a public registration' })
  requestEmailOtp(@Body() body: { email: string; role?: string }, @Req() req: Request) {
    return this.auth.requestWebEmailOtp(body.email, clientIp(req));
  }

  @RateLimit(15, 600, 'public-email-otp-ver')
  @Post('verify')
  @ApiOperation({ summary: 'Verify the 6-digit Email OTP and return a short-lived emailVerificationToken' })
  verifyEmailOtp(@Body() body: { challengeId: string; code: string }, @Req() req: Request) {
    return this.auth.verifyWebEmailOtp(body.challengeId, body.code, clientIp(req));
  }
}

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
  @ApiOperation({ summary: 'Send a 6-digit OTP by SMS (when explicitly enabled) or email' })
  requestOtp(@Body() body: OtpRequestDto, @Req() req: Request) {
    return this.auth.requestOtp(body.lookupToken, body.email, clientIp(req), body.channel);
  }

  @Post('otp/verify')
  @ApiOperation({ summary: 'Verify OTP, identify database role/category, and receive session tokens' })
  verifyOtp(@Body() body: OtpVerifyDto, @Req() req: Request) {
    return this.auth.verifyOtp(body.challengeId, body.code, clientIp(req));
  }

  @Post('register/start')
  @ApiOperation({ summary: 'Start shared registration with role selection and role-based OTP delivery' })
  registerStart(@Body() body: RegisterStartDto, @Req() req: Request) {
    return this.auth.registerStart(body, clientIp(req));
  }

  @Post('pin/login')
  @ApiOperation({ summary: 'Sign in using configured access PIN after prior OTP verification' })
  pinLogin(@Body() body: PinLoginDto, @Req() req: Request) {
    return this.auth.pinLogin(body, clientIp(req));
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

  @Patch('avatar')
  @ApiOperation({ summary: 'Update the signed-in user profile avatar image' })
  updateAvatar(@CurrentMobileAccount() account: AuthedMobileAccount, @Body() body: UpdateAvatarDto) {
    return this.auth.updateAvatar(account, body.avatarUrl);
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

  @Delete()
  @ApiOperation({ summary: 'Permanently delete the signed-in account and anonymise personal data' })
  deleteAccount(@CurrentMobileAccount() account: AuthedMobileAccount) {
    return this.auth.deleteAccount(account);
  }

  @Get('security')
  @ApiOperation({ summary: 'Get PIN and biometric sign-in configuration status' })
  getSecurity(@CurrentMobileAccount() account: AuthedMobileAccount) {
    return this.auth.getSecurityStatus(account);
  }

  @Post('security/pin')
  @ApiOperation({ summary: 'Set or change optional access PIN (hashed server-side)' })
  setPin(@CurrentMobileAccount() account: AuthedMobileAccount, @Body() body: PinSetupDto) {
    return this.auth.setPin(account, body.pin, body.currentPin);
  }

  @Delete('security/pin')
  @ApiOperation({ summary: 'Disable/remove access PIN' })
  removePin(@CurrentMobileAccount() account: AuthedMobileAccount) {
    return this.auth.removePin(account);
  }

  @Patch('security/biometrics')
  @ApiOperation({ summary: 'Enable or disable biometric sign-in preference' })
  setBiometrics(@CurrentMobileAccount() account: AuthedMobileAccount, @Body() body: BiometricSettingDto) {
    return this.auth.setBiometricEnabled(account, body.enabled);
  }
}
