import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  SetMetadata,
  UnauthorizedException,
  createParamDecorator,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { MobileRole, Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { generateId, generateVerificationCode } from '../../common/utils/id.util';
import { MobileTokenService } from './mobile-token.service';

export const MOBILE_ROLES_KEY = 'mobileRoles';
export const MOBILE_ALLOW_PENDING_KEY = 'mobileAllowPending';
export const MOBILE_ALLOW_INCOMPLETE_ONBOARDING_KEY = 'mobileAllowIncompleteOnboarding';

/** Restrict a mobile route to specific roles (enforced server-side). */
export const MobileRoles = (...roles: MobileRole[]) => SetMetadata(MOBILE_ROLES_KEY, roles);
/** Allow accounts that are still awaiting approval (e.g. to read their own status). */
export const AllowPendingAccount = () => SetMetadata(MOBILE_ALLOW_PENDING_KEY, true);
/** Allow pre-dashboard / onboarding routes before the role checklist is finished. */
export const AllowIncompleteOnboarding = () => SetMetadata(MOBILE_ALLOW_INCOMPLETE_ONBOARDING_KEY, true);

export const mobileAccountInclude = {
  farmer: true,
  wardAgent: true,
  lgaCoordinator: true,
  supplier: true,
  distributor: true,
  agroDealer: true,
  offTaker: true,
  adminUser: {
    select: {
      id: true,
      fullName: true,
      username: true,
      email: true,
      role: true,
      createdAt: true,
    },
  },
} satisfies Prisma.MobileAccountInclude;

export type AuthedMobileAccount = Prisma.MobileAccountGetPayload<{ include: typeof mobileAccountInclude }>;

export const CurrentMobileAccount = createParamDecorator(
  (_: unknown, ctx: ExecutionContext): AuthedMobileAccount => ctx.switchToHttp().getRequest().mobileAccount,
);

@Injectable()
export class MobileAuthGuard implements CanActivate {
  constructor(
    private reflector: Reflector,
    private tokens: MobileTokenService,
    private prisma: PrismaService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest();
    const header: string = req.headers?.authorization || '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : null;
    if (!token) throw new UnauthorizedException('Authentication required');

    const payload = this.tokens.verify<{ sub: string }>(token, 'mobile_access');
    let account = await this.prisma.mobileAccount.findUnique({
      where: { id: payload.sub },
      include: mobileAccountInclude,
    });
    if (!account) throw new UnauthorizedException('Account not found');
    if (account.status === 'DELETED') throw new ForbiddenException('This account has been deleted.');
    if (account.status === 'SUSPENDED') throw new ForbiddenException('This account has been suspended. Contact NFSG support.');

    // Self-heal any non-farmer account created without its linked entity row
    account = await ensureRoleEntityRecord(this.prisma, account);

    // Re-derive role/approval live from authoritative records in the existing database.
    const nextRole = authoritativeRole(account);
    const effective = effectiveStatus({ ...account, role: nextRole });
    if (effective !== account.status || nextRole !== account.role) {
      account = await this.prisma.mobileAccount.update({
        where: { id: account.id },
        data: { status: effective, role: nextRole },
        include: mobileAccountInclude,
      });
    }

    if (account.status === 'DELETED' || account.status === 'SUSPENDED') {
      throw new ForbiddenException('This account is no longer active. Contact NFSG support.');
    }

    const roles = this.reflector.getAllAndOverride<MobileRole[]>(MOBILE_ROLES_KEY, [ctx.getHandler(), ctx.getClass()]);
    if (roles?.length && !roles.includes(account.role)) {
      throw new ForbiddenException('You do not have access to this resource');
    }

    // Security tightening: Pending accounts may still enter the app and read dashboards/profiles,
    // or perform explicitly allowed onboarding/profile mutations (@AllowPendingAccount),
    // but cannot perform privileged write actions (e.g. approving farms, assigning agents, field visits) until approved.
    const allowPending = this.reflector.getAllAndOverride<boolean>(MOBILE_ALLOW_PENDING_KEY, [
      ctx.getHandler(),
      ctx.getClass(),
    ]);
    const method = String(req.method || 'GET').toUpperCase();
    const isWriteAction = method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS';
    if (account.status === 'PENDING_APPROVAL' && isWriteAction && !allowPending) {
      throw new ForbiddenException(
        'Your account is awaiting NFSG approval before you can submit or modify official records.',
      );
    }

    req.mobileAccount = account;
    return true;
  }
}

export function authoritativeRole(account: AuthedMobileAccount): MobileRole {
  if (account.adminUser) {
    return account.adminUser.role === 'SUPER_ADMIN' ? 'SUPER_ADMIN' : 'STAFF';
  }
  if (account.lgaCoordinator) return 'LGA_COORDINATOR';
  if (account.wardAgent) return 'WARD_AGENT';
  if (account.supplier) return 'SUPPLIER';
  if (account.agroDealer) return 'AGRO_DEALER';
  if (account.offTaker) return 'OFF_TAKER';
  if (account.distributor) return 'DISTRIBUTOR';
  // Prevent privilege escalation: intendedRole can never elevate to STAFF or SUPER_ADMIN without a linked adminUser
  if (account.intendedRole && account.intendedRole !== 'STAFF' && account.intendedRole !== 'SUPER_ADMIN') {
    return account.intendedRole;
  }
  return 'FARMER';
}

export function effectiveStatus(account: AuthedMobileAccount) {
  if (account.status === 'DELETED') return 'DELETED' as const;
  if (account.status === 'SUSPENDED') return 'SUSPENDED' as const;
  if (account.role === 'SUPER_ADMIN' || account.role === 'STAFF') {
    return account.adminUser ? ('ACTIVE' as const) : ('SUSPENDED' as const);
  }
  if (account.role === 'WARD_AGENT') {
    const a = account.wardAgent;
    return a && a.status === 'APPROVED' && a.lgaJurisdiction ? ('ACTIVE' as const) : ('PENDING_APPROVAL' as const);
  }
  if (account.role === 'LGA_COORDINATOR') {
    const c = account.lgaCoordinator;
    return c && c.status === 'APPROVED' && c.lgaJurisdiction ? ('ACTIVE' as const) : ('PENDING_APPROVAL' as const);
  }
  if (account.role === 'SUPPLIER') {
    return account.supplier && !account.supplier.isDraft && account.supplier.status === 'APPROVED'
      ? ('ACTIVE' as const)
      : ('PENDING_APPROVAL' as const);
  }
  if (account.role === 'AGRO_DEALER') {
    return account.agroDealer && !account.agroDealer.isDraft && account.agroDealer.status === 'APPROVED'
      ? ('ACTIVE' as const)
      : ('PENDING_APPROVAL' as const);
  }
  if (account.role === 'OFF_TAKER') {
    return account.offTaker && !account.offTaker.isDraft && account.offTaker.status === 'APPROVED'
      ? ('ACTIVE' as const)
      : ('PENDING_APPROVAL' as const);
  }
  if (account.role === 'DISTRIBUTOR') {
    return account.distributor?.status === 'APPROVED' ? ('ACTIVE' as const) : ('PENDING_APPROVAL' as const);
  }
  if (account.farmer?.status === 'DECLINED') {
    return 'PENDING_APPROVAL' as const;
  }
  return 'ACTIVE' as const;
}

/** Case-insensitive equality filter helper for legacy free-text location columns. */
export const ieq = (value: string) => ({ equals: value.trim(), mode: 'insensitive' as const });

/**
 * Ensures WARD_AGENT and LGA_COORDINATOR mobile accounts always have a linked
 * WardAgent / LgaCoordinator entity record so they appear on the Admin Dashboard
 * and can use field endpoints and onboarding cleanly.
 */
export async function ensureRoleEntityRecord(
  prisma: PrismaService,
  account: AuthedMobileAccount,
): Promise<AuthedMobileAccount> {
  if (account.adminUserId || account.status === 'DELETED') return account;

  const targetRole =
    account.role === 'WARD_AGENT' || account.intendedRole === 'WARD_AGENT'
      ? 'WARD_AGENT'
      : account.role === 'LGA_COORDINATOR' || account.intendedRole === 'LGA_COORDINATOR'
        ? 'LGA_COORDINATOR'
        : null;

  if (targetRole === 'WARD_AGENT' && !account.wardAgentId && !account.lgaCoordinatorId) {
    const cleanEmail = account.email && !account.email.endsWith('.invalid') ? account.email.trim() : '';
    const existing = await prisma.wardAgent.findFirst({
      where: {
        mobileAccount: null,
        OR: [
          ...(cleanEmail ? [{ email: { equals: cleanEmail, mode: 'insensitive' as const } }] : []),
          ...(account.phoneNumber ? [{ phoneNumber: account.phoneNumber }] : []),
        ],
      },
    });
    const wardAgent =
      existing ??
      (await prisma.wardAgent.create({
        data: {
          agentId: generateId('NFSG-WARD'),
          verificationCode: generateVerificationCode(),
          fullName: (account.fullName || cleanEmail.split('@')[0] || 'Ward Agent').trim(),
          phoneNumber: account.phoneNumber || '',
          email: cleanEmail || account.email,
          nin: '',
          appointmentSlipRef: '',
          state: (account.state || '').trim(),
          lgaJurisdiction: (account.lga || '').trim(),
          status: 'PENDING',
        },
      }));
    return prisma.mobileAccount.update({
      where: { id: account.id },
      data: {
        wardAgentId: wardAgent.id,
        role: 'WARD_AGENT',
        claimStatus: 'VERIFIED',
      },
      include: mobileAccountInclude,
    });
  }

  if (targetRole === 'LGA_COORDINATOR' && !account.lgaCoordinatorId) {
    const cleanEmail = account.email && !account.email.endsWith('.invalid') ? account.email.trim() : '';
    const existing = await prisma.lgaCoordinator.findFirst({
      where: {
        mobileAccount: null,
        OR: [
          ...(cleanEmail ? [{ email: { equals: cleanEmail, mode: 'insensitive' as const } }] : []),
          ...(account.phoneNumber ? [{ phoneNumber: account.phoneNumber }] : []),
        ],
      },
    });
    const coordinator =
      existing ??
      (await prisma.lgaCoordinator.create({
        data: {
          coordinatorId: generateId('NFSG-LGA'),
          verificationCode: generateVerificationCode(),
          fullName: (account.fullName || cleanEmail.split('@')[0] || 'LGA Coordinator').trim(),
          phoneNumber: account.phoneNumber || '',
          email: cleanEmail || account.email,
          nin: '',
          appointmentSlipRef: '',
          state: (account.state || '').trim(),
          lgaJurisdiction: (account.lga || '').trim(),
          status: 'PENDING',
        },
      }));
    return prisma.mobileAccount.update({
      where: { id: account.id },
      data: {
        lgaCoordinatorId: coordinator.id,
        role: 'LGA_COORDINATOR',
        claimStatus: 'VERIFIED',
      },
      include: mobileAccountInclude,
    });
  }

  return account;
}
