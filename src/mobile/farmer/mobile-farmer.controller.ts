import { Body, Controller, Delete, Get, Param, Patch, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Public } from '../../common/decorators/public.decorator';
import {
  AllowIncompleteOnboarding,
  AuthedMobileAccount,
  CurrentMobileAccount,
  MobileAuthGuard,
  MobileRoles,
} from '../common/mobile-auth.guard';
import {
  BvnDto,
  CreateFarmDto,
  FarmerProfileUpdateDto,
  FarmerRegisterDto,
  FarmerRespondBookingDto,
  MeasurementDto,
  NinDto,
  UpdateFarmDto,
} from '../dto/mobile.dto';
import { MobileFarmerService } from './mobile-farmer.service';

@ApiTags('Mobile Farmer')
@ApiBearerAuth('JWT-auth')
@Public()
@UseGuards(MobileAuthGuard)
@MobileRoles('FARMER')
@Controller('mobile/farmer')
export class MobileFarmerController {
  constructor(private svc: MobileFarmerService) {}

  @Post('register')
  @AllowIncompleteOnboarding()
  register(@CurrentMobileAccount() a: AuthedMobileAccount, @Body() body: FarmerRegisterDto) {
    return this.svc.register(a, body);
  }

  @Get('profile')
  @AllowIncompleteOnboarding()
  profile(@CurrentMobileAccount() a: AuthedMobileAccount) {
    return this.svc.getProfile(a);
  }

  @Patch('profile')
  update(@CurrentMobileAccount() a: AuthedMobileAccount, @Body() body: FarmerProfileUpdateDto) {
    return this.svc.updateProfile(a, body);
  }

  @Post('identity/nin')
  nin(@CurrentMobileAccount() a: AuthedMobileAccount, @Body() body: NinDto) {
    return this.svc.submitNin(a, body.nin);
  }

  @Post('identity/bvn')
  bvn(@CurrentMobileAccount() a: AuthedMobileAccount, @Body() body: BvnDto) {
    return this.svc.submitBvn(a, body.bvn);
  }

  @Get('farms')
  farms(@CurrentMobileAccount() a: AuthedMobileAccount) {
    return this.svc.listFarms(a);
  }

  @Post('farms')
  createFarm(@CurrentMobileAccount() a: AuthedMobileAccount, @Body() body: CreateFarmDto) {
    return this.svc.createFarm(a, body);
  }

  @Get('farms/:id')
  farm(@CurrentMobileAccount() a: AuthedMobileAccount, @Param('id') id: string) {
    return this.svc.getFarm(a, id);
  }

  @Patch('farms/:id')
  updateFarm(@CurrentMobileAccount() a: AuthedMobileAccount, @Param('id') id: string, @Body() body: UpdateFarmDto) {
    return this.svc.updateFarm(a, id, body);
  }

  @Delete('farms/:id')
  deleteFarm(@CurrentMobileAccount() a: AuthedMobileAccount, @Param('id') id: string) {
    return this.svc.deleteFarm(a, id);
  }

  @Post('farms/:id/measurements')
  measure(@CurrentMobileAccount() a: AuthedMobileAccount, @Param('id') id: string, @Body() body: MeasurementDto) {
    return this.svc.addMeasurement(a, id, body);
  }

  @Post('farms/:id/submit')
  submit(@CurrentMobileAccount() a: AuthedMobileAccount, @Param('id') id: string) {
    return this.svc.submitFarm(a, id);
  }

  @Get('bookings')
  bookings(@CurrentMobileAccount() a: AuthedMobileAccount) {
    return this.svc.listVisitBookings(a);
  }

  @Patch('bookings/:id/respond')
  respondBooking(
    @CurrentMobileAccount() a: AuthedMobileAccount,
    @Param('id') id: string,
    @Body() body: FarmerRespondBookingDto,
  ) {
    return this.svc.respondToVisitBooking(a, id, body);
  }
}
