import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConversationType, MobileRole } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { AuthedMobileAccount, ieq, mobileAccountInclude } from '../common/mobile-auth.guard';
import { normalizePhone } from '../common/phone.util';
import { CreateConversationDto } from './messaging.dto';

export type MessagingEntityType =
  | 'FARMER'
  | 'WARD_AGENT'
  | 'LGA_COORDINATOR'
  | 'SUPPLIER'
  | 'DISTRIBUTOR'
  | 'ADMIN';

export interface ParticipantSummary {
  accountId: string;
  entityId: string | null;
  displayName: string;
  role: MobileRole;
  subtitle: string;
  avatarUrl: string | null;
  online: boolean;
  badge: string | null;
}

export interface EligibleContactItem {
  accountId: string | null;
  entityType: MessagingEntityType;
  entityId: string;
  displayName: string;
  subtitle: string;
  roleLabel: string;
  badge: string | null;
  avatarUrl: string | null;
  state: string | null;
  lga: string | null;
  ward: string | null;
  online: boolean;
  messagingEnabled: boolean;
}

export interface SafePublicProfile {
  entityType: MessagingEntityType;
  entityId: string;
  accountId: string | null;
  displayName: string;
  roleLabel: string;
  badge: string | null;
  avatarUrl: string | null;
  online: boolean;
  verified: boolean;
  state: string | null;
  lga: string | null;
  ward: string | null;
  address?: string | null;
  farms?: {
    id: string;
    name: string;
    commodity: string;
    address: string | null;
    areaHa: number | null;
    status: string;
    latitude?: number | null;
    longitude?: number | null;
    verifiedAt?: string | null;
    verifiedBy?: string | null;
    visitedAt?: string | null;
    mappedByAgent?: {
      id: string;
      agentId: string;
      fullName: string;
      ward: string | null;
      avatarUrl: string | null;
    } | null;
    approvedMap?: {
      measurementId: string;
      method: string;
      polygon: number[][];
      areaSqm: number;
      areaHa: number;
      perimeterM: number;
      pointCount: number;
      avgAccuracyM: number | null;
      photos: string[];
      recordedAt: string;
      approvedAt: string | null;
      approvedBy: string | null;
    } | null;
  }[];
  summaryItems: { label: string; value: string }[];
  canMessage: boolean;
  canCall: boolean;
  canShare: boolean;
}

export interface SharedContactSnapshot {
  entityType: MessagingEntityType;
  entityId: string;
  displayName: string;
  roleLabel: string;
  subtitle: string;
  badge: string | null;
  avatarUrl: string | null;
  state: string | null;
  lga: string | null;
  ward: string | null;
}

const VALID_ENTITY_TYPES = new Set<MessagingEntityType>([
  'FARMER',
  'WARD_AGENT',
  'LGA_COORDINATOR',
  'SUPPLIER',
  'DISTRIBUTOR',
  'ADMIN',
]);

const normStr = (v?: string | null) => (v || '').trim().toLowerCase();

@Injectable()
export class MessagingPermissionService {
  constructor(private prisma: PrismaService) {}

  async writeAudit(
    actorAccountId: string,
    action: string,
    opts?: { conversationId?: string; targetAccountId?: string; metadata?: any; ipAddress?: string },
  ) {
    try {
      await this.prisma.messagingAuditLog.create({
        data: {
          actorAccountId,
          action,
          conversationId: opts?.conversationId ?? null,
          targetAccountId: opts?.targetAccountId ?? null,
          metadata: opts?.metadata ?? undefined,
          ipAddress: opts?.ipAddress?.slice(0, 64) ?? null,
        },
      });
    } catch {
      // Audit logging errors should not break operational flow, though captured here
    }
  }

  private async auditDenied(
    actorAccountId: string,
    reason: string,
    targetAccountId?: string,
    conversationId?: string,
    metadata?: Record<string, any>,
    ipAddress?: string,
  ): Promise<never> {
    await this.writeAudit(actorAccountId, 'PERMISSION_DENIED', {
      conversationId,
      targetAccountId,
      metadata: { reason, ...(metadata || {}) },
      ipAddress,
    });
    throw new ForbiddenException(reason);
  }

  formatParticipantSummary(account: AuthedMobileAccount, isOnline: boolean): ParticipantSummary {
    const prefs = (account.dashboardPrefs as Record<string, any> | null) || {};
    const online = prefs.showOnlineStatus === false ? false : isOnline;

    if (account.role === 'FARMER' && account.farmer) {
      const f = account.farmer;
      return {
        accountId: account.id,
        entityId: f.id,
        displayName: f.fullName,
        role: account.role,
        subtitle: `${f.commodity} • ${f.ward} Ward`,
        avatarUrl: account.avatarUrl,
        online,
        badge: f.memberId,
      };
    }

    if (account.role === 'WARD_AGENT' && account.wardAgent) {
      const a = account.wardAgent;
      return {
        accountId: account.id,
        entityId: a.id,
        displayName: a.fullName,
        role: account.role,
        subtitle: `Ward Agent • ${a.ward || a.lgaJurisdiction}`,
        avatarUrl: account.avatarUrl,
        online,
        badge: a.agentId,
      };
    }

    if (account.role === 'LGA_COORDINATOR' && account.lgaCoordinator) {
      const c = account.lgaCoordinator;
      return {
        accountId: account.id,
        entityId: c.id,
        displayName: c.fullName,
        role: account.role,
        subtitle: `LG Coordinator • ${c.lgaJurisdiction}`,
        avatarUrl: account.avatarUrl,
        online,
        badge: c.coordinatorId,
      };
    }

    if (account.role === 'SUPPLIER' && account.supplier) {
      const s = account.supplier;
      return {
        accountId: account.id,
        entityId: s.id,
        displayName: s.companyName,
        role: account.role,
        subtitle: `Input Supplier • ${s.repName}`,
        avatarUrl: account.avatarUrl,
        online,
        badge: s.supplierId,
      };
    }

    if (account.role === 'DISTRIBUTOR' && account.distributor) {
      const d = account.distributor;
      return {
        accountId: account.id,
        entityId: d.id,
        displayName: d.companyName,
        role: account.role,
        subtitle: `Distributor • ${d.state}`,
        avatarUrl: account.avatarUrl,
        online,
        badge: d.distributorId,
      };
    }

    if (account.role === 'AGRO_DEALER' && account.agroDealer) {
      const ad = account.agroDealer;
      return {
        accountId: account.id,
        entityId: ad.id,
        displayName: ad.businessName,
        role: account.role,
        subtitle: `Agro-Dealer • ${ad.lga}, ${ad.state}`,
        avatarUrl: account.avatarUrl,
        online,
        badge: ad.agroDealerId,
      };
    }

    if (account.role === 'OFF_TAKER' && account.offTaker) {
      const o = account.offTaker;
      return {
        accountId: account.id,
        entityId: o.id,
        displayName: o.companyName,
        role: account.role,
        subtitle: `Off-Taker • ${o.contactName}`,
        avatarUrl: account.avatarUrl,
        online,
        badge: o.offTakerId,
      };
    }

    if (account.adminUser) {
      return {
        accountId: account.id,
        entityId: account.adminUser.id,
        displayName: account.adminUser.fullName,
        role: account.role,
        subtitle: 'NFSG Secretariat Support',
        avatarUrl: account.avatarUrl,
        online,
        badge: account.adminUser.role,
      };
    }

    return {
      accountId: account.id,
      entityId: null,
      displayName: 'NFSG Member',
      role: account.role,
      subtitle: account.role.replace(/_/g, ' '),
      avatarUrl: account.avatarUrl,
      online,
      badge: null,
    };
  }

  /**
   * Resolves or safely links/provisions a MobileAccount for an existing NFSG entity so
   * Ward Agents can message a registered farmer even before that farmer's first mobile login,
   * without duplicating any farmer/agent/partner records.
   */
  async ensureMobileAccountForEntity(
    entityType: CreateConversationDto['targetEntityType'],
    entityId: string,
  ): Promise<AuthedMobileAccount> {
    if (entityType === 'FARMER') {
      const farmer = await this.prisma.farmer.findUnique({ where: { id: entityId } });
      if (!farmer) throw new NotFoundException('Farmer registration record not found');
      const existing = await this.prisma.mobileAccount.findUnique({
        where: { farmerId: farmer.id },
        include: mobileAccountInclude,
      });
      if (existing) return existing;
      const phoneE164 = normalizePhone(farmer.phoneNumber)?.e164 ?? null;
      const conflictPhone = phoneE164
        ? await this.prisma.mobileAccount.findUnique({ where: { phoneNumber: phoneE164 } })
        : null;
      if (conflictPhone) {
        if (!conflictPhone.farmerId && !conflictPhone.wardAgentId && !conflictPhone.lgaCoordinatorId && !conflictPhone.supplierId && !conflictPhone.distributorId && !conflictPhone.adminUserId) {
          return this.prisma.mobileAccount.update({
            where: { id: conflictPhone.id },
            data: { farmerId: farmer.id, claimStatus: 'VERIFIED', email: conflictPhone.email || farmer.email?.trim().toLowerCase() || '' },
            include: mobileAccountInclude,
          });
        }
        throw new ConflictException('Farmer phone number belongs to another mobile account');
      }
      return this.prisma.mobileAccount.create({
        data: {
          phoneNumber: phoneE164,
          email: farmer.email?.trim().toLowerCase() || '',
          role: 'FARMER',
          status: farmer.status === 'DECLINED' ? 'PENDING_APPROVAL' : 'ACTIVE',
          farmerId: farmer.id,
          claimStatus: 'VERIFIED',
        },
        include: mobileAccountInclude,
      });
    }

    if (entityType === 'WARD_AGENT') {
      const agent = await this.prisma.wardAgent.findUnique({ where: { id: entityId } });
      if (!agent) throw new NotFoundException('Ward Agent record not found');
      const existing = await this.prisma.mobileAccount.findUnique({
        where: { wardAgentId: agent.id },
        include: mobileAccountInclude,
      });
      if (existing) return existing;
      const phoneE164 = normalizePhone(agent.phoneNumber)?.e164 ?? null;
      const conflictPhone = phoneE164
        ? await this.prisma.mobileAccount.findUnique({ where: { phoneNumber: phoneE164 } })
        : null;
      return this.prisma.mobileAccount.create({
        data: {
          phoneNumber: conflictPhone ? null : phoneE164,
          email: agent.email.trim().toLowerCase(),
          role: 'WARD_AGENT',
          status: agent.status === 'APPROVED' && agent.ward && agent.lgaJurisdiction ? 'ACTIVE' : 'PENDING_APPROVAL',
          wardAgentId: agent.id,
          claimStatus: 'VERIFIED',
        },
        include: mobileAccountInclude,
      });
    }

    if (entityType === 'LGA_COORDINATOR') {
      const coord = await this.prisma.lgaCoordinator.findUnique({ where: { id: entityId } });
      if (!coord) throw new NotFoundException('LGA Coordinator record not found');
      const existing = await this.prisma.mobileAccount.findUnique({
        where: { lgaCoordinatorId: coord.id },
        include: mobileAccountInclude,
      });
      if (existing) return existing;
      const phoneE164 = normalizePhone(coord.phoneNumber)?.e164 ?? null;
      const conflictPhone = phoneE164
        ? await this.prisma.mobileAccount.findUnique({ where: { phoneNumber: phoneE164 } })
        : null;
      return this.prisma.mobileAccount.create({
        data: {
          phoneNumber: conflictPhone ? null : phoneE164,
          email: coord.email.trim().toLowerCase(),
          role: 'LGA_COORDINATOR',
          status: coord.status === 'APPROVED' && coord.lgaJurisdiction ? 'ACTIVE' : 'PENDING_APPROVAL',
          lgaCoordinatorId: coord.id,
          claimStatus: 'VERIFIED',
        },
        include: mobileAccountInclude,
      });
    }

    if (entityType === 'SUPPLIER') {
      const sup = await this.prisma.supplier.findUnique({ where: { id: entityId } });
      if (!sup) throw new NotFoundException('Supplier organisation not found');
      const existing = await this.prisma.mobileAccount.findUnique({
        where: { supplierId: sup.id },
        include: mobileAccountInclude,
      });
      if (existing) return existing;
      const phoneE164 = normalizePhone(sup.phoneNumber)?.e164 ?? null;
      const conflictPhone = phoneE164
        ? await this.prisma.mobileAccount.findUnique({ where: { phoneNumber: phoneE164 } })
        : null;
      return this.prisma.mobileAccount.create({
        data: {
          phoneNumber: conflictPhone ? null : phoneE164,
          email: sup.email.trim().toLowerCase(),
          role: 'SUPPLIER',
          status: sup.status === 'APPROVED' ? 'ACTIVE' : 'PENDING_APPROVAL',
          supplierId: sup.id,
          claimStatus: 'VERIFIED',
        },
        include: mobileAccountInclude,
      });
    }

    if (entityType === 'DISTRIBUTOR') {
      const dist = await this.prisma.distributor.findUnique({ where: { id: entityId } });
      if (!dist) throw new NotFoundException('Distributor organisation not found');
      const existing = await this.prisma.mobileAccount.findUnique({
        where: { distributorId: dist.id },
        include: mobileAccountInclude,
      });
      if (existing) return existing;
      const phoneE164 = normalizePhone(dist.phoneNumber)?.e164 ?? null;
      const conflictPhone = phoneE164
        ? await this.prisma.mobileAccount.findUnique({ where: { phoneNumber: phoneE164 } })
        : null;
      return this.prisma.mobileAccount.create({
        data: {
          phoneNumber: conflictPhone ? null : phoneE164,
          email: dist.email.trim().toLowerCase(),
          role: 'DISTRIBUTOR',
          status: dist.status === 'APPROVED' ? 'ACTIVE' : 'PENDING_APPROVAL',
          distributorId: dist.id,
          claimStatus: 'VERIFIED',
        },
        include: mobileAccountInclude,
      });
    }

    // ADMIN
    const admin = await this.prisma.adminUser.findUnique({ where: { id: entityId } });
    if (!admin) throw new NotFoundException('Administrator account not found');
    const existing = await this.prisma.mobileAccount.findUnique({
      where: { adminUserId: admin.id },
      include: mobileAccountInclude,
    });
    if (existing) return existing;
    return this.prisma.mobileAccount.create({
      data: {
        email: admin.email.trim().toLowerCase(),
        role: admin.role === 'SUPER_ADMIN' ? 'SUPER_ADMIN' : 'STAFF',
        status: 'ACTIVE',
        adminUserId: admin.id,
        claimStatus: 'VERIFIED',
      },
      include: mobileAccountInclude,
    });
  }

  /**
   * Strictly enforces NFSG communication rules before opening/returning a conversation.
   */
  async authorizeConversationCreation(
    actor: AuthedMobileAccount,
    dto: CreateConversationDto,
    ip?: string,
  ): Promise<{ target: AuthedMobileAccount; conversationType: ConversationType; farmId: string | null }> {
    const target = await this.ensureMobileAccountForEntity(dto.targetEntityType, dto.targetEntityId);
    if (target.id === actor.id) {
      throw new BadRequestException('You cannot start a conversation with yourself');
    }
    if (target.status === 'SUSPENDED') {
      await this.auditDenied(actor.id, 'This contact account is currently suspended.', target.id, undefined, undefined, ip);
    }

    const isAdmin = (r: MobileRole) => r === 'STAFF' || r === 'SUPER_ADMIN';

    // Administrative support channel
    if (isAdmin(actor.role) || isAdmin(target.role)) {
      if (isAdmin(actor.role) && dto.farmId) {
        const farm = await this.prisma.farm.findUnique({ where: { id: dto.farmId } });
        if (!farm) throw new NotFoundException('Referenced farm was not found');
      }
      return {
        target,
        conversationType: 'ADMIN_SUPPORT',
        farmId: dto.farmId || null,
      };
    }

    // Rule 1: Farmer -> Approved Ward Agent (all approved Ward Agents discoverable & reachable)
    if (actor.role === 'FARMER' && target.role === 'WARD_AGENT') {
      if (!actor.farmer || !target.wardAgent || target.wardAgent.status !== 'APPROVED') {
        await this.auditDenied(actor.id, 'Only approved Ward Agents can be messaged.', target.id, undefined, undefined, ip);
      }
      const f = actor.farmer!;
      let farmId: string | null = null;
      if (dto.farmId) {
        const farm = await this.prisma.farm.findFirst({ where: { id: dto.farmId, farmerId: f.id } });
        if (!farm) throw new NotFoundException('Farm does not belong to your account');
        farmId = farm.id;
      }
      return { target, conversationType: farmId ? 'ASSIGNMENT' : 'FARMER_AGENT', farmId };
    }

    // Rule 2: Ward Agent -> Farmers in their LGA (or explicitly assigned farmer) (+ Assignment link)
    if (actor.role === 'WARD_AGENT' && target.role === 'FARMER') {
      if (!actor.wardAgent || actor.wardAgent.status !== 'APPROVED' || !target.farmer) {
        await this.auditDenied(actor.id, 'Approved Ward Agent credentials required.', target.id, undefined, undefined, ip);
      }
      const a = actor.wardAgent!;
      const f = target.farmer!;
      const sameLga =
        normStr(f.state) === normStr(a.state) &&
        normStr(f.lga) === normStr(a.lgaJurisdiction);
      const explicitAssign = sameLga
        ? null
        : await this.prisma.farmerAgentAssignment.findFirst({
            where: { farmerId: f.id, wardAgentId: a.id },
            select: { id: true },
          });
      if (!sameLga && !explicitAssign) {
        await this.auditDenied(
          actor.id,
          'You can only message farmers within your assigned LGA.',
          target.id,
          undefined,
          { agentLga: a.lgaJurisdiction, farmerLga: f.lga },
          ip,
        );
      }
      let farmId: string | null = null;
      if (dto.farmId) {
        const farm = await this.prisma.farm.findFirst({ where: { id: dto.farmId, farmerId: f.id } });
        if (!farm) throw new NotFoundException('Farm assignment does not match the selected farmer');
        farmId = farm.id;
      }
      return { target, conversationType: farmId ? 'ASSIGNMENT' : 'FARMER_AGENT', farmId };
    }

    // Rule 2b: Farmer -> Approved LGA Coordinator (all approved Coordinators reachable by farmers)
    if (actor.role === 'FARMER' && target.role === 'LGA_COORDINATOR') {
      if (!actor.farmer || !target.lgaCoordinator || target.lgaCoordinator.status !== 'APPROVED') {
        await this.auditDenied(actor.id, 'Only approved LGA Coordinators can be messaged.', target.id, undefined, undefined, ip);
      }
      let farmId: string | null = null;
      if (dto.farmId) {
        const farm = await this.prisma.farm.findFirst({ where: { id: dto.farmId, farmerId: actor.farmer!.id } });
        if (!farm) throw new NotFoundException('Farm does not belong to your account');
        farmId = farm.id;
      }
      return { target, conversationType: 'FARMER_COORDINATOR', farmId };
    }

    // Rule 2c: LGA Coordinator -> Farmers within their LGA jurisdiction
    if (actor.role === 'LGA_COORDINATOR' && target.role === 'FARMER') {
      if (!actor.lgaCoordinator || actor.lgaCoordinator.status !== 'APPROVED' || !target.farmer) {
        await this.auditDenied(actor.id, 'Approved LGA Coordinator credentials required.', target.id, undefined, undefined, ip);
      }
      const c = actor.lgaCoordinator!;
      const f = target.farmer!;
      const sameLga =
        normStr(f.state) === normStr(c.state) &&
        normStr(f.lga) === normStr(c.lgaJurisdiction);
      if (!sameLga) {
        await this.auditDenied(
          actor.id,
          'You can only message farmers within your LGA jurisdiction.',
          target.id,
          undefined,
          { coordinatorLga: c.lgaJurisdiction, farmerLga: f.lga },
          ip,
        );
      }
      let farmId: string | null = null;
      if (dto.farmId) {
        const farm = await this.prisma.farm.findFirst({ where: { id: dto.farmId, farmerId: f.id } });
        if (!farm) throw new NotFoundException('Farm does not belong to the selected farmer');
        farmId = farm.id;
      }
      return { target, conversationType: 'FARMER_COORDINATOR', farmId };
    }

    // Rules 3 & 4: Ward Agent <-> LGA Coordinator within authorized LGA jurisdiction
    if (
      (actor.role === 'WARD_AGENT' && target.role === 'LGA_COORDINATOR') ||
      (actor.role === 'LGA_COORDINATOR' && target.role === 'WARD_AGENT')
    ) {
      const agent = actor.role === 'WARD_AGENT' ? actor.wardAgent : target.wardAgent;
      const coord = actor.role === 'LGA_COORDINATOR' ? actor.lgaCoordinator : target.lgaCoordinator;
      if (!agent || agent.status !== 'APPROVED' || !coord || coord.status !== 'APPROVED') {
        await this.auditDenied(
          actor.id,
          'Both the Ward Agent and LG Coordinator must be approved for direct messaging.',
          target.id,
          undefined,
          undefined,
          ip,
        );
      }
      const sameLga =
        normStr(agent!.state) === normStr(coord!.state) &&
        normStr(agent!.lgaJurisdiction) === normStr(coord!.lgaJurisdiction);
      if (!sameLga) {
        await this.auditDenied(
          actor.id,
          'Messaging between Ward Agents and LG Coordinators is restricted to the same LGA jurisdiction.',
          target.id,
          undefined,
          undefined,
          ip,
        );
      }
      return { target, conversationType: 'AGENT_COORDINATOR', farmId: null };
    }

    // Rule 5: Farmer -> Listed Organisation (where messaging is enabled)
    if (actor.role === 'FARMER' && (target.role === 'SUPPLIER' || target.role === 'DISTRIBUTOR')) {
      const orgApproved =
        target.role === 'SUPPLIER'
          ? target.supplier?.status === 'APPROVED'
          : target.distributor?.status === 'APPROVED';
      if (!orgApproved) {
        await this.auditDenied(actor.id, 'This organisation is not currently verified for messaging.', target.id, undefined, undefined, ip);
      }
      const prefs = (target.dashboardPrefs as Record<string, any> | null) || {};
      if (prefs.messagingEnabled === false) {
        await this.auditDenied(actor.id, 'This organisation has disabled incoming farmer messages.', target.id, undefined, undefined, ip);
      }
      return { target, conversationType: 'FARMER_ORGANISATION', farmId: null };
    }

    // Rule 6: Organisation -> Farmer cannot initiate a cold conversation
    if ((actor.role === 'SUPPLIER' || actor.role === 'DISTRIBUTOR') && target.role === 'FARMER') {
      await this.auditDenied(
        actor.id,
        'Organisations can only communicate with farmers through existing authorized conversations.',
        target.id,
        undefined,
        undefined,
        ip,
      );
    }

    return this.auditDenied(
      actor.id,
      'You are not authorized to start a conversation with this user.',
      target.id,
      undefined,
      { actorRole: actor.role, targetRole: target.role },
      ip,
    );
  }

  async assertParticipant(accountId: string, conversationId: string, ip?: string) {
    const participant = await this.prisma.conversationParticipant.findUnique({
      where: { conversationId_accountId: { conversationId, accountId } },
      include: {
        conversation: {
          include: {
            farm: { select: { id: true, name: true, commodity: true, status: true, farmerId: true } },
            participants: { include: { account: { include: mobileAccountInclude } } },
          },
        },
      },
    });
    if (!participant) {
      await this.auditDenied(accountId, 'You do not have access to this conversation.', undefined, conversationId, undefined, ip);
    }
    return participant;
  }

  private onlineStatusAllowed(mobileAccount: { id: string; dashboardPrefs?: any } | null | undefined, isOnlineFn: (accountId: string) => boolean) {
    return mobileAccount && (mobileAccount.dashboardPrefs as any)?.showOnlineStatus !== false
      ? isOnlineFn(mobileAccount.id)
      : false;
  }

  private filterContactsBySearch(items: EligibleContactItem[], search?: string): EligibleContactItem[] {
    const q = normStr(search);
    if (!q) return items;
    return items.filter(
      (item) =>
        normStr(item.displayName).includes(q) ||
        normStr(item.subtitle).includes(q) ||
        normStr(item.roleLabel).includes(q) ||
        normStr(item.badge).includes(q) ||
        normStr(item.state).includes(q) ||
        normStr(item.lga).includes(q) ||
        normStr(item.ward).includes(q),
    );
  }

  async getEligibleContacts(
    account: AuthedMobileAccount,
    isOnlineFn: (accountId: string) => boolean,
    search?: string,
  ): Promise<{ groups: { title: string; items: EligibleContactItem[] }[] }> {
    const groups: { title: string; items: EligibleContactItem[] }[] = [];
    const q = search?.trim();

    if (account.role === 'FARMER' && account.farmer) {
      const f = account.farmer;
      const [explicitAssign, agents, coordinators, suppliers, distributors, admins] = await Promise.all([
        this.prisma.farmerAgentAssignment.findUnique({
          where: { farmerId: f.id },
          select: { wardAgentId: true },
        }),
        this.prisma.wardAgent.findMany({
          where: { status: 'APPROVED' },
          include: { mobileAccount: { select: { id: true, avatarUrl: true, dashboardPrefs: true } } },
          orderBy: { fullName: 'asc' },
          take: 150,
        }),
        this.prisma.lgaCoordinator.findMany({
          where: { status: 'APPROVED' },
          include: { mobileAccount: { select: { id: true, avatarUrl: true, dashboardPrefs: true } } },
          orderBy: { fullName: 'asc' },
          take: 150,
        }),
        this.prisma.supplier.findMany({
          where: { status: 'APPROVED' },
          include: { mobileAccount: { select: { id: true, avatarUrl: true, dashboardPrefs: true } } },
          orderBy: { companyName: 'asc' },
          take: 50,
        }),
        this.prisma.distributor.findMany({
          where: { status: 'APPROVED' },
          include: { mobileAccount: { select: { id: true, avatarUrl: true, dashboardPrefs: true } } },
          orderBy: { companyName: 'asc' },
          take: 50,
        }),
        this.prisma.adminUser.findMany({
          where: { mobileAccount: { isNot: null } },
          include: { mobileAccount: { select: { id: true, avatarUrl: true, dashboardPrefs: true } } },
          take: 5,
        }),
      ]);

      const mapAgent = (a: (typeof agents)[number]): EligibleContactItem => ({
        accountId: a.mobileAccount?.id ?? null,
        entityType: 'WARD_AGENT',
        entityId: a.id,
        displayName: a.fullName,
        subtitle: `Ward Agent • ${[a.ward, a.lgaJurisdiction, a.state].filter(Boolean).join(', ')}`,
        roleLabel: 'Ward Agent',
        badge: a.agentId,
        avatarUrl: a.mobileAccount?.avatarUrl ?? null,
        state: a.state,
        lga: a.lgaJurisdiction,
        ward: a.ward ?? null,
        online: this.onlineStatusAllowed(a.mobileAccount, isOnlineFn),
        messagingEnabled: true,
      });

      const mapCoord = (c: (typeof coordinators)[number]): EligibleContactItem => ({
        accountId: c.mobileAccount?.id ?? null,
        entityType: 'LGA_COORDINATOR',
        entityId: c.id,
        displayName: c.fullName,
        subtitle: `LGA Coordinator • ${c.lgaJurisdiction}, ${c.state}`,
        roleLabel: 'LGA Coordinator',
        badge: c.coordinatorId,
        avatarUrl: c.mobileAccount?.avatarUrl ?? null,
        state: c.state,
        lga: c.lgaJurisdiction,
        ward: null,
        online: this.onlineStatusAllowed(c.mobileAccount, isOnlineFn),
        messagingEnabled: true,
      });

      const assignedId = explicitAssign?.wardAgentId ?? null;
      const myWardAgents = agents.filter(
        (a) =>
          a.id === assignedId ||
          (normStr(a.state) === normStr(f.state) &&
            normStr(a.lgaJurisdiction) === normStr(f.lga) &&
            normStr(a.ward) === normStr(f.ward)),
      );
      const myLgaCoords = coordinators.filter(
        (c) => normStr(c.state) === normStr(f.state) && normStr(c.lgaJurisdiction) === normStr(f.lga),
      );

      const myOfficerKeys = new Set<string>();
      const localOfficers: EligibleContactItem[] = [];
      for (const a of myWardAgents) {
        myOfficerKeys.add(`WARD_AGENT:${a.id}`);
        localOfficers.push(mapAgent(a));
      }
      for (const c of myLgaCoords) {
        myOfficerKeys.add(`LGA_COORDINATOR:${c.id}`);
        localOfficers.push(mapCoord(c));
      }

      if (localOfficers.length) {
        groups.push({
          title: 'Your Assigned Ward Agent & LGA Coordinator',
          items: this.filterContactsBySearch(localOfficers, q),
        });
      }

      const otherAgents = agents
        .filter((a) => !myOfficerKeys.has(`WARD_AGENT:${a.id}`))
        .map(mapAgent);
      groups.push({
        title: localOfficers.some((i) => i.entityType === 'WARD_AGENT') ? 'Other Ward Agents' : 'Ward Agents',
        items: this.filterContactsBySearch(otherAgents, q),
      });

      const otherCoords = coordinators
        .filter((c) => !myOfficerKeys.has(`LGA_COORDINATOR:${c.id}`))
        .map(mapCoord);
      groups.push({
        title: localOfficers.some((i) => i.entityType === 'LGA_COORDINATOR')
          ? 'Other LGA Coordinators'
          : 'LGA Coordinators',
        items: this.filterContactsBySearch(otherCoords, q),
      });

      const orgItems: EligibleContactItem[] = [
        ...suppliers
          .filter((s) => (s.mobileAccount?.dashboardPrefs as any)?.messagingEnabled !== false)
          .map((s) => ({
            accountId: s.mobileAccount?.id ?? null,
            entityType: 'SUPPLIER' as const,
            entityId: s.id,
            displayName: s.companyName,
            subtitle: `Input Supplier • ${(s.inputAvailable || []).slice(0, 2).join(', ') || s.repName}`,
            roleLabel: 'Input Supplier',
            badge: s.supplierId,
            avatarUrl: s.mobileAccount?.avatarUrl ?? null,
            state: null,
            lga: null,
            ward: null,
            online: this.onlineStatusAllowed(s.mobileAccount, isOnlineFn),
            messagingEnabled: true,
          })),
        ...distributors
          .filter((d) => (d.mobileAccount?.dashboardPrefs as any)?.messagingEnabled !== false)
          .map((d) => ({
            accountId: d.mobileAccount?.id ?? null,
            entityType: 'DISTRIBUTOR' as const,
            entityId: d.id,
            displayName: d.companyName,
            subtitle: `Distributor Hub • ${d.lgaCovered} (${d.state})`,
            roleLabel: 'Distributor Hub',
            badge: d.distributorId,
            avatarUrl: d.mobileAccount?.avatarUrl ?? null,
            state: d.state,
            lga: d.lgaCovered,
            ward: null,
            online: this.onlineStatusAllowed(d.mobileAccount, isOnlineFn),
            messagingEnabled: true,
          })),
      ];

      groups.push({
        title: 'Verified Organisations & Services',
        items: this.filterContactsBySearch(orgItems, q),
      });

      if (admins.length) {
        groups.push({
          title: 'NFSG Support Desk',
          items: this.filterContactsBySearch(
            admins.map((u) => ({
              accountId: u.mobileAccount?.id ?? null,
              entityType: 'ADMIN',
              entityId: u.id,
              displayName: u.fullName,
              subtitle: 'NFSG Secretariat Support',
              roleLabel: 'Secretariat',
              badge: u.role,
              avatarUrl: u.mobileAccount?.avatarUrl ?? null,
              state: null,
              lga: null,
              ward: null,
              online: u.mobileAccount ? isOnlineFn(u.mobileAccount.id) : false,
              messagingEnabled: true,
            })),
            q,
          ),
        });
      }

      return { groups: groups.filter((g) => g.items.length > 0) };
    }

    if (account.role === 'WARD_AGENT' && account.wardAgent?.status === 'APPROVED') {
      const a = account.wardAgent;
      const farmerWhere: any = q
        ? {
            state: ieq(a.state),
            lga: ieq(a.lgaJurisdiction),
            OR: [
              { fullName: { contains: q, mode: 'insensitive' } },
              { memberId: { contains: q, mode: 'insensitive' } },
              { ward: { contains: q, mode: 'insensitive' } },
              { commodity: { contains: q, mode: 'insensitive' } },
            ],
          }
        : { state: ieq(a.state), lga: ieq(a.lgaJurisdiction) };

      const [farmers, coords, admins] = await Promise.all([
        this.prisma.farmer.findMany({
          where: farmerWhere,
          include: {
            mobileAccount: { select: { id: true, avatarUrl: true, dashboardPrefs: true } },
            agentAssignment: { select: { wardAgentId: true } },
          },
          orderBy: { fullName: 'asc' },
          take: 100,
        }),
        this.prisma.lgaCoordinator.findMany({
          where: { state: ieq(a.state), lgaJurisdiction: ieq(a.lgaJurisdiction), status: 'APPROVED' },
          include: { mobileAccount: { select: { id: true, avatarUrl: true, dashboardPrefs: true } } },
          take: 10,
        }),
        this.prisma.adminUser.findMany({
          where: { mobileAccount: { isNot: null } },
          include: { mobileAccount: { select: { id: true, avatarUrl: true, dashboardPrefs: true } } },
          take: 5,
        }),
      ]);

      groups.push({
        title: `LG Coordinator (${a.lgaJurisdiction})`,
        items: this.filterContactsBySearch(
          coords.map((c) => ({
            accountId: c.mobileAccount?.id ?? null,
            entityType: 'LGA_COORDINATOR',
            entityId: c.id,
            displayName: c.fullName,
            subtitle: `LG Coordinator • ${c.lgaJurisdiction}`,
            roleLabel: 'LGA Coordinator',
            badge: c.coordinatorId,
            avatarUrl: c.mobileAccount?.avatarUrl ?? null,
            state: c.state,
            lga: c.lgaJurisdiction,
            ward: null,
            online: this.onlineStatusAllowed(c.mobileAccount, isOnlineFn),
            messagingEnabled: true,
          })),
          q,
        ),
      });

      const sortedFarmers = [...farmers].sort((fa, fb) => {
        const aAssigned = fa.agentAssignment?.wardAgentId === a.id || (!!a.ward && normStr(fa.ward) === normStr(a.ward));
        const bAssigned = fb.agentAssignment?.wardAgentId === a.id || (!!a.ward && normStr(fb.ward) === normStr(a.ward));
        if (aAssigned !== bAssigned) return aAssigned ? -1 : 1;
        return fa.fullName.localeCompare(fb.fullName);
      });

      groups.push({
        title: `Farmers in ${a.lgaJurisdiction} LGA`,
        items: sortedFarmers.map((f) => ({
          accountId: f.mobileAccount?.id ?? null,
          entityType: 'FARMER',
          entityId: f.id,
          displayName: f.fullName,
          subtitle: `${f.commodity} • ${f.ward} Ward • ${f.farmSize} ha`,
          roleLabel: 'Farmer',
          badge: f.memberId,
          avatarUrl: f.mobileAccount?.avatarUrl ?? null,
          state: f.state,
          lga: f.lga,
          ward: f.ward,
          online: this.onlineStatusAllowed(f.mobileAccount, isOnlineFn),
          messagingEnabled: true,
        })),
      });

      if (admins.length) {
        groups.push({
          title: 'NFSG Secretariat',
          items: this.filterContactsBySearch(
            admins.map((u) => ({
              accountId: u.mobileAccount?.id ?? null,
              entityType: 'ADMIN',
              entityId: u.id,
              displayName: u.fullName,
              subtitle: 'NFSG Secretariat Support',
              roleLabel: 'Secretariat',
              badge: u.role,
              avatarUrl: u.mobileAccount?.avatarUrl ?? null,
              state: null,
              lga: null,
              ward: null,
              online: u.mobileAccount ? isOnlineFn(u.mobileAccount.id) : false,
              messagingEnabled: true,
            })),
            q,
          ),
        });
      }

      return { groups: groups.filter((g) => g.items.length > 0) };
    }

    if (account.role === 'LGA_COORDINATOR' && account.lgaCoordinator?.status === 'APPROVED') {
      const c = account.lgaCoordinator;
      const farmerWhere: any = q
        ? {
            state: ieq(c.state),
            lga: ieq(c.lgaJurisdiction),
            OR: [
              { fullName: { contains: q, mode: 'insensitive' } },
              { memberId: { contains: q, mode: 'insensitive' } },
              { ward: { contains: q, mode: 'insensitive' } },
              { commodity: { contains: q, mode: 'insensitive' } },
            ],
          }
        : { state: ieq(c.state), lga: ieq(c.lgaJurisdiction) };

      const [agents, farmers, admins] = await Promise.all([
        this.prisma.wardAgent.findMany({
          where: { state: ieq(c.state), lgaJurisdiction: ieq(c.lgaJurisdiction), status: 'APPROVED' },
          include: { mobileAccount: { select: { id: true, avatarUrl: true, dashboardPrefs: true } } },
          orderBy: { fullName: 'asc' },
          take: 100,
        }),
        this.prisma.farmer.findMany({
          where: farmerWhere,
          include: {
            mobileAccount: { select: { id: true, avatarUrl: true, dashboardPrefs: true } },
            agentAssignment: { select: { wardAgent: { select: { fullName: true } } } },
          },
          orderBy: { fullName: 'asc' },
          take: 100,
        }),
        this.prisma.adminUser.findMany({
          where: { mobileAccount: { isNot: null } },
          include: { mobileAccount: { select: { id: true, avatarUrl: true, dashboardPrefs: true } } },
          take: 5,
        }),
      ]);

      groups.push({
        title: `Ward Agents (${c.lgaJurisdiction} LGA)`,
        items: this.filterContactsBySearch(
          agents.map((a) => ({
            accountId: a.mobileAccount?.id ?? null,
            entityType: 'WARD_AGENT',
            entityId: a.id,
            displayName: a.fullName,
            subtitle: `Ward Agent • ${a.ward || 'Unassigned'}`,
            roleLabel: 'Ward Agent',
            badge: a.agentId,
            avatarUrl: a.mobileAccount?.avatarUrl ?? null,
            state: a.state,
            lga: a.lgaJurisdiction,
            ward: a.ward ?? null,
            online: this.onlineStatusAllowed(a.mobileAccount, isOnlineFn),
            messagingEnabled: true,
          })),
          q,
        ),
      });

      groups.push({
        title: `Farmers (${c.lgaJurisdiction} LGA)`,
        items: farmers.map((f) => ({
          accountId: f.mobileAccount?.id ?? null,
          entityType: 'FARMER',
          entityId: f.id,
          displayName: f.fullName,
          subtitle: f.agentAssignment?.wardAgent
            ? `${f.ward} Ward • ${f.commodity} • Agent: ${f.agentAssignment.wardAgent.fullName}`
            : `${f.ward} Ward • ${f.commodity}`,
          roleLabel: 'Farmer',
          badge: f.memberId,
          avatarUrl: f.mobileAccount?.avatarUrl ?? null,
          state: f.state,
          lga: f.lga,
          ward: f.ward,
          online: this.onlineStatusAllowed(f.mobileAccount, isOnlineFn),
          messagingEnabled: true,
        })),
      });

      if (admins.length) {
        groups.push({
          title: 'NFSG Secretariat',
          items: this.filterContactsBySearch(
            admins.map((u) => ({
              accountId: u.mobileAccount?.id ?? null,
              entityType: 'ADMIN',
              entityId: u.id,
              displayName: u.fullName,
              subtitle: 'NFSG Secretariat Support',
              roleLabel: 'Secretariat',
              badge: u.role,
              avatarUrl: u.mobileAccount?.avatarUrl ?? null,
              state: null,
              lga: null,
              ward: null,
              online: u.mobileAccount ? isOnlineFn(u.mobileAccount.id) : false,
              messagingEnabled: true,
            })),
            q,
          ),
        });
      }

      return { groups: groups.filter((g) => g.items.length > 0) };
    }

    if (
      account.role === 'SUPPLIER' ||
      account.role === 'DISTRIBUTOR' ||
      account.role === 'AGRO_DEALER' ||
      account.role === 'OFF_TAKER' ||
      account.role === 'WARD_AGENT' ||
      account.role === 'LGA_COORDINATOR'
    ) {
      const admins = await this.prisma.adminUser.findMany({
        include: { mobileAccount: { select: { id: true, avatarUrl: true } } },
        orderBy: { createdAt: 'asc' },
        take: 8,
      });
      if (admins.length) {
        groups.push({
          title: 'NFSG Secretariat Support',
          items: this.filterContactsBySearch(
            admins.map((u) => ({
              accountId: u.mobileAccount?.id ?? null,
              entityType: 'ADMIN',
              entityId: u.id,
              displayName: u.fullName,
              subtitle: 'NFSG Secretariat Support & Onboarding Help',
              roleLabel: 'Secretariat',
              badge: u.role,
              avatarUrl: u.mobileAccount?.avatarUrl ?? null,
              state: null,
              lga: null,
              ward: null,
              online: u.mobileAccount ? isOnlineFn(u.mobileAccount.id) : false,
              messagingEnabled: true,
            })),
            q,
          ),
        });
      }
      return { groups: groups.filter((g) => g.items.length > 0) };
    }

    if (account.role !== 'STAFF' && account.role !== 'SUPER_ADMIN') {
      return { groups: [] };
    }

    // STAFF / SUPER_ADMIN can reach coordinators, ward agents, partners, or farmers
    const [coords, agents, farmers] = await Promise.all([
      this.prisma.lgaCoordinator.findMany({
        where: { status: 'APPROVED' },
        include: { mobileAccount: { select: { id: true, avatarUrl: true } } },
        take: 60,
      }),
      this.prisma.wardAgent.findMany({
        where: { status: 'APPROVED' },
        include: { mobileAccount: { select: { id: true, avatarUrl: true } } },
        take: 60,
      }),
      this.prisma.farmer.findMany({
        where: q
          ? {
              OR: [
                { fullName: { contains: q, mode: 'insensitive' } },
                { memberId: { contains: q, mode: 'insensitive' } },
                { lga: { contains: q, mode: 'insensitive' } },
              ],
            }
          : undefined,
        include: { mobileAccount: { select: { id: true, avatarUrl: true } } },
        orderBy: { createdAt: 'desc' },
        take: 60,
      }),
    ]);

    groups.push({
      title: 'LGA Coordinators',
      items: this.filterContactsBySearch(
        coords.map((c) => ({
          accountId: c.mobileAccount?.id ?? null,
          entityType: 'LGA_COORDINATOR',
          entityId: c.id,
          displayName: c.fullName,
          subtitle: `${c.lgaJurisdiction}, ${c.state}`,
          roleLabel: 'LGA Coordinator',
          badge: c.coordinatorId,
          avatarUrl: c.mobileAccount?.avatarUrl ?? null,
          state: c.state,
          lga: c.lgaJurisdiction,
          ward: null,
          online: c.mobileAccount ? isOnlineFn(c.mobileAccount.id) : false,
          messagingEnabled: true,
        })),
        q,
      ),
    });
    groups.push({
      title: 'Ward Agents',
      items: this.filterContactsBySearch(
        agents.map((a) => ({
          accountId: a.mobileAccount?.id ?? null,
          entityType: 'WARD_AGENT',
          entityId: a.id,
          displayName: a.fullName,
          subtitle: `${a.ward || ''}, ${a.lgaJurisdiction}`,
          roleLabel: 'Ward Agent',
          badge: a.agentId,
          avatarUrl: a.mobileAccount?.avatarUrl ?? null,
          state: a.state,
          lga: a.lgaJurisdiction,
          ward: a.ward ?? null,
          online: a.mobileAccount ? isOnlineFn(a.mobileAccount.id) : false,
          messagingEnabled: true,
        })),
        q,
      ),
    });
    groups.push({
      title: 'Farmers',
      items: farmers.map((f) => ({
        accountId: f.mobileAccount?.id ?? null,
        entityType: 'FARMER',
        entityId: f.id,
        displayName: f.fullName,
        subtitle: `${f.commodity} • ${f.lga}, ${f.state}`,
        roleLabel: 'Farmer',
        badge: f.memberId,
        avatarUrl: f.mobileAccount?.avatarUrl ?? null,
        state: f.state,
        lga: f.lga,
        ward: f.ward,
        online: f.mobileAccount ? isOnlineFn(f.mobileAccount.id) : false,
        messagingEnabled: true,
      })),
    });

    return { groups: groups.filter((g) => g.items.length > 0) };
  }

  private assertValidEntityType(raw: string): MessagingEntityType {
    const upper = (raw || '').trim().toUpperCase() as MessagingEntityType;
    if (!VALID_ENTITY_TYPES.has(upper)) {
      throw new BadRequestException('Unsupported profile category');
    }
    return upper;
  }

  /**
   * Returns strictly non-sensitive profile metadata for external/directory viewing.
   * Never exposes phoneNumber, email, NIN, VIN, BVN, dateOfBirth, slip refs, or private addresses.
   */
  async getSafePublicProfile(
    viewer: AuthedMobileAccount,
    rawEntityType: string,
    entityId: string,
    isOnlineFn: (accountId: string) => boolean,
    ip?: string,
  ): Promise<SafePublicProfile> {
    const entityType = this.assertValidEntityType(rawEntityType);
    const isAdmin = viewer.role === 'STAFF' || viewer.role === 'SUPER_ADMIN';

    if (entityType === 'WARD_AGENT') {
      const a = await this.prisma.wardAgent.findUnique({
        where: { id: entityId },
        include: { mobileAccount: { select: { id: true, avatarUrl: true, dashboardPrefs: true } } },
      });
      if (!a) throw new NotFoundException('Ward Agent not found');
      if (a.status !== 'APPROVED' && !isAdmin && viewer.wardAgentId !== a.id) {
        await this.auditDenied(viewer.id, 'Ward Agent profile is not publicly active.', a.mobileAccount?.id, undefined, { entityType, entityId }, ip);
      }
      const isSelf = viewer.wardAgentId === a.id;
      const canTalk =
        !isSelf &&
        a.status === 'APPROVED' &&
        (isAdmin ||
          viewer.role === 'FARMER' ||
          (viewer.role === 'LGA_COORDINATOR' &&
            normStr(viewer.lgaCoordinator?.state) === normStr(a.state) &&
            normStr(viewer.lgaCoordinator?.lgaJurisdiction) === normStr(a.lgaJurisdiction)));

      return {
        entityType: 'WARD_AGENT',
        entityId: a.id,
        accountId: a.mobileAccount?.id ?? null,
        displayName: a.fullName,
        roleLabel: 'Ward Agent',
        badge: a.agentId,
        avatarUrl: a.mobileAccount?.avatarUrl ?? null,
        online: this.onlineStatusAllowed(a.mobileAccount, isOnlineFn),
        verified: a.status === 'APPROVED',
        state: a.state,
        lga: a.lgaJurisdiction,
        ward: a.ward ?? null,
        summaryItems: [
          { label: 'Agent ID', value: a.agentId },
          { label: 'Assigned Ward', value: a.ward || 'Pending ward' },
          { label: 'LGA Jurisdiction', value: a.lgaJurisdiction },
          { label: 'State', value: a.state },
          { label: 'Verification Status', value: a.status },
        ],
        canMessage: canTalk,
        canCall: canTalk,
        canShare: a.status === 'APPROVED',
      };
    }

    if (entityType === 'LGA_COORDINATOR') {
      const c = await this.prisma.lgaCoordinator.findUnique({
        where: { id: entityId },
        include: { mobileAccount: { select: { id: true, avatarUrl: true, dashboardPrefs: true } } },
      });
      if (!c) throw new NotFoundException('LGA Coordinator not found');
      if (c.status !== 'APPROVED' && !isAdmin && viewer.lgaCoordinatorId !== c.id) {
        await this.auditDenied(viewer.id, 'LGA Coordinator profile is not publicly active.', c.mobileAccount?.id, undefined, { entityType, entityId }, ip);
      }
      const isSelf = viewer.lgaCoordinatorId === c.id;
      const canTalk =
        !isSelf &&
        c.status === 'APPROVED' &&
        (isAdmin ||
          viewer.role === 'FARMER' ||
          (viewer.role === 'WARD_AGENT' &&
            normStr(viewer.wardAgent?.state) === normStr(c.state) &&
            normStr(viewer.wardAgent?.lgaJurisdiction) === normStr(c.lgaJurisdiction)));

      return {
        entityType: 'LGA_COORDINATOR',
        entityId: c.id,
        accountId: c.mobileAccount?.id ?? null,
        displayName: c.fullName,
        roleLabel: 'LGA Coordinator',
        badge: c.coordinatorId,
        avatarUrl: c.mobileAccount?.avatarUrl ?? null,
        online: this.onlineStatusAllowed(c.mobileAccount, isOnlineFn),
        verified: c.status === 'APPROVED',
        state: c.state,
        lga: c.lgaJurisdiction,
        ward: null,
        summaryItems: [
          { label: 'Coordinator ID', value: c.coordinatorId },
          { label: 'LGA Jurisdiction', value: c.lgaJurisdiction },
          { label: 'State', value: c.state },
          { label: 'Verification Status', value: c.status },
        ],
        canMessage: canTalk,
        canCall: canTalk,
        canShare: c.status === 'APPROVED',
      };
    }

    if (entityType === 'FARMER') {
      const f = await this.prisma.farmer.findUnique({
        where: { id: entityId },
        include: {
          mobileAccount: { select: { id: true, avatarUrl: true, dashboardPrefs: true } },
          agentAssignment: { select: { wardAgentId: true, wardAgent: { select: { fullName: true } } } },
          farms: {
            orderBy: [{ isPrimary: 'desc' }, { createdAt: 'desc' }],
            take: 15,
            select: {
              id: true,
              name: true,
              commodity: true,
              address: true,
              ward: true,
              lga: true,
              state: true,
              latitude: true,
              longitude: true,
              declaredAreaHa: true,
              measuredAreaHa: true,
              verifiedAreaHa: true,
              verifiedAt: true,
              verifiedBy: true,
              photos: true,
              status: true,
              mappedByAgent: {
                select: {
                  id: true,
                  agentId: true,
                  fullName: true,
                  ward: true,
                  mobileAccount: { select: { id: true, avatarUrl: true } },
                },
              },
              visits: {
                orderBy: { visitedAt: 'desc' },
                take: 1,
                select: { visitedAt: true },
              },
              measurements: {
                where: { source: 'AGENT' },
                orderBy: { createdAt: 'desc' },
                take: 5,
                select: {
                  id: true,
                  method: true,
                  polygon: true,
                  areaSqm: true,
                  perimeterM: true,
                  pointCount: true,
                  avgAccuracyM: true,
                  photos: true,
                  reviewStatus: true,
                  reviewedByName: true,
                  reviewedAt: true,
                  createdAt: true,
                },
              },
            },
          },
          _count: { select: { farms: true } },
        },
      });
      if (!f) throw new NotFoundException('Farmer record not found');

      const sameLgaAsAgent =
        viewer.role === 'WARD_AGENT' &&
        viewer.wardAgent?.status === 'APPROVED' &&
        normStr(viewer.wardAgent.state) === normStr(f.state) &&
        normStr(viewer.wardAgent.lgaJurisdiction) === normStr(f.lga);
      const sameLgaAsCoord =
        viewer.role === 'LGA_COORDINATOR' &&
        viewer.lgaCoordinator?.status === 'APPROVED' &&
        normStr(viewer.lgaCoordinator.state) === normStr(f.state) &&
        normStr(viewer.lgaCoordinator.lgaJurisdiction) === normStr(f.lga);
      const explicitForAgent =
        viewer.role === 'WARD_AGENT' && !!viewer.wardAgentId && f.agentAssignment?.wardAgentId === viewer.wardAgentId;

      let sharesConvo = false;
      if (!isAdmin && !sameLgaAsAgent && !sameLgaAsCoord && !explicitForAgent && f.mobileAccount?.id) {
        const shared = await this.prisma.conversation.findFirst({
          where: {
            AND: [
              { participants: { some: { accountId: viewer.id } } },
              { participants: { some: { accountId: f.mobileAccount.id } } },
            ],
          },
          select: { id: true },
        });
        sharesConvo = !!shared;
      }

      const isSelf = viewer.farmerId === f.id;
      if (!isSelf && !isAdmin && !sameLgaAsAgent && !sameLgaAsCoord && !explicitForAgent && !sharesConvo) {
        await this.auditDenied(
          viewer.id,
          'You do not have permission to view this farmer profile.',
          f.mobileAccount?.id,
          undefined,
          { entityType, entityId },
          ip,
        );
      }

      const canInitiate = !isSelf && (isAdmin || sameLgaAsAgent || sameLgaAsCoord || explicitForAgent);
      const rawFarmSize = (f.farmSize || '').trim();
      const formattedFarmSize = rawFarmSize
        ? /\b(ha|hectare|hectares|acre|acres)\b/i.test(rawFarmSize)
          ? rawFarmSize
          : `${rawFarmSize} ha`
        : 'Not specified';
      const farmAddress = f.farms.find((fm) => fm.address?.trim())?.address?.trim() || null;
      const fallbackAddress = [
        f.ward ? `${f.ward} Ward` : null,
        f.lga ? `${f.lga} LGA` : null,
        f.state || null,
      ]
        .filter(Boolean)
        .join(', ');
      const primaryAddress = farmAddress || fallbackAddress || null;

      return {
        entityType: 'FARMER',
        entityId: f.id,
        accountId: f.mobileAccount?.id ?? null,
        displayName: f.fullName,
        roleLabel: 'Registered Farmer',
        badge: f.memberId,
        avatarUrl: f.mobileAccount?.avatarUrl ?? null,
        online: this.onlineStatusAllowed(f.mobileAccount, isOnlineFn),
        verified: f.status === 'APPROVED',
        state: f.state,
        lga: f.lga,
        ward: f.ward,
        address: primaryAddress,
        farms: f.farms.map((fm) => {
          const approvedMeas =
            fm.measurements.find((m) => m.reviewStatus === 'APPROVED') ||
            (fm.status === 'VERIFIED' ? fm.measurements[0] : null) ||
            null;
          const farmPhotos = Array.isArray(fm.photos)
            ? (fm.photos as unknown[]).filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
            : [];
          const measPhotos = Array.isArray(approvedMeas?.photos)
            ? (approvedMeas.photos as unknown[]).filter(
                (p): p is string => typeof p === 'string' && p.trim().length > 0,
              )
            : [];
          const mergedPhotos = Array.from(new Set([...farmPhotos, ...measPhotos])).slice(0, 15);
          const approvedAt = fm.verifiedAt ?? approvedMeas?.reviewedAt ?? approvedMeas?.createdAt ?? null;
          const approvedBy = fm.verifiedBy ?? approvedMeas?.reviewedByName ?? null;
          const visitedAt = fm.visits?.[0]?.visitedAt ?? approvedMeas?.createdAt ?? null;

          return {
            id: fm.id,
            name: fm.name,
            commodity: fm.commodity,
            address:
              fm.address?.trim() ||
              [fm.ward ? `${fm.ward} Ward` : null, fm.lga || null, fm.state || null]
                .filter(Boolean)
                .join(', ') ||
              null,
            areaHa: fm.verifiedAreaHa ?? fm.measuredAreaHa ?? fm.declaredAreaHa ?? null,
            status: fm.status,
            latitude: fm.latitude ?? null,
            longitude: fm.longitude ?? null,
            verifiedAt: fm.verifiedAt ? fm.verifiedAt.toISOString() : null,
            verifiedBy: approvedBy,
            visitedAt: visitedAt ? visitedAt.toISOString() : null,
            mappedByAgent: fm.mappedByAgent
              ? {
                  id: fm.mappedByAgent.id,
                  agentId: fm.mappedByAgent.agentId,
                  fullName: fm.mappedByAgent.fullName,
                  ward: fm.mappedByAgent.ward ?? null,
                  avatarUrl: fm.mappedByAgent.mobileAccount?.avatarUrl ?? null,
                }
              : null,
            approvedMap:
              fm.status === 'VERIFIED' && approvedMeas
                ? {
                    measurementId: approvedMeas.id,
                    method: approvedMeas.method,
                    polygon: Array.isArray(approvedMeas.polygon) ? (approvedMeas.polygon as number[][]) : [],
                    areaSqm: approvedMeas.areaSqm,
                    areaHa: +(approvedMeas.areaSqm / 10000).toFixed(4),
                    perimeterM: approvedMeas.perimeterM,
                    pointCount: approvedMeas.pointCount,
                    avgAccuracyM: approvedMeas.avgAccuracyM ?? null,
                    photos: mergedPhotos,
                    recordedAt: approvedMeas.createdAt.toISOString(),
                    approvedAt: approvedAt ? approvedAt.toISOString() : null,
                    approvedBy,
                  }
                : null,
          };
        }),
        summaryItems: [
          { label: 'Member ID', value: f.memberId },
          { label: 'Primary Commodity', value: f.commodity },
          { label: 'Declared Farm Size', value: formattedFarmSize },
          { label: 'Mapped Plots', value: String(f._count.farms) },
          ...(primaryAddress ? [{ label: 'Address', value: primaryAddress }] : []),
          { label: 'Location', value: `${f.ward} Ward, ${f.lga}, ${f.state}` },
          ...(f.farmersAssociation ? [{ label: 'Cooperative', value: f.farmersAssociation }] : []),
          ...(f.agentAssignment?.wardAgent
            ? [{ label: 'Assigned Ward Agent', value: f.agentAssignment.wardAgent.fullName }]
            : []),
        ],
        canMessage: canInitiate,
        canCall: canInitiate || sharesConvo,
        canShare: isAdmin || sameLgaAsAgent || sameLgaAsCoord || explicitForAgent,
      };
    }

    if (entityType === 'SUPPLIER') {
      const s = await this.prisma.supplier.findUnique({
        where: { id: entityId },
        include: { mobileAccount: { select: { id: true, avatarUrl: true, dashboardPrefs: true } } },
      });
      if (!s || (s.status !== 'APPROVED' && !isAdmin)) {
        throw new NotFoundException('Supplier profile unavailable');
      }
      const msgOn = (s.mobileAccount?.dashboardPrefs as any)?.messagingEnabled !== false;
      const canTalk = (viewer.role === 'FARMER' && msgOn) || isAdmin;
      return {
        entityType: 'SUPPLIER',
        entityId: s.id,
        accountId: s.mobileAccount?.id ?? null,
        displayName: s.companyName,
        roleLabel: 'Verified Input Supplier',
        badge: s.supplierId,
        avatarUrl: s.mobileAccount?.avatarUrl ?? null,
        online: this.onlineStatusAllowed(s.mobileAccount, isOnlineFn),
        verified: s.status === 'APPROVED',
        state: null,
        lga: null,
        ward: null,
        summaryItems: [
          { label: 'Supplier ID', value: s.supplierId },
          { label: 'Contact Representative', value: s.repName },
          { label: 'Inputs Supplied', value: (s.inputAvailable || []).join(', ') || 'Agro-inputs' },
        ],
        canMessage: canTalk,
        canCall: canTalk,
        canShare: true,
      };
    }

    if (entityType === 'DISTRIBUTOR') {
      const d = await this.prisma.distributor.findUnique({
        where: { id: entityId },
        include: { mobileAccount: { select: { id: true, avatarUrl: true, dashboardPrefs: true } } },
      });
      if (!d || (d.status !== 'APPROVED' && !isAdmin)) {
        throw new NotFoundException('Distributor profile unavailable');
      }
      const msgOn = (d.mobileAccount?.dashboardPrefs as any)?.messagingEnabled !== false;
      const canTalk = (viewer.role === 'FARMER' && msgOn) || isAdmin;
      return {
        entityType: 'DISTRIBUTOR',
        entityId: d.id,
        accountId: d.mobileAccount?.id ?? null,
        displayName: d.companyName,
        roleLabel: 'Verified Distributor Hub',
        badge: d.distributorId,
        avatarUrl: d.mobileAccount?.avatarUrl ?? null,
        online: this.onlineStatusAllowed(d.mobileAccount, isOnlineFn),
        verified: d.status === 'APPROVED',
        state: d.state,
        lga: d.lgaCovered,
        ward: null,
        summaryItems: [
          { label: 'Distributor ID', value: d.distributorId },
          { label: 'Hub Lead', value: d.name },
          { label: 'Coverage', value: `${d.lgaCovered}, ${d.state}` },
        ],
        canMessage: canTalk,
        canCall: canTalk,
        canShare: true,
      };
    }

    const u = await this.prisma.adminUser.findUnique({
      where: { id: entityId },
      include: { mobileAccount: { select: { id: true, avatarUrl: true } } },
    });
    if (!u) throw new NotFoundException('Secretariat contact not found');
    return {
      entityType: 'ADMIN',
      entityId: u.id,
      accountId: u.mobileAccount?.id ?? null,
      displayName: u.fullName,
      roleLabel: 'NFSG Secretariat Support',
      badge: u.role,
      avatarUrl: u.mobileAccount?.avatarUrl ?? null,
      online: u.mobileAccount ? isOnlineFn(u.mobileAccount.id) : false,
      verified: true,
      state: null,
      lga: null,
      ward: null,
      summaryItems: [{ label: 'Department', value: 'NFSG Secretariat Support Desk' }],
      canMessage: true,
      canCall: true,
      canShare: true,
    };
  }

  async resolveContactCardSnapshot(
    actor: AuthedMobileAccount,
    rawEntityType: string,
    entityId: string,
    isOnlineFn: (accountId: string) => boolean,
    ip?: string,
  ): Promise<SharedContactSnapshot> {
    const profile = await this.getSafePublicProfile(actor, rawEntityType, entityId, isOnlineFn, ip);
    if (!profile.canShare) {
      await this.auditDenied(
        actor.id,
        'You cannot share this contact.',
        profile.accountId ?? undefined,
        undefined,
        { entityType: profile.entityType, entityId: profile.entityId },
        ip,
      );
    }
    const loc = [profile.ward ? `${profile.ward} Ward` : null, profile.lga, profile.state]
      .filter(Boolean)
      .join(', ');
    return {
      entityType: profile.entityType,
      entityId: profile.entityId,
      displayName: profile.displayName,
      roleLabel: profile.roleLabel,
      subtitle: loc ? `${profile.roleLabel} • ${loc}` : profile.roleLabel,
      badge: profile.badge,
      avatarUrl: profile.avatarUrl,
      state: profile.state,
      lga: profile.lga,
      ward: profile.ward,
    };
  }
}
