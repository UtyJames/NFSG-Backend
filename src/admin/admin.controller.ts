import {
  Post,
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AdminService } from './admin.service';
import { RegistrationsFilterDto, UpdateStatusDto } from './dto/admin.dto';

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
  @ApiOperation({ summary: 'Update registration details (Super Admin)' })
  updateRegistration(
    @Param('type') type: 'farmer' | 'supplier' | 'distributor' | 'lga-coordinator' | 'ward-agent' | 'agro-dealer' | 'off-taker',
    @Param('id') id: string,
    @Body() body: Record<string, any>,
  ) {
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
  @ApiOperation({ summary: 'Bulk upload farmers from Excel dataset' })
  bulkUploadFarmers(@Body() body: { records: any[] }) {
    return this.adminService.bulkUploadFarmers(body.records || []);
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
