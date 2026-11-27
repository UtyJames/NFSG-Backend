import { Body, Controller, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Public } from '../../common/decorators/public.decorator';
import {
  AllowIncompleteOnboarding,
  AuthedMobileAccount,
  CurrentMobileAccount,
  MobileAuthGuard,
} from '../common/mobile-auth.guard';
import { ElevationProfileInput, MobileGisService, ValidatePolygonInput } from './gis.service';

@ApiTags('Mobile GIS')
@ApiBearerAuth('JWT-auth')
@Public()
@UseGuards(MobileAuthGuard)
@AllowIncompleteOnboarding()
@Controller('mobile/gis')
export class MobileGisController {
  constructor(private gis: MobileGisService) {}

  @Post('validate-polygon')
  validatePolygon(
    @CurrentMobileAccount() account: AuthedMobileAccount,
    @Body() body: ValidatePolygonInput,
  ) {
    return this.gis.validatePolygon(account, body);
  }

  @Post('elevation-profile')
  elevationProfile(@Body() body: ElevationProfileInput) {
    return this.gis.getElevationProfile(body);
  }
}
