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
  entityType: 'FARMER' | 'WARD_AGENT' | 'LGA_COORDINATOR' | 'SUPPLIER' | 'DISTRIBUTOR' | 'ADMIN';
  entityId: string;
  displayName: string;
  subtitle: string;
  badge: string | null;
  avatarUrl: string | null;
  online: boolean;
  messagingEnabled: boolean;
}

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

    // Rule 1: Farmer -> Assigned Ward Agent
    if (actor.role === 'FARMER' && target.role === 'WARD_AGENT') {
      if (!actor.farmer || !target.wardAgent || target.wardAgent.status !== 'APPROVED') {
        await this.auditDenied(actor.id, 'Only your approved Ward Agent can be messaged.', target.id, undefined, undefined, ip);
      }
      const f = actor.farmer!;
      const a = target.wardAgent!;
      const sameWard =
        normStr(f.state) === normStr(a.state) &&
        normStr(f.lga) === normStr(a.lgaJurisdiction) &&
        normStr(f.ward) === normStr(a.ward);
      if (!sameWard) {
        await this.auditDenied(
          actor.id,
          'You can only message the Ward Agent assigned to your registered ward.',
          target.id,
          undefined,
          { farmerWard: f.ward, agentWard: a.ward },
          ip,
        );
      }
      let farmId: string | null = null;
      if (dto.farmId) {
        const farm = await this.prisma.farm.findFirst({ where: { id: dto.farmId, farmerId: f.id } });
        if (!farm) throw new NotFoundException('Farm does not belong to your account');
        farmId = farm.id;
      }
      return { target, conversationType: farmId ? 'ASSIGNMENT' : 'FARMER_AGENT', farmId };
    }

    // Rule 2: Ward Agent -> Assigned Farmer (+ Assignment link)
    if (actor.role === 'WARD_AGENT' && target.role === 'FARMER') {
      if (!actor.wardAgent || actor.wardAgent.status !== 'APPROVED' || !target.farmer) {
        await this.auditDenied(actor.id, 'Approved Ward Agent assignment required.', target.id, undefined, undefined, ip);
      }
      const a = actor.wardAgent!;
      const f = target.farmer!;
      const sameWard =
        normStr(f.state) === normStr(a.state) &&
        normStr(f.lga) === normStr(a.lgaJurisdiction) &&
        normStr(f.ward) === normStr(a.ward);
      if (!sameWard) {
        await this.auditDenied(
          actor.id,
          'You can only message farmers assigned to your ward.',
          target.id,
          undefined,
          { agentWard: a.ward, farmerWard: f.ward },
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

  async getEligibleContacts(
    account: AuthedMobileAccount,
    isOnlineFn: (accountId: string) => boolean,
  ): Promise<{ groups: { title: string; items: EligibleContactItem[] }[] }> {
    const groups: { title: string; items: EligibleContactItem[] }[] = [];

    if (account.role === 'FARMER' && account.farmer) {
      const f = account.farmer;
      const [agents, suppliers, distributors, admins] = await Promise.all([
        this.prisma.wardAgent.findMany({
          where: {
            state: ieq(f.state),
            lgaJurisdiction: ieq(f.lga),
            ward: ieq(f.ward),
            status: 'APPROVED',
          },
          include: { mobileAccount: { select: { id: true, avatarUrl: true, dashboardPrefs: true } } },
          take: 10,
        }),
        this.prisma.supplier.findMany({
          where: { status: 'APPROVED' },
          include: { mobileAccount: { select: { id: true, avatarUrl: true, dashboardPrefs: true } } },
          orderBy: { companyName: 'asc' },
          take: 40,
        }),
        this.prisma.distributor.findMany({
          where: { status: 'APPROVED' },
          include: { mobileAccount: { select: { id: true, avatarUrl: true, dashboardPrefs: true } } },
          orderBy: { companyName: 'asc' },
          take: 40,
        }),
        this.prisma.adminUser.findMany({
          where: { mobileAccount: { isNot: null } },
          include: { mobileAccount: { select: { id: true, avatarUrl: true, dashboardPrefs: true } } },
          take: 5,
        }),
      ]);

      groups.push({
        title: 'Assigned Ward Agent',
        items: agents.map((a) => ({
          accountId: a.mobileAccount?.id ?? null,
          entityType: 'WARD_AGENT',
          entityId: a.id,
          displayName: a.fullName,
          subtitle: `${a.ward} Ward • ${a.lgaJurisdiction}, ${a.state}`,
          badge: a.agentId,
          avatarUrl: a.mobileAccount?.avatarUrl ?? null,
          online:
            a.mobileAccount && (a.mobileAccount.dashboardPrefs as any)?.showOnlineStatus !== false
              ? isOnlineFn(a.mobileAccount.id)
              : false,
          messagingEnabled: true,
        })),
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
            badge: s.supplierId,
            avatarUrl: s.mobileAccount?.avatarUrl ?? null,
            online:
              s.mobileAccount && (s.mobileAccount.dashboardPrefs as any)?.showOnlineStatus !== false
                ? isOnlineFn(s.mobileAccount.id)
                : false,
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
            badge: d.distributorId,
            avatarUrl: d.mobileAccount?.avatarUrl ?? null,
            online:
              d.mobileAccount && (d.mobileAccount.dashboardPrefs as any)?.showOnlineStatus !== false
                ? isOnlineFn(d.mobileAccount.id)
                : false,
            messagingEnabled: true,
          })),
      ];

      groups.push({ title: 'Verified Organisations & Services', items: orgItems });

      if (admins.length) {
        groups.push({
          title: 'NFSG Support Desk',
          items: admins.map((u) => ({
            accountId: u.mobileAccount?.id ?? null,
            entityType: 'ADMIN',
            entityId: u.id,
            displayName: u.fullName,
            subtitle: 'NFSG Secretariat Support',
            badge: u.role,
            avatarUrl: u.mobileAccount?.avatarUrl ?? null,
            online: u.mobileAccount ? isOnlineFn(u.mobileAccount.id) : false,
            messagingEnabled: true,
          })),
        });
      }

      return { groups: groups.filter((g) => g.items.length > 0) };
    }

    if (account.role === 'WARD_AGENT' && account.wardAgent?.status === 'APPROVED' && account.wardAgent.ward) {
      const a = account.wardAgent;
      const [farmers, coords, admins] = await Promise.all([
        this.prisma.farmer.findMany({
          where: { state: ieq(a.state), lga: ieq(a.lgaJurisdiction), ward: ieq(a.ward) },
          include: { mobileAccount: { select: { id: true, avatarUrl: true, dashboardPrefs: true } } },
          orderBy: { fullName: 'asc' },
          take: 60,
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
        items: coords.map((c) => ({
          accountId: c.mobileAccount?.id ?? null,
          entityType: 'LGA_COORDINATOR',
          entityId: c.id,
          displayName: c.fullName,
          subtitle: `LG Coordinator • ${c.lgaJurisdiction}`,
          badge: c.coordinatorId,
          avatarUrl: c.mobileAccount?.avatarUrl ?? null,
          online:
            c.mobileAccount && (c.mobileAccount.dashboardPrefs as any)?.showOnlineStatus !== false
              ? isOnlineFn(c.mobileAccount.id)
              : false,
          messagingEnabled: true,
        })),
      });

      groups.push({
        title: `Assigned Ward Farmers (${a.ward})`,
        items: farmers.map((f) => ({
          accountId: f.mobileAccount?.id ?? null,
          entityType: 'FARMER',
          entityId: f.id,
          displayName: f.fullName,
          subtitle: `${f.commodity} • ${f.farmSize} ha`,
          badge: f.memberId,
          avatarUrl: f.mobileAccount?.avatarUrl ?? null,
          online:
            f.mobileAccount && (f.mobileAccount.dashboardPrefs as any)?.showOnlineStatus !== false
              ? isOnlineFn(f.mobileAccount.id)
              : false,
          messagingEnabled: true,
        })),
      });

      if (admins.length) {
        groups.push({
          title: 'NFSG Secretariat',
          items: admins.map((u) => ({
            accountId: u.mobileAccount?.id ?? null,
            entityType: 'ADMIN',
            entityId: u.id,
            displayName: u.fullName,
            subtitle: 'NFSG Secretariat Support',
            badge: u.role,
            avatarUrl: u.mobileAccount?.avatarUrl ?? null,
            online: u.mobileAccount ? isOnlineFn(u.mobileAccount.id) : false,
            messagingEnabled: true,
          })),
        });
      }

      return { groups: groups.filter((g) => g.items.length > 0) };
    }

    if (account.role === 'LGA_COORDINATOR' && account.lgaCoordinator?.status === 'APPROVED') {
      const c = account.lgaCoordinator;
      const [agents, admins] = await Promise.all([
        this.prisma.wardAgent.findMany({
          where: { state: ieq(c.state), lgaJurisdiction: ieq(c.lgaJurisdiction), status: 'APPROVED' },
          include: { mobileAccount: { select: { id: true, avatarUrl: true, dashboardPrefs: true } } },
          orderBy: { fullName: 'asc' },
          take: 80,
        }),
        this.prisma.adminUser.findMany({
          where: { mobileAccount: { isNot: null } },
          include: { mobileAccount: { select: { id: true, avatarUrl: true, dashboardPrefs: true } } },
          take: 5,
        }),
      ]);

      groups.push({
        title: `Ward Agents (${c.lgaJurisdiction} LGA)`,
        items: agents.map((a) => ({
          accountId: a.mobileAccount?.id ?? null,
          entityType: 'WARD_AGENT',
          entityId: a.id,
          displayName: a.fullName,
          subtitle: `Ward Agent • ${a.ward || 'Unassigned'}`,
          badge: a.agentId,
          avatarUrl: a.mobileAccount?.avatarUrl ?? null,
          online:
            a.mobileAccount && (a.mobileAccount.dashboardPrefs as any)?.showOnlineStatus !== false
              ? isOnlineFn(a.mobileAccount.id)
              : false,
          messagingEnabled: true,
        })),
      });

      if (admins.length) {
        groups.push({
          title: 'NFSG Secretariat',
          items: admins.map((u) => ({
            accountId: u.mobileAccount?.id ?? null,
            entityType: 'ADMIN',
            entityId: u.id,
            displayName: u.fullName,
            subtitle: 'NFSG Secretariat Support',
            badge: u.role,
            avatarUrl: u.mobileAccount?.avatarUrl ?? null,
            online: u.mobileAccount ? isOnlineFn(u.mobileAccount.id) : false,
            messagingEnabled: true,
          })),
        });
      }

      return { groups: groups.filter((g) => g.items.length > 0) };
    }

    if (account.role === 'SUPPLIER' || account.role === 'DISTRIBUTOR') {
      const admins = await this.prisma.adminUser.findMany({
        where: { mobileAccount: { isNot: null } },
        include: { mobileAccount: { select: { id: true, avatarUrl: true } } },
        take: 5,
      });
      if (admins.length) {
        groups.push({
          title: 'NFSG Secretariat Support',
          items: admins.map((u) => ({
            accountId: u.mobileAccount?.id ?? null,
            entityType: 'ADMIN',
            entityId: u.id,
            displayName: u.fullName,
            subtitle: 'Reply to farmers in existing Chats or contact Support',
            badge: u.role,
            avatarUrl: u.mobileAccount?.avatarUrl ?? null,
            online: u.mobileAccount ? isOnlineFn(u.mobileAccount.id) : false,
            messagingEnabled: true,
          })),
        });
      }
      return { groups };
    }

    // STAFF / SUPER_ADMIN can reach coordinators, ward agents, partners, or farmers
    const [coords, agents, farmers] = await Promise.all([
      this.prisma.lgaCoordinator.findMany({
        where: { status: 'APPROVED' },
        include: { mobileAccount: { select: { id: true, avatarUrl: true } } },
        take: 30,
      }),
      this.prisma.wardAgent.findMany({
        where: { status: 'APPROVED' },
        include: { mobileAccount: { select: { id: true, avatarUrl: true } } },
        take: 30,
      }),
      this.prisma.farmer.findMany({
        include: { mobileAccount: { select: { id: true, avatarUrl: true } } },
        orderBy: { createdAt: 'desc' },
        take: 30,
      }),
    ]);

    groups.push({
      title: 'LGA Coordinators',
      items: coords.map((c) => ({
        accountId: c.mobileAccount?.id ?? null,
        entityType: 'LGA_COORDINATOR',
        entityId: c.id,
        displayName: c.fullName,
        subtitle: `${c.lgaJurisdiction}, ${c.state}`,
        badge: c.coordinatorId,
        avatarUrl: c.mobileAccount?.avatarUrl ?? null,
        online: c.mobileAccount ? isOnlineFn(c.mobileAccount.id) : false,
        messagingEnabled: true,
      })),
    });
    groups.push({
      title: 'Ward Agents',
      items: agents.map((a) => ({
        accountId: a.mobileAccount?.id ?? null,
        entityType: 'WARD_AGENT',
        entityId: a.id,
        displayName: a.fullName,
        subtitle: `${a.ward || ''}, ${a.lgaJurisdiction}`,
        badge: a.agentId,
        avatarUrl: a.mobileAccount?.avatarUrl ?? null,
        online: a.mobileAccount ? isOnlineFn(a.mobileAccount.id) : false,
        messagingEnabled: true,
      })),
    });
    groups.push({
      title: 'Farmers',
      items: farmers.map((f) => ({
        accountId: f.mobileAccount?.id ?? null,
        entityType: 'FARMER',
        entityId: f.id,
        displayName: f.fullName,
        subtitle: `${f.commodity} • ${f.lga}, ${f.state}`,
        badge: f.memberId,
        avatarUrl: f.mobileAccount?.avatarUrl ?? null,
        online: f.mobileAccount ? isOnlineFn(f.mobileAccount.id) : false,
        messagingEnabled: true,
      })),
    });

    return { groups: groups.filter((g) => g.items.length > 0) };
  }
}
