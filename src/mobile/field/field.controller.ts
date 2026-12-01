import { Body, Controller, Get, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Public } from '../../common/decorators/public.decorator';
import { AllowPendingAccount, AuthedMobileAccount, CurrentMobileAccount, MobileAuthGuard, MobileRoles } from '../common/mobile-auth.guard';
import { AssignWardAgentDto, FieldVisitDto, PageQueryDto } from '../dto/mobile.dto';
import { LgaCoordinatorService, WardAgentService } from './field.service';

@ApiTags('Mobile Ward Agent')
@ApiBearerAuth('JWT-auth')
@Public()
@UseGuards(MobileAuthGuard)
@MobileRoles('WARD_AGENT')
@Controller('mobile/agent')
export class WardAgentController {
  constructor(private svc: WardAgentService) {}

  @AllowPendingAccount()
  @Get('dashboard') dashboard(@CurrentMobileAccount() a: AuthedMobileAccount) {
    return this.svc.dashboard(a);
  }
  @AllowPendingAccount()
  @Get('farmers') farmers(@CurrentMobileAccount() a: AuthedMobileAccount, @Query() q: PageQueryDto) {
    return this.svc.farmers(a, q);
  }
  @AllowPendingAccount()
  @Get('farmers/:id') farmer(@CurrentMobileAccount() a: AuthedMobileAccount, @Param('id') id: string) {
    return this.svc.farmer(a, id);
  }
  @AllowPendingAccount()
  @Get('verifications') queue(@CurrentMobileAccount() a: AuthedMobileAccount, @Query() q: PageQueryDto) {
    return this.svc.queue(a, q);
  }
  @AllowPendingAccount()
  @Get('map') map(@CurrentMobileAccount() a: AuthedMobileAccount) {
    return this.svc.mapPoints(a);
  }
  @AllowPendingAccount()
  @Get('visits') visits(@CurrentMobileAccount() a: AuthedMobileAccount, @Query() q: PageQueryDto) {
    return this.svc.visits(a, q);
  }
  @Post('visits') createVisit(@CurrentMobileAccount() a: AuthedMobileAccount, @Body() body: FieldVisitDto) {
    return this.svc.createVisit(a, body);
  }
  @Post('farmers/:id/farms') createFarmerFarm(
    @CurrentMobileAccount() a: AuthedMobileAccount,
    @Param('id') farmerId: string,
    @Body() body: { name: string; commodity: string; declaredAreaHa?: number; address?: string },
  ) {
    return this.svc.createFarmerFarm(a, farmerId, body);
  }
  @Post('farms/:farmId/measurements') saveMeasurement(
    @CurrentMobileAccount() a: AuthedMobileAccount,
    @Param('farmId') farmId: string,
    @Body() body: any,
  ) {
    return this.svc.saveAgentMeasurement(a, farmId, body);
  }
}

@ApiTags('Mobile LGA Coordinator')
@ApiBearerAuth('JWT-auth')
@Public()
@UseGuards(MobileAuthGuard)
@MobileRoles('LGA_COORDINATOR')
@Controller('mobile/lga')
export class LgaCoordinatorController {
  constructor(private svc: LgaCoordinatorService) {}

  @Get('dashboard') dashboard(@CurrentMobileAccount() a: AuthedMobileAccount) {
    return this.svc.dashboard(a);
  }
  @Get('wards') wards(@CurrentMobileAccount() a: AuthedMobileAccount) {
    return this.svc.wards(a);
  }
  @Get('farmers') farmers(@CurrentMobileAccount() a: AuthedMobileAccount, @Query() q: PageQueryDto) {
    return this.svc.farmers(a, q);
  }
  @Get('agents') agents(@CurrentMobileAccount() a: AuthedMobileAccount) {
    return this.svc.agents(a);
  }
  @Post('farmers/:id/assign-agent') assignAgent(
    @CurrentMobileAccount() a: AuthedMobileAccount,
    @Param('id') farmerId: string,
    @Body() body: AssignWardAgentDto,
  ) {
    return this.svc.assignWardAgentToFarmer(a, farmerId, body);
  }

  @Patch('farms/:farmId/review') reviewFarm(
    @CurrentMobileAccount() a: AuthedMobileAccount,
    @Param('farmId') farmId: string,
    @Body() body: { decision: 'VERIFIED' | 'REJECTED'; measurementId?: string; verifiedAreaHa?: number; note?: string },
  ) {
    return this.svc.reviewFarm(a, farmId, body);
  }
}
