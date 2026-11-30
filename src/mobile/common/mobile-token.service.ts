import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { createHash, createHmac, randomBytes } from 'crypto';
import { MobileAccount } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';

const ACCESS_TTL_SECONDS = 30 * 60;
const REFRESH_TTL_DAYS = 30;

/**
 * Mobile tokens are signed with a key that is DIFFERENT from the admin JWT key, so a
 * non-admin mobile token can never satisfy the admin JwtAuthGuard.
 * Only verified STAFF / SUPER_ADMIN accounts linked to an AdminUser receive an adminAccessToken.
 */
@Injectable()
export class MobileTokenService {
  private readonly secret: string;
  readonly otpPepper: string;

  constructor(
    config: ConfigService,
    private jwt: JwtService,
    private prisma: PrismaService,
  ) {
    const base = config.getOrThrow<string>('JWT_SECRET');
    this.secret =
      config.get<string>('MOBILE_JWT_SECRET') || createHmac('sha256', base).update('nfsg-mobile-access-v1').digest('hex');
    this.otpPepper = createHmac('sha256', base).update('nfsg-mobile-otp-v1').digest('hex');
  }

  signAccess(account: Pick<MobileAccount, 'id' | 'role'>) {
    const token = this.jwt.sign(
      { sub: account.id, role: account.role, typ: 'mobile_access' },
      { secret: this.secret, expiresIn: ACCESS_TTL_SECONDS, audience: 'nfsg-mobile' },
    );
    return { accessToken: token, expiresIn: ACCESS_TTL_SECONDS };
  }

  /** Issues a standard admin JWT matching AuthService.login only for verified AdminUser accounts. */
  signAdminAccess(admin: { id: string; email: string; role: string }) {
    return this.jwt.sign({ sub: admin.id, email: admin.email, role: admin.role });
  }

  signLookup(payload: {
    identifier: string;
    identifierType: 'PHONE' | 'EMAIL';
    farmerId?: string | null;
    role?: string | null;
  }) {
    return this.jwt.sign(
      { identifier: payload.identifier, identifierType: payload.identifierType, typ: 'mobile_lookup' },
      { secret: this.secret, expiresIn: 15 * 60, audience: 'nfsg-mobile' },
    );
  }

  verify<T extends Record<string, any>>(token: string, typ: 'mobile_access' | 'mobile_lookup'): T {
    try {
      const payload = this.jwt.verify(token, { secret: this.secret, audience: 'nfsg-mobile' });
      if (payload?.typ !== typ) throw new Error('wrong token type');
      return payload as T;
    } catch {
      throw new UnauthorizedException(
        typ === 'mobile_lookup' ? 'Your session expired. Please enter your phone number or email again.' : 'Session expired',
      );
    }
  }

  private hash(token: string) {
    return createHash('sha256').update(token).digest('hex');
  }

  async issueRefresh(accountId: string) {
    const token = randomBytes(48).toString('base64url');
    await this.prisma.mobileRefreshToken.create({
      data: {
        accountId,
        tokenHash: this.hash(token),
        expiresAt: new Date(Date.now() + REFRESH_TTL_DAYS * 86400_000),
      },
    });
    return token;
  }

  async issueSession(
    account: Pick<MobileAccount, 'id' | 'role'>,
    adminUser?: { id: string; email: string; role: string } | null,
  ) {
    const access = this.signAccess(account);
    const refreshToken = await this.issueRefresh(account.id);
    const adminAccessToken =
      adminUser && (account.role === 'STAFF' || account.role === 'SUPER_ADMIN')
        ? this.signAdminAccess(adminUser)
        : undefined;
    return { ...access, refreshToken, ...(adminAccessToken ? { adminAccessToken } : {}) };
  }

  /** Refresh-token rotation; reuse of a revoked token revokes every session of the account. */
  async rotate(refreshToken: string) {
    const record = await this.prisma.mobileRefreshToken.findUnique({
      where: { tokenHash: this.hash(refreshToken) },
      include: {
        account: {
          include: {
            adminUser: { select: { id: true, email: true, role: true } },
          },
        },
      },
    });
    if (!record) throw new UnauthorizedException('Session expired. Please sign in again.');
    if (record.revokedAt) {
      await this.prisma.mobileRefreshToken.updateMany({
        where: { accountId: record.accountId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      throw new UnauthorizedException('Session expired. Please sign in again.');
    }
    if (record.expiresAt < new Date() || record.account.status === 'SUSPENDED') {
      throw new UnauthorizedException('Session expired. Please sign in again.');
    }
    await this.prisma.mobileRefreshToken.update({ where: { id: record.id }, data: { revokedAt: new Date() } });
    return this.issueSession(record.account, record.account.adminUser);
  }

  async revoke(refreshToken: string) {
    await this.prisma.mobileRefreshToken.updateMany({
      where: { tokenHash: this.hash(refreshToken), revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }
}
