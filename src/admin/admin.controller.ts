import {
  Post,
  Body,
  Controller,
  ForbiddenException,
  Get,
  Param,
  Patch,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AdminRole, AdminUser } from '@prisma/client';
import { AdminService } from './admin.service';
import { RegistrationsFilterDto, UpdateStatusDto } from './dto/admin.dto';
import { CurrentUser } from '../common/decorators/current-user.decorator';

@ApiTags('Admin Management')
@ApiBearerAuth('JWT-auth')
@Controller('admin')
export class AdminController {
  constructor(private adminService: AdminService) {}

  @Get('dashboard')
  @ApiOperation({ summary: 'Get admin dashboard statistics' })
  getDashboardStats() {
    return this.adminService.getDashboardStats();
  }

  @Get('registrations')
  @ApiOperation({ summary: 'List and filter all registrations (farmers, suppliers, distributors, lga-coordinators, ward-agents)' })
  listRegistrations(@Query() query: RegistrationsFilterDto) {
    return this.adminService.listRegistrations(query);
  }

  @Get('registrations/:type/:id')
  @ApiOperation({ summary: 'Get specific registration details by type and ID' })
  getRegistration(
    @Param('type') type: 'farmer' | 'supplier' | 'distributor' | 'lga-coordinator' | 'ward-agent' | 'agro-dealer' | 'off-taker',
    @Param('id') id: string,
  ) {
    return this.adminService.getRegistration(type, id);
  }

  @Patch('registrations/:type/:id')
  @ApiOperation({ summary: 'Update registration details (Admin)' })
  updateRegistration(
    @Param('type') type: 'farmer' | 'supplier' | 'distributor' | 'lga-coordinator' | 'ward-agent' | 'agro-dealer' | 'off-taker',
    @Param('id') id: string,
    @Body() body: Record<string, any>,
    @CurrentUser() user: Partial<AdminUser>,
  ) {
    if (!user || (user.role !== AdminRole.SUPER_ADMIN && user.role !== AdminRole.STAFF)) {
      throw new ForbiddenException('Admin privileges required');
    }
    return this.adminService.updateRegistration(type, id, body);
  }

  @Patch('registrations/:type/:id/status')
  @ApiOperation({ summary: 'Update registration status (approve, reject, request info)' })
  updateStatus(
    @Param('type') type: 'farmer' | 'supplier' | 'distributor' | 'lga-coordinator' | 'ward-agent' | 'agro-dealer' | 'off-taker',
    @Param('id') id: string,
    @Body() body: UpdateStatusDto,
  ) {
    return this.adminService.updateStatus(type, id, body);
  }

  @Patch('registrations/farmer/:id/credentials')
  @ApiOperation({ summary: 'Independently approve, reject, or reset farmer NIN, BVN, email, or record-claim credentials' })
  reviewFarmerCredential(
    @Param('id') id: string,
    @Body() body: { field: 'nin' | 'bvn' | 'email' | 'claim'; decision: 'VERIFIED' | 'REJECTED' | 'FAILED' | 'PENDING'; note?: string },
    @CurrentUser() user: Partial<AdminUser>,
  ) {
    if (!user || (user.role !== AdminRole.SUPER_ADMIN && user.role !== AdminRole.STAFF)) {
      throw new ForbiddenException('Admin privileges required');
    }
    return this.adminService.reviewFarmerCredential(id, body);
  }

  @Get('supplier-products')
  @ApiOperation({ summary: 'List supplier products for separate product approval' })
  listSupplierProducts(
    @Query('status') status?: string,
    @Query('supplierId') supplierId?: string,
    @Query('search') search?: string,
  ) {
    return this.adminService.listSupplierProducts({ status, supplierId, search });
  }

  @Patch('supplier-products/:id/status')
  @ApiOperation({ summary: 'Approve, decline, or request info for an individual supplier product' })
  updateSupplierProductStatus(
    @Param('id') id: string,
    @Body() body: UpdateStatusDto,
  ) {
    return this.adminService.updateSupplierProductStatus(id, body.status, body.note);
  }

  @Get('procurement-requests')
  @ApiOperation({ summary: 'List Off-Taker procurement requests' })
  listProcurementRequests(
    @Query('status') status?: string,
    @Query('search') search?: string,
  ) {
    return this.adminService.listProcurementRequests({ status, search });
  }

  @Patch('procurement-requests/:id/status')
  @ApiOperation({ summary: 'Update procurement request status and internal review note' })
  updateProcurementRequestStatus(
    @Param('id') id: string,
    @Body() body: { status: string; adminNote?: string },
  ) {
    return this.adminService.updateProcurementRequestStatus(id, body.status, body.adminNote);
  }

  @Post('procurement-requests/:id/retry-email')
  @ApiOperation({ summary: 'Retry sending procurement request email to dpo@farmerssupportgroup.com' })
  retryProcurementRequestEmail(@Param('id') id: string) {
    return this.adminService.retryProcurementRequestEmail(id);
  }
  
  @Post('farmers/bulk-upload')
  @ApiOperation({ summary: 'Bulk upload farmers from Excel dataset (Super Admin)' })
  bulkUploadFarmers(
    @Body() body: { records: any[] },
    @CurrentUser() user: Partial<AdminUser>,
  ) {
    if (!user || user.role !== AdminRole.SUPER_ADMIN) {
      throw new ForbiddenException('Only Lead Administrators can bulk upload farmers');
    }
    return this.adminService.bulkUploadFarmers(body.records || []);
  }

  @Get('visit-assignments')
  @ApiOperation({ summary: 'List all farm visit activity assignments' })
  listVisitAssignments(
    @Query('status') status?: string,
    @Query('state') state?: string,
    @Query('lga') lga?: string,
    @Query('wardAgentId') wardAgentId?: string,
  ) {
    return this.adminService.listVisitAssignments({ status, state, lga, wardAgentId });
  }

  @Post('visit-assignments')
  @ApiOperation({ summary: 'Assign a ward agent to a farmer with an activity name, objectives, and date' })
  createVisitAssignment(
    @Body()
    body: {
      activityName: string;
      wardAgentId: string;
      farmerId: string;
      farmId?: string;
      scheduledDate: string;
      timeSlot?: string;
      purpose?: string;
      objectives?: string[];
      note?: string;
      assignedByName?: string;
    },
  ) {
    return this.adminService.createVisitAssignment(body);
  }

  @Patch('visit-assignments/:id/review-reschedule')
  @ApiOperation({ summary: 'Approve or decline a ward agent reschedule request for a farm activity' })
  reviewVisitAssignmentReschedule(
    @Param('id') id: string,
    @Body() body: { decision: 'APPROVE' | 'DECLINE'; note?: string; cancelActivity?: boolean },
  ) {
    return this.adminService.reviewVisitAssignmentReschedule(id, body);
  }

  @Get('charts')
  @ApiOperation({ summary: 'Get chart data: state breakdowns and type ratio' })
  getChartData() {
    return this.adminService.getChartData();
  }

  @Get('farms')
  @ApiOperation({ summary: 'List mapped farms for verification and approval' })
  listFarms(
    @Query('status') status?: string,
    @Query('search') search?: string,
    @Query('state') state?: string,
    @Query('lga') lga?: string,
  ) {
    return this.adminService.listFarms({ status, search, state, lga });
  }

  @Get('farms/:id')
  @ApiOperation({ summary: 'Get mapped farm details, agent attribution, photos, and polygon' })
  getFarmDetail(@Param('id') id: string) {
    return this.adminService.getFarmDetail(id);
  }

  @Patch('farms/:id/review')
  @ApiOperation({ summary: 'Approve or reject a mapped farm' })
  reviewFarm(
    @Param('id') id: string,
    @Body() body: { decision: 'VERIFIED' | 'REJECTED' | 'UNDER_REVIEW'; verifiedAreaHa?: number; note?: string; measurementId?: string; approvedSource?: 'FARMER' | 'AGENT' },
  ) {
    return this.adminService.reviewFarm(id, body);
  }
}
