import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { MailService } from '../mail/mail.service';
import { RegistrationsFilterDto, UpdateStatusDto } from './dto/admin.dto';
import { RegistrationStatus } from '@prisma/client';
import { generateId, generateVerificationCode } from '../common/utils/id.util';

type RegistrationType = 'farmer' | 'supplier' | 'distributor' | 'lga-coordinator' | 'ward-agent' | 'agro-dealer' | 'off-taker';

@Injectable()
export class AdminService {
  constructor(
    private prisma: PrismaService,
    private mail: MailService,
  ) {}

  // ------- Dashboard Metrics -----------------------------------------------

  async getDashboardStats() {
    const [farmers, suppliers, distributors, lgaCoordinators, wardAgents, agroDealers, offTakers, pendingProducts, openProcurement] = await Promise.all([
      this.prisma.farmer.groupBy({ by: ['status'], _count: { _all: true } }),
      this.prisma.supplier.groupBy({ by: ['status'], _count: { _all: true } }),
      this.prisma.distributor.groupBy({ by: ['status'], _count: { _all: true } }),
      this.prisma.lgaCoordinator.groupBy({ by: ['status'], _count: { _all: true } }),
      this.prisma.wardAgent.groupBy({ by: ['status'], _count: { _all: true } }),
      this.prisma.agroDealer.groupBy({ by: ['status'], _count: { _all: true } }),
      this.prisma.offTaker.groupBy({ by: ['status'], _count: { _all: true } }),
      this.prisma.supplierProduct.count({ where: { status: 'PENDING' } }),
      this.prisma.procurementRequest.count({ where: { status: { in: ['SUBMITTED', 'UNDER_REVIEW'] } } }),
    ]);

    const toMap = (groups: { status: RegistrationStatus; _count: { _all: number } }[]) => ({
      total: groups.reduce((s, g) => s + g._count._all, 0),
      pending: groups.find(g => g.status === 'PENDING')?._count._all || 0,
      approved: groups.find(g => g.status === 'APPROVED')?._count._all || 0,
      declined: groups.find(g => g.status === 'DECLINED')?._count._all || 0,
      infoRequested: groups.find(g => g.status === 'INFO_REQUESTED')?._count._all || 0,
    });

    return {
      farmers: toMap(farmers),
      suppliers: toMap(suppliers),
      distributors: toMap(distributors),
      lgaCoordinators: toMap(lgaCoordinators),
      wardAgents: toMap(wardAgents),
      agroDealers: toMap(agroDealers),
      offTakers: toMap(offTakers),
      pendingProducts,
      openProcurement,
    };
  }

  // ------- List All Registrations (paginated + filtered) -------------------

  async listRegistrations(filter: RegistrationsFilterDto) {
    const page = filter.page ?? 1;
    const limit = Math.min(filter.limit ?? 20, 100);
    const skip = (page - 1) * limit;

    const types: RegistrationType[] = filter.type
      ? [filter.type]
      : ['farmer', 'supplier', 'distributor', 'lga-coordinator', 'ward-agent', 'agro-dealer', 'off-taker'];

    // Run count and paginated data fetches in parallel
    const [countResults, pagedResults] = await Promise.all([
      Promise.all(types.map(type => this.countType(type, filter))),
      Promise.all(types.map(type => this.queryType(type, filter, skip, limit))),
    ]);

    const total = countResults.reduce((s, c) => s + c, 0);

    const results: unknown[] = [];
    for (let i = 0; i < types.length; i++) {
      results.push(...pagedResults[i].map(r => ({ ...r, _type: types[i] })));
    }

    // Sort combined results by createdAt desc
    results.sort((a: any, b: any) =>
      new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
    );

    return {
      data: results.slice(0, limit),
      page,
      limit,
      total,
    };
  }

  private async countType(type: RegistrationType, filter: RegistrationsFilterDto): Promise<number> {
    const where: Record<string, unknown> = {};
    if (filter.status) where.status = filter.status;

    switch (type) {
      case 'farmer': {
        if (filter.state) where.state = { equals: filter.state, mode: "insensitive" };
        if (filter.lga) where.lga = { equals: filter.lga, mode: "insensitive" };
        if (filter.search) {
          where.OR = [
            { fullName: { contains: filter.search, mode: "insensitive" } },
            { memberId: { contains: filter.search, mode: "insensitive" } },
            { phoneNumber: { contains: filter.search } },
          ];
        }
        return this.prisma.farmer.count({ where });
      }
      case 'supplier': {
        if (filter.state) where.address = { contains: filter.state, mode: "insensitive" };
        if (filter.lga) where.address = { contains: filter.lga, mode: "insensitive" };
        if (filter.search) {
          where.OR = [
            { repName: { contains: filter.search, mode: "insensitive" } },
            { companyName: { contains: filter.search, mode: "insensitive" } },
            { supplierId: { contains: filter.search, mode: "insensitive" } },
            { phoneNumber: { contains: filter.search } },
          ];
        }
        return this.prisma.supplier.count({ where });
      }
      case 'distributor': {
        if (filter.state) where.state = { equals: filter.state, mode: "insensitive" };
        if (filter.lga) where.lgaCovered = { contains: filter.lga, mode: "insensitive" };
        if (filter.search) {
          where.OR = [
            { name: { contains: filter.search, mode: "insensitive" } },
            { companyName: { contains: filter.search, mode: "insensitive" } },
            { distributorId: { contains: filter.search, mode: "insensitive" } },
            { phoneNumber: { contains: filter.search } },
          ];
        }
        return this.prisma.distributor.count({ where });
      }
      case 'lga-coordinator': {
        if (filter.state) where.state = { equals: filter.state, mode: "insensitive" };
        if (filter.lga) where.lgaJurisdiction = { equals: filter.lga, mode: "insensitive" };
        if (filter.search) {
          where.OR = [
            { fullName: { contains: filter.search, mode: "insensitive" } },
            { coordinatorId: { contains: filter.search, mode: "insensitive" } },
            { phoneNumber: { contains: filter.search } },
            { nin: { contains: filter.search } },
          ];
        }
        return this.prisma.lgaCoordinator.count({ where });
      }
      case 'ward-agent': {
        if (filter.state) where.state = { equals: filter.state, mode: "insensitive" };
        if (filter.lga) where.lgaJurisdiction = { equals: filter.lga, mode: "insensitive" };
        if (filter.search) {
          where.OR = [
            { fullName: { contains: filter.search, mode: "insensitive" } },
            { agentId: { contains: filter.search, mode: "insensitive" } },
            { phoneNumber: { contains: filter.search } },
            { nin: { contains: filter.search } },
          ];
        }
        return this.prisma.wardAgent.count({ where });
      }
      case 'agro-dealer': {
        if (filter.state) where.state = { equals: filter.state, mode: 'insensitive' };
        if (filter.lga) where.lga = { equals: filter.lga, mode: 'insensitive' };
        if (filter.search) {
          where.OR = [
            { businessName: { contains: filter.search, mode: 'insensitive' } },
            { ownerName: { contains: filter.search, mode: 'insensitive' } },
            { agroDealerId: { contains: filter.search, mode: 'insensitive' } },
            { phoneNumber: { contains: filter.search } },
          ];
        }
        return this.prisma.agroDealer.count({ where });
      }
      case 'off-taker': {
        if (filter.state) where.state = { equals: filter.state, mode: 'insensitive' };
        if (filter.lga) where.lga = { equals: filter.lga, mode: 'insensitive' };
        if (filter.search) {
          where.OR = [
            { companyName: { contains: filter.search, mode: 'insensitive' } },
            { contactName: { contains: filter.search, mode: 'insensitive' } },
            { offTakerId: { contains: filter.search, mode: 'insensitive' } },
            { phoneNumber: { contains: filter.search } },
          ];
        }
        return this.prisma.offTaker.count({ where });
      }
      default:
        return 0;
    }
  }

  private async queryType(
    type: RegistrationType,
    filter: RegistrationsFilterDto,
    skip: number,
    take: number,
  ) {
    const where: Record<string, unknown> = {};
    if (filter.status) where.status = filter.status;

    switch (type) {
      case 'farmer': {
        if (filter.state) where.state = { equals: filter.state, mode: 'insensitive' };
        if (filter.lga) where.lga = { equals: filter.lga, mode: 'insensitive' };
        if (filter.search) {
          where.OR = [
            { fullName: { contains: filter.search, mode: 'insensitive' } },
            { memberId: { contains: filter.search, mode: 'insensitive' } },
            { phoneNumber: { contains: filter.search } },
          ];
        }
        return this.prisma.farmer.findMany({ where, skip, take, orderBy: { createdAt: 'desc' } });
      }
      case 'supplier': {
        if (filter.state) where.address = { contains: filter.state, mode: 'insensitive' };
        if (filter.lga) where.address = { contains: filter.lga, mode: 'insensitive' };
        if (filter.search) {
          where.OR = [
            { repName: { contains: filter.search, mode: 'insensitive' } },
            { companyName: { contains: filter.search, mode: 'insensitive' } },
            { supplierId: { contains: filter.search, mode: 'insensitive' } },
            { phoneNumber: { contains: filter.search } },
          ];
        }
        return this.prisma.supplier.findMany({ where, skip, take, orderBy: { createdAt: 'desc' } });
      }
      case 'distributor': {
        if (filter.state) where.state = { equals: filter.state, mode: 'insensitive' };
        if (filter.lga) where.lgaCovered = { contains: filter.lga, mode: 'insensitive' };
        if (filter.search) {
          where.OR = [
            { name: { contains: filter.search, mode: 'insensitive' } },
            { companyName: { contains: filter.search, mode: 'insensitive' } },
            { distributorId: { contains: filter.search, mode: 'insensitive' } },
            { phoneNumber: { contains: filter.search } },
          ];
        }
        return this.prisma.distributor.findMany({ where, skip, take, orderBy: { createdAt: 'desc' } });
      }
      case 'lga-coordinator': {
        if (filter.state) where.state = { equals: filter.state, mode: 'insensitive' };
        if (filter.lga) where.lgaJurisdiction = { equals: filter.lga, mode: 'insensitive' };
        if (filter.search) {
          where.OR = [
            { fullName: { contains: filter.search, mode: 'insensitive' } },
            { coordinatorId: { contains: filter.search, mode: 'insensitive' } },
            { phoneNumber: { contains: filter.search } },
            { nin: { contains: filter.search } },
          ];
        }
        return this.prisma.lgaCoordinator.findMany({ where, skip, take, orderBy: { createdAt: 'desc' } });
      }
      case 'ward-agent': {
        if (filter.state) where.state = { equals: filter.state, mode: 'insensitive' };
        if (filter.lga) where.lgaJurisdiction = { equals: filter.lga, mode: 'insensitive' };
        if (filter.search) {
          where.OR = [
            { fullName: { contains: filter.search, mode: 'insensitive' } },
            { agentId: { contains: filter.search, mode: 'insensitive' } },
            { phoneNumber: { contains: filter.search } },
            { nin: { contains: filter.search } },
          ];
        }
        return this.prisma.wardAgent.findMany({ where, skip, take, orderBy: { createdAt: 'desc' } });
      }
      case 'agro-dealer': {
        if (filter.state) where.state = { equals: filter.state, mode: 'insensitive' };
        if (filter.lga) where.lga = { equals: filter.lga, mode: 'insensitive' };
        if (filter.search) {
          where.OR = [
            { businessName: { contains: filter.search, mode: 'insensitive' } },
            { ownerName: { contains: filter.search, mode: 'insensitive' } },
            { agroDealerId: { contains: filter.search, mode: 'insensitive' } },
            { phoneNumber: { contains: filter.search } },
          ];
        }
        return this.prisma.agroDealer.findMany({ where, skip, take, orderBy: { createdAt: 'desc' } });
      }
      case 'off-taker': {
        if (filter.state) where.state = { equals: filter.state, mode: 'insensitive' };
        if (filter.lga) where.lga = { equals: filter.lga, mode: 'insensitive' };
        if (filter.search) {
          where.OR = [
            { companyName: { contains: filter.search, mode: 'insensitive' } },
            { contactName: { contains: filter.search, mode: 'insensitive' } },
            { offTakerId: { contains: filter.search, mode: 'insensitive' } },
            { phoneNumber: { contains: filter.search } },
          ];
        }
        return this.prisma.offTaker.findMany({ where, skip, take, orderBy: { createdAt: 'desc' } });
      }
      default:
        return [];
    }
  }

  // ------- Single Registration Detail --------------------------------------

  async getRegistration(type: RegistrationType, id: string) {
    let record: unknown = null;

    switch (type) {
      case 'farmer':
        record = await this.prisma.farmer.findUnique({ where: { id } });
        break;
      case 'supplier':
        record = await this.prisma.supplier.findUnique({
          where: { id },
          include: { products: { orderBy: { createdAt: 'desc' } } },
        });
        break;
      case 'distributor':
        record = await this.prisma.distributor.findUnique({ where: { id } });
        break;
      case 'lga-coordinator':
        record = await this.prisma.lgaCoordinator.findUnique({ where: { id } });
        break;
      case 'ward-agent':
        record = await this.prisma.wardAgent.findUnique({ where: { id } });
        break;
      case 'agro-dealer':
        record = await this.prisma.agroDealer.findUnique({ where: { id } });
        break;
      case 'off-taker':
        record = await this.prisma.offTaker.findUnique({
          where: { id },
          include: {
            warehouses: { orderBy: { createdAt: 'asc' } },
            commodityRequirements: { orderBy: { createdAt: 'asc' } },
            procurementRequests: { orderBy: { createdAt: 'desc' } },
          },
        });
        break;
      default:
        throw new BadRequestException('Invalid registration type');
    }

    if (!record) {
      throw new NotFoundException(`Registration of type ${type} with ID ${id} not found`);
    }

    return { ...(record as object), _type: type };
  }

  // ------- Update Registration Fields (Super Admin Edit) -------------------

  async updateRegistration(
    type: RegistrationType,
    id: string,
    data: Record<string, any>,
  ) {
    let updated: unknown;

    switch (type) {
      case 'farmer': {
        const {
          fullName,
          gender,
          dateOfBirth,
          phoneNumber,
          email,
          nin,
          vin,
          state,
          lga,
          ward,
          commodity,
          farmSize,
          groupLeaderName,
          leaderPhoneNumber,
          farmersAssociation,
        } = data;

        updated = await this.prisma.farmer.update({
          where: { id },
          data: {
            ...(fullName !== undefined ? { fullName } : {}),
            ...(gender !== undefined ? { gender } : {}),
            ...(dateOfBirth !== undefined ? { dateOfBirth } : {}),
            ...(phoneNumber !== undefined ? { phoneNumber } : {}),
            ...(email !== undefined ? { email } : {}),
            ...(nin !== undefined ? { nin } : {}),
            ...(vin !== undefined ? { vin } : {}),
            ...(state !== undefined ? { state } : {}),
            ...(lga !== undefined ? { lga } : {}),
            ...(ward !== undefined ? { ward } : {}),
            ...(commodity !== undefined ? { commodity } : {}),
            ...(farmSize !== undefined ? { farmSize } : {}),
            ...(groupLeaderName !== undefined ? { groupLeaderName } : {}),
            ...(leaderPhoneNumber !== undefined ? { leaderPhoneNumber } : {}),
            ...(farmersAssociation !== undefined ? { farmersAssociation } : {}),
          },
        });
        break;
      }
      case 'supplier': {
        const {
          repName,
          phoneNumber,
          email,
          nin,
          companyName,
          rcNumber,
          regulatoryBody,
          regulatoryBodyRegNumber,
          inputAvailable,
          taxNumber,
          address,
        } = data;

        updated = await this.prisma.supplier.update({
          where: { id },
          data: {
            ...(repName !== undefined ? { repName } : {}),
            ...(phoneNumber !== undefined ? { phoneNumber } : {}),
            ...(email !== undefined ? { email } : {}),
            ...(nin !== undefined ? { nin } : {}),
            ...(companyName !== undefined ? { companyName } : {}),
            ...(rcNumber !== undefined ? { rcNumber } : {}),
            ...(regulatoryBody !== undefined ? { regulatoryBody } : {}),
            ...(regulatoryBodyRegNumber !== undefined ? { regulatoryBodyRegNumber } : {}),
            ...(inputAvailable !== undefined ? { inputAvailable } : {}),
            ...(taxNumber !== undefined ? { taxNumber } : {}),
            ...(address !== undefined ? { address } : {}),
          },
        });
        break;
      }
      case 'distributor': {
        const {
          name,
          phoneNumber,
          email,
          storeAddress,
          state,
          lgaCovered,
          companyName,
          rcNumber,
        } = data;

        updated = await this.prisma.distributor.update({
          where: { id },
          data: {
            ...(name !== undefined ? { name } : {}),
            ...(phoneNumber !== undefined ? { phoneNumber } : {}),
            ...(email !== undefined ? { email } : {}),
            ...(storeAddress !== undefined ? { storeAddress } : {}),
            ...(state !== undefined ? { state } : {}),
            ...(lgaCovered !== undefined ? { lgaCovered } : {}),
            ...(companyName !== undefined ? { companyName } : {}),
            ...(rcNumber !== undefined ? { rcNumber } : {}),
          },
        });
        break;
      }
      case 'lga-coordinator': {
        const {
          fullName,
          phoneNumber,
          email,
          nin,
          appointmentSlipRef,
          state,
          lgaJurisdiction,
          vin,
          recommendedBy,
        } = data;

        updated = await this.prisma.lgaCoordinator.update({
          where: { id },
          data: {
            ...(fullName !== undefined ? { fullName } : {}),
            ...(phoneNumber !== undefined ? { phoneNumber } : {}),
            ...(email !== undefined ? { email } : {}),
            ...(nin !== undefined ? { nin } : {}),
            ...(appointmentSlipRef !== undefined ? { appointmentSlipRef } : {}),
            ...(state !== undefined ? { state } : {}),
            ...(lgaJurisdiction !== undefined ? { lgaJurisdiction } : {}),
            ...(vin !== undefined ? { vin } : {}),
            ...(recommendedBy !== undefined ? { recommendedBy } : {}),
          },
        });
        break;
      }
      case 'ward-agent': {
        const {
          fullName,
          phoneNumber,
          email,
          nin,
          appointmentSlipRef,
          state,
          lgaJurisdiction,
          ward,
          vin,
          recommendedBy,
        } = data;

        updated = await this.prisma.wardAgent.update({
          where: { id },
          data: {
            ...(fullName !== undefined ? { fullName } : {}),
            ...(phoneNumber !== undefined ? { phoneNumber } : {}),
            ...(email !== undefined ? { email } : {}),
            ...(nin !== undefined ? { nin } : {}),
            ...(appointmentSlipRef !== undefined ? { appointmentSlipRef } : {}),
            ...(state !== undefined ? { state } : {}),
            ...(lgaJurisdiction !== undefined ? { lgaJurisdiction } : {}),
            ...(ward !== undefined ? { ward } : {}),
            ...(vin !== undefined ? { vin } : {}),
            ...(recommendedBy !== undefined ? { recommendedBy } : {}),
          },
        });
        break;
      }
      default:
        throw new BadRequestException('Invalid registration type');
    }
    return { ...(updated as object), _type: type };
  }

  // ------- Update Registration Status --------------------------------------

  async updateStatus(type: RegistrationType, id: string, dto: UpdateStatusDto) {
    const updateData = { status: dto.status, adminNote: dto.note ?? null };
    let updated: any;

    switch (type) {
      case 'farmer':
        updated = await this.prisma.farmer.update({ where: { id }, data: updateData });
        if (updated.email) {
          await this.mail.sendStatusUpdate({
            email: updated.email,
            name: updated.fullName,
            registrationId: updated.memberId,
            registrationType: 'Farmer',
            status: dto.status as 'APPROVED' | 'DECLINED',
            note: dto.note,
          });
        }
        break;

      case 'supplier':
        updated = await this.prisma.supplier.update({ where: { id }, data: updateData });
        await this.mail.sendStatusUpdate({
          email: updated.email,
          name: updated.repName,
          registrationId: updated.supplierId,
          registrationType: 'Supplier',
          status: dto.status as 'APPROVED' | 'DECLINED',
          note: dto.note,
        });
        break;

      case 'distributor':
        updated = await this.prisma.distributor.update({ where: { id }, data: updateData });
        await this.mail.sendStatusUpdate({
          email: updated.email,
          name: updated.name,
          registrationId: updated.distributorId,
          registrationType: 'Distributor',
          status: dto.status as 'APPROVED' | 'DECLINED',
          note: dto.note,
        });
        break;

      case 'lga-coordinator':
        updated = await this.prisma.lgaCoordinator.update({ where: { id }, data: updateData });
        await this.mail.sendStatusUpdate({
          email: updated.email,
          name: updated.fullName,
          registrationId: updated.coordinatorId,
          registrationType: 'LGA Coordinator',
          status: dto.status as 'APPROVED' | 'DECLINED',
          note: dto.note,
        });
        break;

      case 'ward-agent':
        updated = await this.prisma.wardAgent.update({ where: { id }, data: updateData });
        await this.mail.sendStatusUpdate({
          email: updated.email,
          name: updated.fullName,
          registrationId: updated.agentId,
          registrationType: 'Ward Agent',
          status: dto.status as 'APPROVED' | 'DECLINED',
          note: dto.note,
        });
        break;

      case 'agro-dealer':
        updated = await this.prisma.agroDealer.update({ where: { id }, data: updateData });
        if (dto.status === 'APPROVED' || dto.status === 'DECLINED') {
          await this.mail.sendStatusUpdate({
            email: updated.email,
            name: updated.ownerName,
            registrationId: updated.agroDealerId,
            registrationType: 'Agro-Dealer',
            status: dto.status,
            note: dto.note,
          });
        }
        break;

      case 'off-taker':
        updated = await this.prisma.offTaker.update({ where: { id }, data: updateData });
        if (dto.status === 'APPROVED' || dto.status === 'DECLINED') {
          await this.mail.sendStatusUpdate({
            email: updated.officialEmail,
            name: updated.contactName,
            registrationId: updated.offTakerId,
            registrationType: 'Off-Taker',
            status: dto.status,
            note: dto.note,
          });
        }
        break;

      default:
        throw new BadRequestException('Invalid registration type');
    }

    return { ...updated, _type: type };
  }

  async listSupplierProducts(filter: { status?: string; supplierId?: string; search?: string }) {
    const where: Record<string, any> = {};
    if (filter.status) where.status = filter.status;
    if (filter.supplierId) where.supplierId = filter.supplierId;
    if (filter.search) {
      where.OR = [
        { name: { contains: filter.search, mode: 'insensitive' } },
        { category: { contains: filter.search, mode: 'insensitive' } },
        { nafdacNumber: { contains: filter.search, mode: 'insensitive' } },
      ];
    }
    const products = await this.prisma.supplierProduct.findMany({
      where,
      include: {
        supplier: {
          select: { id: true, supplierId: true, companyName: true, repName: true, status: true },
        },
      },
      orderBy: { createdAt: 'desc' },
    });
    return { products };
  }

  async updateSupplierProductStatus(id: string, status: RegistrationStatus, note?: string) {
    const product = await this.prisma.supplierProduct.update({
      where: { id },
      data: {
        status,
        adminNote: note ?? null,
        reviewedAt: new Date(),
      },
      include: {
        supplier: { select: { id: true, supplierId: true, companyName: true, repName: true, status: true } },
      },
    });
    return { product };
  }

  async listProcurementRequests(filter: { status?: string; search?: string }) {
    const where: Record<string, any> = {};
    if (filter.status) where.status = filter.status;
    if (filter.search) {
      where.OR = [
        { requestCode: { contains: filter.search, mode: 'insensitive' } },
        { commodity: { contains: filter.search, mode: 'insensitive' } },
      ];
    }
    const requests = await this.prisma.procurementRequest.findMany({
      where,
      include: {
        offTaker: {
          select: { id: true, offTakerId: true, companyName: true, contactName: true, officialEmail: true, phoneNumber: true },
        },
        warehouse: true,
      },
      orderBy: { createdAt: 'desc' },
    });
    return { requests };
  }

  async updateProcurementRequestStatus(id: string, status: string, adminNote?: string) {
    const request = await this.prisma.procurementRequest.update({
      where: { id },
      data: {
        status,
        ...(adminNote !== undefined ? { adminNote } : {}),
      },
      include: {
        offTaker: {
          select: { id: true, offTakerId: true, companyName: true, contactName: true, officialEmail: true, phoneNumber: true },
        },
        warehouse: true,
      },
    });
    return { request };
  }

  async retryProcurementRequestEmail(id: string) {
    const existing = await this.prisma.procurementRequest.findUnique({
      where: { id },
      include: { offTaker: true },
    });
    if (!existing) throw new NotFoundException('Procurement request not found');
    const mailRes = await this.mail.sendProcurementRequestNotification({
      requestCode: existing.requestCode,
      offTakerId: existing.offTaker.offTakerId,
      companyName: existing.offTaker.companyName,
      contactName: existing.offTaker.contactName,
      officialEmail: existing.offTaker.officialEmail,
      phoneNumber: existing.offTaker.phoneNumber,
      commodity: existing.commodity,
      quantity: existing.quantity,
      unit: existing.unit,
      qualityRequirements: existing.qualityRequirements,
      variety: existing.variety,
      moistureContent: existing.moistureContent,
      deliveryAddress: existing.deliveryAddress,
      deliveryPeriod: existing.deliveryPeriod,
      notes: existing.notes,
    });
    const request = await this.prisma.procurementRequest.update({
      where: { id },
      data: mailRes.ok
        ? { emailSentAt: new Date(), emailError: null }
        : { emailError: mailRes.error || 'Email delivery failed' },
    });
    return { request, emailDelivered: mailRes.ok };
  }
  // ------- Chart Data -------------------------------------------------------

  async getChartData() {
    // State breakdowns for switchable bar chart
    const [
      farmersByState,
      distributorsByState,
      lgaCoordinatorsByState,
      wardAgentsByState,
    ] = await Promise.all([
      this.prisma.farmer.groupBy({ by: ['state'], _count: { _all: true }, orderBy: { _count: { state: 'desc' } }, take: 10 }),
      this.prisma.distributor.groupBy({ by: ['state'], _count: { _all: true }, orderBy: { _count: { state: 'desc' } }, take: 10 }),
      this.prisma.lgaCoordinator.groupBy({ by: ['state'], _count: { _all: true }, orderBy: { _count: { state: 'desc' } }, take: 10 }),
      this.prisma.wardAgent.groupBy({ by: ['state'], _count: { _all: true }, orderBy: { _count: { state: 'desc' } }, take: 10 }),
    ]);

    // Registration type totals for ratio donut chart
    const [farmers, suppliers, distributors, lgaCoordinators, wardAgents] = await Promise.all([
      this.prisma.farmer.count(),
      this.prisma.supplier.count(),
      this.prisma.distributor.count(),
      this.prisma.lgaCoordinator.count(),
      this.prisma.wardAgent.count(),
    ]);

    return {
      stateBreakdown: {
        farmers: farmersByState.map(r => ({ state: r.state, count: r._count._all })),
        distributors: distributorsByState.map(r => ({ state: r.state, count: r._count._all })),
        lgaCoordinators: lgaCoordinatorsByState.map(r => ({ state: r.state, count: r._count._all })),
        wardAgents: wardAgentsByState.map(r => ({ state: r.state, count: r._count._all })),
      },
      typeRatio: [
        { name: 'Farmers', value: farmers, color: '#10b981' },
        { name: 'Suppliers', value: suppliers, color: '#3b82f6' },
        { name: 'Distributors', value: distributors, color: '#f59e0b' },
        { name: 'LGA Coordinators', value: lgaCoordinators, color: '#8b5cf6' },
        { name: 'Ward Agents', value: wardAgents, color: '#0284c7' },
      ],
    };
  }

  // ------- Bulk Upload Farmers ----------------------------------------------

  async bulkUploadFarmers(records: any[]) {
    if (!Array.isArray(records) || records.length === 0) {
      throw new BadRequestException('No records provided for upload');
    }

    let insertedCount = 0;
    const batchSize = 1000;

    for (let i = 0; i < records.length; i += batchSize) {
      const chunk = records.slice(i, i + batchSize);
      const dataToInsert = chunk.map((row) => {
        const fullName = String(row.fullName || row.name || row.farmerName || 'Unnamed Farmer').trim();
        const phoneNumber = String(row.phoneNumber || row.phone || row.mobile || 'N/A').trim();

        return {
          memberId: generateId('NFSG', 2026),
          verificationCode: generateVerificationCode(),
          fullName,
          phoneNumber,
          gender: row.gender ? String(row.gender).trim() : null,
          dateOfBirth: row.dateOfBirth ? String(row.dateOfBirth).trim() : null,
          email: row.email ? String(row.email).trim() : null,
          nin: row.nin ? String(row.nin).trim() : null,
          vin: row.vin ? String(row.vin).trim() : null,
          state: row.state ? String(row.state).trim() : 'N/A',
          lga: row.lga ? String(row.lga).trim() : 'N/A',
          ward: row.ward ? String(row.ward).trim() : 'N/A',
          commodity: row.commodity ? String(row.commodity).trim() : 'N/A',
          farmSize: row.farmSize ? String(row.farmSize).trim() : 'N/A',
          groupLeaderName: row.groupLeaderName ? String(row.groupLeaderName).trim() : null,
          leaderPhoneNumber: row.leaderPhoneNumber ? String(row.leaderPhoneNumber).trim() : null,
          farmersAssociation: row.farmersAssociation ? String(row.farmersAssociation).trim() : null,
          status: RegistrationStatus.APPROVED,
          category: 'UPLOADED',
        };
      });

      try {
        const res = await this.prisma.farmer.createMany({
          data: dataToInsert,
          skipDuplicates: true,
        });
        insertedCount += res.count;
      } catch (err) {
        console.warn('createMany batch failed, falling back to row create', err);
        for (const item of dataToInsert) {
          try {
            await this.prisma.farmer.create({ data: item });
            insertedCount++;
          } catch (e) {
            // Ignore individual duplicates
          }
        }
      }
    }

    return {
      success: true,
      count: insertedCount,
      totalReceived: records.length,
      message: `Successfully uploaded ${insertedCount.toLocaleString()} farmer records.`,
    };
  }
}
