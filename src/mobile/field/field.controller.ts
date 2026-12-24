import { Body, Controller, Get, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Public } from '../../common/decorators/public.decorator';
import { AllowPendingAccount, AuthedMobileAccount, CurrentMobileAccount, MobileAuthGuard, MobileRoles } from '../common/mobile-auth.guard';
import {
  AgentUpdateBookingDto,
  AppendVisitPhotosDto,
  ApproveCloseActivityDto,
  AssignWardAgentDto,
  CoordinatorActivityNoteDto,
  CreateActivityAssignmentDto,
  CreateVisitBookingDto,
  FieldVisitDto,
  PageQueryDto,
  ReviewGeoMappingDto,
  ReviewRescheduleDto,
} from '../dto/mobile.dto';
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
  @Get('operations') operations(@CurrentMobileAccount() a: AuthedMobileAccount) {
    return this.svc.operations(a);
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
  @AllowPendingAccount()
  @Patch('visits/:id/photos') appendVisitPhotos(
    @CurrentMobileAccount() a: AuthedMobileAccount,
    @Param('id') id: string,
    @Body() body: AppendVisitPhotosDto,
  ) {
    return this.svc.appendVisitPhotos(a, id, body.photos);
  }
  @AllowPendingAccount()
  @Get('bookings') bookings(@CurrentMobileAccount() a: AuthedMobileAccount) {
    return this.svc.listBookings(a);
  }
  @AllowPendingAccount()
  @Post('bookings') createBooking(
    @CurrentMobileAccount() a: AuthedMobileAccount,
    @Body() body: CreateVisitBookingDto,
  ) {
    return this.svc.createBooking(a, body);
  }
  @AllowPendingAccount()
  @Patch('bookings/:id') updateBooking(
    @CurrentMobileAccount() a: AuthedMobileAccount,
    @Param('id') id: string,
    @Body() body: AgentUpdateBookingDto,
  ) {
    return this.svc.updateBooking(a, id, body);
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
  @Get('agents/:id') agentDetail(@CurrentMobileAccount() a: AuthedMobileAccount, @Param('id') id: string) {
    return this.svc.agentDetail(a, id);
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

  @AllowPendingAccount()
  @Get('assignments') listAssignments(@CurrentMobileAccount() a: AuthedMobileAccount) {
    return this.svc.listActivityAssignments(a);
  }

  @AllowPendingAccount()
  @Post('assignments') createAssignment(
    @CurrentMobileAccount() a: AuthedMobileAccount,
    @Body() body: CreateActivityAssignmentDto,
  ) {
    return this.svc.createActivityAssignment(a, body);
  }

  @AllowPendingAccount()
  @Patch('assignments/:id/review-reschedule') reviewReschedule(
    @CurrentMobileAccount() a: AuthedMobileAccount,
    @Param('id') id: string,
    @Body() body: ReviewRescheduleDto,
  ) {
    return this.svc.reviewAssignmentReschedule(a, id, body);
  }

  @AllowPendingAccount()
  @Patch('assignments/:id/cancel') cancelAssignment(
    @CurrentMobileAccount() a: AuthedMobileAccount,
    @Param('id') id: string,
    @Body() body: { note?: string },
  ) {
    return this.svc.cancelActivityAssignment(a, id, body?.note);
  }

  @AllowPendingAccount()
  @Post('assignments/:id/notes') addAssignmentNote(
    @CurrentMobileAccount() a: AuthedMobileAccount,
    @Param('id') id: string,
    @Body() body: CoordinatorActivityNoteDto,
  ) {
    return this.svc.addAssignmentNote(a, id, body.note);
  }

  @AllowPendingAccount()
  @Patch('assignments/:id/review-geomapping') reviewAssignmentGeoMapping(
    @CurrentMobileAccount() a: AuthedMobileAccount,
    @Param('id') id: string,
    @Body() body: ReviewGeoMappingDto,
  ) {
    return this.svc.reviewAssignmentGeoMapping(a, id, body);
  }

  @AllowPendingAccount()
  @Patch('assignments/:id/approve-close') approveAndCloseAssignment(
    @CurrentMobileAccount() a: AuthedMobileAccount,
    @Param('id') id: string,
    @Body() body: ApproveCloseActivityDto,
  ) {
    return this.svc.approveAndCloseAssignment(a, id, body?.note);
  }
}
