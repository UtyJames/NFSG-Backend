import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { createHmac, randomBytes, randomInt, scryptSync, timingSafeEqual } from 'crypto';
import {
  AdminRole,
  AgroDealer,
  Distributor,
  Farmer,
  LgaCoordinator,
  MobileRole,
  OffTaker,
  Supplier,
  WardAgent,
} from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { MailService } from '../../mail/mail.service';
import { MobileTokenService } from '../common/mobile-token.service';
import { NormalizedPhone, maskEmail, maskPhone, normalizePhone } from '../common/phone.util';
import {
  AuthedMobileAccount,
  authoritativeRole,
  effectiveStatus,
  ensureRoleEntityRecord,
  mobileAccountInclude,
} from '../common/mobile-auth.guard';
import { SmsService } from '../common/sms.service';
import { CompleteOnboardingDto, LookupDto, PinLoginDto, PublicRegistrationRole, RegisterStartDto } from '../dto/mobile.dto';
import { generateId, generateVerificationCode } from '../../common/utils/id.util';
import { signWebEmailOtpToken } from '../../common/utils/web-email-otp.util';
import { evaluateOnboarding } from './onboarding';
import { buildSession } from './session.builder';

const DEFAULT_OTP_TTL_MIN = 10;
const DEFAULT_OTP_RESEND_COOLDOWN_S = 60;
const DEFAULT_OTP_MAX_SENDS_PER_HOUR = 5;
const DEFAULT_OTP_MAX_ATTEMPTS = 5;
const MAX_CLAIM_ATTEMPTS = 5;

const DEMO_BYPASS_PHONE = '+2348030002468';
const DEMO_BYPASS_EMAIL = 'demo.investor@nfsg.org.ng';
const DEMO_BYPASS_CODE = '246810';

/**
 * Returns a fixed 6-digit OTP ONLY for:
 * 1) A single explicit Play Store / App Store reviewer account configured via
 *    PLAY_REVIEWER_EMAIL + PLAY_REVIEWER_OTP (strictly 6 digits) in server env vars; OR
 * 2) The non-production demo account (or when MOBILE_DEMO_BYPASS_ENABLED=true).
 * Returns null for all regular users.
 */
export function resolveStaticOtpOverride(identifier?: string | null, email?: string | null): string | null {
  const idClean = (identifier || '').trim().toLowerCase();
  const emClean = (email || '').trim().toLowerCase();

  const reviewerEmail = (process.env.PLAY_REVIEWER_EMAIL || '').trim().toLowerCase();
  const reviewerOtp = (process.env.PLAY_REVIEWER_OTP || '').trim();
  if (
    reviewerEmail &&
    /^\d{6}$/.test(reviewerOtp) &&
    (idClean === reviewerEmail || emClean === reviewerEmail)
  ) {
    return reviewerOtp;
  }

  if (process.env.NODE_ENV === 'production' && process.env.MOBILE_DEMO_BYPASS_ENABLED !== 'true') {
    return null;
  }
  if (idClean === DEMO_BYPASS_PHONE || idClean === DEMO_BYPASS_EMAIL || emClean === DEMO_BYPASS_EMAIL) {
    return DEMO_BYPASS_CODE;
  }
  return null;
}

function isDemoBypassCredential(identifier?: string | null, email?: string | null): boolean {
  return resolveStaticOtpOverride(identifier, email) !== null;
}

type FarmerMatch = Pick<
  Farmer,
  'id' | 'email' | 'emailVerifiedAt' | 'pendingEmail' | 'phoneNumber' | 'nin' | 'vin' | 'idNumber' | 'memberId'
>;

interface Matches {
  account: AuthedMobileAccount | null;
  adminUser: { id: string; fullName: string; username: string; email: string; role: AdminRole } | null;
  farmers: FarmerMatch[];
  wardAgent: WardAgent | null;
  lgaCoordinator: LgaCoordinator | null;
  supplier: Supplier | null;
  distributor: Distributor | null;
  agroDealer: AgroDealer | null;
  offTaker: OffTaker | null;
}

class RateLimiter {
  private hits = new Map<string, number[]>();
  constructor(private max: number, private windowMs: number) {}
  check(key: string) {
    const now = Date.now();
    const arr = (this.hits.get(key) || []).filter((t) => now - t < this.windowMs);
    if (arr.length >= this.max) {
      throw new HttpException('Too many attempts. Please wait a few minutes and try again.', HttpStatus.TOO_MANY_REQUESTS);
    }
    arr.push(now);
    this.hits.set(key, arr);
    if (this.hits.size > 50_000) this.hits.clear();
  }
}

@Injectable()
export class MobileAuthService {
  private readonly lookupLimiter = new RateLimiter(25, 10 * 60_000);
  private readonly otpRequestLimiter = new RateLimiter(15, 10 * 60_000);
  private readonly verifyLimiter = new RateLimiter(30, 10 * 60_000);
  private readonly pinLimiter = new RateLimiter(5, 15 * 60_000);

  constructor(
    private prisma: PrismaService,
    private mail: MailService,
    private sms: SmsService,
    private tokens: MobileTokenService,
  ) {}

  private envInt(key: string, fallback: number, min: number, max: number): number {
    const raw = Number(process.env[key]);
    if (!Number.isFinite(raw)) return fallback;
    return Math.min(max, Math.max(min, Math.trunc(raw)));
  }

  private get otpTtlMin(): number {
    return this.envInt('OTP_EXPIRES_MINUTES', DEFAULT_OTP_TTL_MIN, 1, 60);
  }

  private get otpResendCooldownS(): number {
    return this.envInt('OTP_RESEND_COOLDOWN_SECONDS', DEFAULT_OTP_RESEND_COOLDOWN_S, 1, 600);
  }

  private get otpMaxSendsPerHour(): number {
    return this.envInt('OTP_MAX_SENDS_PER_HOUR', DEFAULT_OTP_MAX_SENDS_PER_HOUR, 1, 50);
  }

  private get otpMaxAttempts(): number {
    return this.envInt('OTP_MAX_ATTEMPTS', DEFAULT_OTP_MAX_ATTEMPTS, 1, 20);
  }

  private phoneOtpAvailable(): boolean {
    return process.env.PHONE_OTP_VERIFIED_ENABLED === 'true' && this.sms.enabled;
  }

  private devEcho() {
    return process.env.NODE_ENV !== 'production' && process.env.MOBILE_OTP_DEV_ECHO === 'true';
  }

  private isValidEmail(value?: string | null): string | null {
    const clean = (value || '').trim().toLowerCase();
    if (!clean || clean.endsWith('.invalid')) return null;
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean) ? clean : null;
  }

  private async isEmailTakenByOtherAccount(
    email: string,
    excludeFarmerId?: string | null,
    excludeAccountId?: string | null,
  ): Promise<boolean> {
    const emailEq = { equals: email, mode: 'insensitive' as const };
    const [account, farmer, adminUser, wardAgent, lgaCoordinator, supplier, distributor, agroDealer, offTaker] =
      await Promise.all([
        this.prisma.mobileAccount.findFirst({
          where: {
            email: emailEq,
            deletedAt: null,
            ...(excludeAccountId ? { id: { not: excludeAccountId } } : {}),
            ...(excludeFarmerId ? { OR: [{ farmerId: null }, { farmerId: { not: excludeFarmerId } }] } : {}),
          },
          select: { id: true },
        }),
        this.prisma.farmer.findFirst({
          where: {
            email: emailEq,
            ...(excludeFarmerId ? { id: { not: excludeFarmerId } } : {}),
          },
          select: { id: true },
        }),
        this.prisma.adminUser.findFirst({ where: { email: emailEq }, select: { id: true } }),
        this.prisma.wardAgent.findFirst({ where: { email: emailEq }, select: { id: true } }),
        this.prisma.lgaCoordinator.findFirst({ where: { email: emailEq }, select: { id: true } }),
        this.prisma.supplier.findFirst({ where: { email: emailEq }, select: { id: true } }),
        this.prisma.distributor.findFirst({ where: { email: emailEq }, select: { id: true } }),
        this.prisma.agroDealer.findFirst({ where: { email: emailEq }, select: { id: true } }),
        this.prisma.offTaker.findFirst({ where: { officialEmail: emailEq }, select: { id: true } }),
      ]);
    return !!(
      account ||
      farmer ||
      adminUser ||
      wardAgent ||
      lgaCoordinator ||
      supplier ||
      distributor ||
      agroDealer ||
      offTaker
    );
  }

  private async resolveMatchedFarmer(m: Matches): Promise<FarmerMatch | null> {
    if (m.account?.farmerId) {
      const fromMatches = m.farmers.find((f) => f.id === m.account!.farmerId);
      if (fromMatches) return fromMatches;
      const fetched = await this.prisma.farmer.findUnique({
        where: { id: m.account.farmerId },
        select: {
          id: true,
          email: true,
          emailVerifiedAt: true,
          pendingEmail: true,
          phoneNumber: true,
          nin: true,
          vin: true,
          idNumber: true,
          memberId: true,
        },
      });
      if (fetched) return fetched;
    }
    return (
      m.farmers.find((f) => !!f.emailVerifiedAt && !!this.isValidEmail(f.email)) ||
      m.farmers.find((f) => !!this.isValidEmail(f.email)) ||
      m.farmers[0] ||
      null
    );
  }

  private parsePhone(phoneNumber: string, countryCode?: string): NormalizedPhone {
    const p = normalizePhone(phoneNumber, countryCode);
    if (!p) throw new BadRequestException('Enter a valid mobile number, e.g. 0803 123 4567');
    return p;
  }

  private parseEmail(email: string): string {
    const clean = (email || '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean)) {
      throw new BadRequestException('Enter a valid email address');
    }
    return clean;
  }

  private async findByPhone(p: NormalizedPhone): Promise<Matches> {
    const [account, farmers, wardAgent, lgaCoordinator, supplier, distributor, agroDealer, offTaker] = await Promise.all([
      this.prisma.mobileAccount.findUnique({ where: { phoneNumber: p.e164 }, include: mobileAccountInclude }),
      this.prisma.farmer.findMany({
        where: { phoneNumber: { in: p.candidates } },
        select: {
          id: true,
          email: true,
          emailVerifiedAt: true,
          pendingEmail: true,
          phoneNumber: true,
          nin: true,
          vin: true,
          idNumber: true,
          memberId: true,
        },
        orderBy: [{ emailVerifiedAt: 'desc' }, { updatedAt: 'desc' }],
        take: 5,
      }),
      this.prisma.wardAgent.findFirst({ where: { phoneNumber: { in: p.candidates } }, orderBy: { createdAt: 'desc' } }),
      this.prisma.lgaCoordinator.findFirst({ where: { phoneNumber: { in: p.candidates } }, orderBy: { createdAt: 'desc' } }),
      this.prisma.supplier.findFirst({ where: { phoneNumber: { in: p.candidates } }, orderBy: { createdAt: 'desc' } }),
      this.prisma.distributor.findFirst({ where: { phoneNumber: { in: p.candidates } }, orderBy: { createdAt: 'desc' } }),
      this.prisma.agroDealer.findFirst({ where: { phoneNumber: { in: p.candidates } }, orderBy: { createdAt: 'desc' } }),
      this.prisma.offTaker.findFirst({ where: { phoneNumber: { in: p.candidates } }, orderBy: { createdAt: 'desc' } }),
    ]);

    const candidateEmail =
      account?.email ||
      lgaCoordinator?.email ||
      wardAgent?.email ||
      supplier?.email ||
      agroDealer?.email ||
      offTaker?.officialEmail ||
      distributor?.email;
    const adminUser = candidateEmail
      ? await this.prisma.adminUser.findFirst({
          where: { email: { equals: candidateEmail, mode: 'insensitive' } },
          select: { id: true, fullName: true, username: true, email: true, role: true },
        })
      : null;

    return { account, adminUser, farmers, wardAgent, lgaCoordinator, supplier, distributor, agroDealer, offTaker };
  }

  private async findByEmail(email: string): Promise<Matches> {
    const emailEq = { equals: email, mode: 'insensitive' as const };
    const [account, adminUser, farmers, wardAgent, lgaCoordinator, supplier, distributor, agroDealer, offTaker] = await Promise.all([
      this.prisma.mobileAccount.findFirst({ where: { email: emailEq }, include: mobileAccountInclude }),
      this.prisma.adminUser.findFirst({
        where: { email: emailEq },
        select: { id: true, fullName: true, username: true, email: true, role: true },
      }),
      this.prisma.farmer.findMany({
        where: { email: emailEq },
        select: {
          id: true,
          email: true,
          emailVerifiedAt: true,
          pendingEmail: true,
          phoneNumber: true,
          nin: true,
          vin: true,
          idNumber: true,
          memberId: true,
        },
        take: 5,
      }),
      this.prisma.wardAgent.findFirst({ where: { email: emailEq }, orderBy: { createdAt: 'desc' } }),
      this.prisma.lgaCoordinator.findFirst({ where: { email: emailEq }, orderBy: { createdAt: 'desc' } }),
      this.prisma.supplier.findFirst({ where: { email: emailEq }, orderBy: { createdAt: 'desc' } }),
      this.prisma.distributor.findFirst({ where: { email: emailEq }, orderBy: { createdAt: 'desc' } }),
      this.prisma.agroDealer.findFirst({ where: { email: emailEq }, orderBy: { createdAt: 'desc' } }),
      this.prisma.offTaker.findFirst({ where: { officialEmail: emailEq }, orderBy: { createdAt: 'desc' } }),
    ]);
    return { account, adminUser, farmers, wardAgent, lgaCoordinator, supplier, distributor, agroDealer, offTaker };
  }

  private async findMatches(identifier: string, identifierType: 'PHONE' | 'EMAIL'): Promise<Matches> {
    if (identifierType === 'EMAIL') return this.findByEmail(identifier);
    const cc = identifier.startsWith('+234') ? '+234' : identifier.slice(0, 4);
    const p = normalizePhone(identifier, cc);
    if (!p) throw new BadRequestException('Invalid phone number');
    return this.findByPhone(p);
  }

  private recordEmail(m: Matches): string | null {
    if (m.account) return m.account.email;
    if (m.adminUser?.email) return m.adminUser.email;
    if (m.lgaCoordinator?.email) return m.lgaCoordinator.email;
    if (m.wardAgent?.email) return m.wardAgent.email;
    if (m.supplier?.email) return m.supplier.email;
    if (m.agroDealer?.email) return m.agroDealer.email;
    if (m.offTaker?.officialEmail) return m.offTaker.officialEmail;
    if (m.distributor?.email) return m.distributor.email;
    if (m.farmers.length === 1 && m.farmers[0].email) return m.farmers[0].email;
    return null;
  }

  private hasRoleMatch(m: Matches, role: PublicRegistrationRole): boolean {
    switch (role) {
      case 'FARMER':
        return m.farmers.length > 0 || m.account?.role === 'FARMER' || m.account?.intendedRole === 'FARMER';
      case 'WARD_AGENT':
        return !!m.wardAgent || m.account?.role === 'WARD_AGENT' || m.account?.intendedRole === 'WARD_AGENT';
      case 'LGA_COORDINATOR':
        return !!m.lgaCoordinator || m.account?.role === 'LGA_COORDINATOR' || m.account?.intendedRole === 'LGA_COORDINATOR';
      case 'SUPPLIER':
        return !!m.supplier || m.account?.role === 'SUPPLIER' || m.account?.intendedRole === 'SUPPLIER';
      case 'DISTRIBUTOR':
        return !!m.distributor || m.account?.role === 'DISTRIBUTOR' || m.account?.intendedRole === 'DISTRIBUTOR';
      case 'AGRO_DEALER':
        return !!m.agroDealer || m.account?.role === 'AGRO_DEALER' || m.account?.intendedRole === 'AGRO_DEALER';
      case 'OFF_TAKER':
        return !!m.offTaker || m.account?.role === 'OFF_TAKER' || m.account?.intendedRole === 'OFF_TAKER';
      default:
        return false;
    }
  }

  private roleDisplayName(role: PublicRegistrationRole): string {
    switch (role) {
      case 'FARMER':
        return 'farmer';
      case 'WARD_AGENT':
        return 'ward agent';
      case 'LGA_COORDINATOR':
        return 'LGA coordinator';
      case 'SUPPLIER':
        return 'supplier';
      case 'DISTRIBUTOR':
        return 'distributor';
      case 'AGRO_DEALER':
        return 'agro-dealer';
      case 'OFF_TAKER':
        return 'off-taker';
      default:
        return 'NFSG';
    }
  }

  private recordEmailForRole(m: Matches, role: PublicRegistrationRole | null): string | null {
    switch (role) {
      case 'WARD_AGENT':
        return m.wardAgent?.email || m.account?.email || null;
      case 'LGA_COORDINATOR':
        return m.lgaCoordinator?.email || m.account?.email || null;
      case 'SUPPLIER':
        return m.supplier?.email || m.account?.email || null;
      case 'DISTRIBUTOR':
        return m.distributor?.email || m.account?.email || null;
      case 'AGRO_DEALER':
        return m.agroDealer?.email || m.account?.email || null;
      case 'OFF_TAKER':
        return m.offTaker?.officialEmail || m.account?.email || null;
      default:
        return this.recordEmail(m);
    }
  }

  // ── 1. Neutral identity challenge (no account enumeration) ─────────────────

  /**
   * Validates the submitted contact and issues a short-lived lookup token.
   *
   * This endpoint deliberately performs NO database lookup. Every valid phone
   * number or email receives the exact same response, so an unauthenticated
   * caller cannot use it to discover whether an NFSG account exists.
   * Existence, role, status and onboarding state are only revealed after the
   * caller proves control of the contact channel with a one-time code.
   */
  async lookup(dto: LookupDto, ip: string) {
    this.lookupLimiter.check(`ip:${ip}`);
    const mode: 'PHONE' | 'EMAIL' = dto.mode === 'EMAIL' || (!dto.phoneNumber && !!dto.email) ? 'EMAIL' : 'PHONE';

    if (mode === 'EMAIL') {
      const identifier = this.parseEmail(dto.email || '');
      this.lookupLimiter.check(`id:${identifier}`);
      const m = await this.findByEmail(identifier);
      const anyFound =
        !!m.account ||
        !!m.adminUser ||
        !!m.wardAgent ||
        !!m.lgaCoordinator ||
        !!m.supplier ||
        !!m.distributor ||
        !!m.agroDealer ||
        !!m.offTaker ||
        m.farmers.length > 0;

      if (dto.role) {
        if (!this.hasRoleMatch(m, dto.role)) {
          throw new NotFoundException(
            `We could not find a registered ${this.roleDisplayName(dto.role)} profile with this email address. Check the email or tap "Create an account" to register.`,
          );
        }
      } else if (!anyFound) {
        throw new NotFoundException(
          'We could not find an NFSG account with this email address. Check the email or tap "Create an account" to register.',
        );
      }

      const canonicalEmail = this.isValidEmail(this.recordEmailForRole(m, dto.role ?? null)) || identifier;
      return {
        mode,
        identifier: canonicalEmail,
        lookupToken: this.tokens.signLookup({
          identifier: canonicalEmail,
          identifierType: 'EMAIL',
          role: dto.role ?? null,
        }),
        delivery: {
          channel: 'EMAIL' as const,
          requiresEmail: false,
          maskedPhone: null,
          maskedEmail: maskEmail(canonicalEmail),
          phoneOtpAvailable: false,
        },
        message: `We found your registered ${dto.role ? this.roleDisplayName(dto.role) : 'NFSG'} profile. Send a verification code to your email to continue.`,
      };
    }

    const p = this.parsePhone(dto.phoneNumber || '', dto.countryCode);
    const identifier = p.e164;
    this.lookupLimiter.check(`id:${identifier}`);

    const m = await this.findMatches(identifier, 'PHONE');
    const matchedFarmer = await this.resolveMatchedFarmer(m);
    const farmerFound = !!matchedFarmer;

    if (dto.role === 'FARMER' && !farmerFound) {
      throw new NotFoundException(
        'We could not find a registered farmer with this phone number. Check the number or tap "Create an account" to register.',
      );
    }

    const existingEmail =
      this.isValidEmail(matchedFarmer?.email) || this.isValidEmail(m.account?.email);
    const pendingEmail = !existingEmail ? this.isValidEmail(matchedFarmer?.pendingEmail) : null;
    const emailStatus: 'VERIFIED' | 'REGISTERED' | 'PENDING' | 'NONE' = existingEmail
      ? matchedFarmer?.emailVerifiedAt || m.account?.emailVerifiedAt
        ? 'VERIFIED'
        : 'REGISTERED'
      : pendingEmail
        ? 'PENDING'
        : 'NONE';

    return {
      mode,
      identifier,
      lookupToken: this.tokens.signLookup({
        identifier,
        identifierType: 'PHONE',
        farmerId: matchedFarmer?.id ?? null,
        role: dto.role ?? null,
      }),
      delivery: {
        channel: 'EMAIL' as const,
        requiresEmail: !existingEmail,
        maskedPhone: maskPhone(identifier),
        maskedEmail: existingEmail ? maskEmail(existingEmail) : null,
        emailStatus,
        existingEmail,
        emailLocked: !!existingEmail,
        farmerFound,
        phoneOtpAvailable: this.phoneOtpAvailable(),
      },
      message: existingEmail
        ? 'We found your registered farmer account. Send a verification code to your email to continue.'
        : 'We found your farmer record. Add your email address to verify your identity and secure your account.',
    };
  }

  // ── 2. Request OTP ─────────────────────────────────────────────────────────

  async requestOtp(
    lookupToken: string,
    providedEmail: string | undefined,
    ip: string,
    channel?: 'EMAIL' | 'SMS',
  ) {
    this.otpRequestLimiter.check(`ip:${ip}`);
    const payload = this.tokens.verify<{
      identifier: string;
      identifierType: 'PHONE' | 'EMAIL';
      farmerId?: string | null;
      role?: PublicRegistrationRole | null;
    }>(lookupToken, 'mobile_lookup');
    const { identifier, identifierType, farmerId, role } = payload;
    this.otpRequestLimiter.check(`id:${identifier}`);

    if (channel === 'SMS' && !this.phoneOtpAvailable()) {
      throw new BadRequestException('Phone SMS verification is currently unavailable. Please use Email OTP.');
    }
    const smsDelivery = channel === 'SMS' && this.phoneOtpAvailable();

    let email = '';
    let emailSource: 'SMS' | 'RECORD' | 'USER_PROVIDED' = 'USER_PROVIDED';
    let targetFarmer: FarmerMatch | null = null;

    if (smsDelivery) {
      emailSource = 'SMS';
    } else if (identifierType === 'EMAIL') {
      email = this.parseEmail(identifier);
      if (providedEmail && this.parseEmail(providedEmail) !== email) {
        throw new BadRequestException('Use the same email address you entered to sign in.');
      }
      const m = await this.findByEmail(email);
      if (role && !this.hasRoleMatch(m, role)) {
        throw new NotFoundException(
          `We could not find a registered ${this.roleDisplayName(role)} profile with this email address.`,
        );
      }
      emailSource = 'RECORD';
    } else {
      const m = await this.findMatches(identifier, 'PHONE');
      if (farmerId) {
        targetFarmer =
          m.farmers.find((f) => f.id === farmerId) ||
          (await this.prisma.farmer.findUnique({
            where: { id: farmerId },
            select: {
              id: true,
              email: true,
              emailVerifiedAt: true,
              pendingEmail: true,
              phoneNumber: true,
              nin: true,
              vin: true,
              idNumber: true,
              memberId: true,
            },
          }));
      } else {
        targetFarmer = await this.resolveMatchedFarmer(m);
      }

      if (role === 'FARMER' && !targetFarmer) {
        throw new NotFoundException('We could not find a registered farmer with this phone number.');
      }

      const linkedAccount =
        m.account ||
        (targetFarmer
          ? await this.prisma.mobileAccount.findUnique({
              where: { farmerId: targetFarmer.id },
              include: mobileAccountInclude,
            })
          : null);

      const existingEmail =
        this.isValidEmail(targetFarmer?.email) || this.isValidEmail(linkedAccount?.email);

      if (existingEmail) {
        if (providedEmail && this.parseEmail(providedEmail) !== existingEmail) {
          throw new BadRequestException('Use the email address already registered on your farmer profile.');
        }
        email = existingEmail;
        emailSource = 'RECORD';
      } else {
        if (!providedEmail) {
          throw new BadRequestException('Enter an email address to receive your verification code.');
        }
        email = this.parseEmail(providedEmail);
        const taken = await this.isEmailTakenByOtherAccount(email, targetFarmer?.id, linkedAccount?.id);
        if (taken) {
          throw new ConflictException(
            'This email address is already associated with another NFSG account. Please use a different email address.',
          );
        }
        if (targetFarmer) {
          await this.prisma.farmer.update({
            where: { id: targetFarmer.id },
            data: { pendingEmail: email },
          });
        }
        emailSource = 'USER_PROVIDED';
      }
    }
    email = email.trim().toLowerCase();

    const ttlMin = this.otpTtlMin;
    const cooldownS = this.otpResendCooldownS;
    const maxSends = this.otpMaxSendsPerHour;
    const maxAttempts = this.otpMaxAttempts;

    const hourAgo = new Date(Date.now() - 3600_000);
    const recent = await this.prisma.mobileOtpChallenge.findMany({
      where: {
        identifier,
        createdAt: { gte: hourAgo },
        OR: [{ deliveryStatus: null }, { deliveryStatus: { not: 'FAILED' } }],
      },
      orderBy: { lastSentAt: 'desc' },
    });
    const staticOverrideCode = resolveStaticOtpOverride(identifier, email);
    const isDemoBypass = staticOverrideCode !== null;
    const sends = recent.reduce((s, c) => s + c.sendCount, 0);
    if (!isDemoBypass && sends >= maxSends) {
      throw new HttpException('Too many codes requested. Please try again in an hour.', HttpStatus.TOO_MANY_REQUESTS);
    }
    const last = recent[0];
    if (!isDemoBypass && last) {
      const wait = cooldownS - Math.floor((Date.now() - last.lastSentAt.getTime()) / 1000);
      if (wait > 0) {
        throw new HttpException(
          { message: `Please wait ${wait}s before requesting another code.`, retryAfter: wait },
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
    }

    await this.prisma.mobileOtpChallenge.updateMany({
      where: { identifier, consumedAt: null },
      data: { consumedAt: new Date() },
    });

    let code = staticOverrideCode ?? randomInt(0, 1_000_000).toString().padStart(6, '0');
    const challenge = await this.prisma.mobileOtpChallenge.create({
      data: {
        identifierType,
        identifier,
        phoneNumber: identifierType === 'PHONE' ? identifier : null,
        email,
        emailSource,
        targetFarmerId: targetFarmer?.id ?? null,
        codeHash: 'pending',
        expiresAt: new Date(Date.now() + ttlMin * 60_000),
        maxAttempts,
        ipAddress: ip?.slice(0, 64),
      },
    });
    await this.prisma.mobileOtpChallenge.update({
      where: { id: challenge.id },
      data: { codeHash: this.hashCode(challenge.id, code) },
    });

    let sent: boolean | string = false;
    let deliveryErrorHint: string | undefined;
    if (isDemoBypass) {
      sent = true;
      await this.prisma.mobileOtpChallenge.update({
        where: { id: challenge.id },
        data: {
          deliveryProvider: 'DEMO_BYPASS',
          deliveryStatus: 'SENT',
          deliveryAttemptedAt: new Date(),
          deliveryCompletedAt: new Date(),
        },
      });
    } else if (smsDelivery) {
      const attemptedAt = new Date();
      sent = await this.sms.sendOtp(identifier, code, ttlMin);
      await this.prisma.mobileOtpChallenge.update({
        where: { id: challenge.id },
        data: {
          deliveryProvider: 'SMS',
          deliveryStatus: sent ? 'SENT' : this.devEcho() ? 'DEV_ECHO' : 'FAILED',
          deliveryAttemptedAt: attemptedAt,
          deliveryCompletedAt: new Date(),
        },
      });
    } else {
      const emailResult = await this.mail.sendMobileOtpDetailed({
        email,
        code,
        expiresInMinutes: ttlMin,
        challengeId: challenge.id,
        purpose: 'AUTH',
      });
      sent = emailResult.ok;
      deliveryErrorHint = emailResult.error;
      await this.prisma.mobileOtpChallenge.update({
        where: { id: challenge.id },
        data: {
          deliveryProvider: emailResult.provider,
          deliveryStatus: !sent && this.devEcho() ? 'DEV_ECHO' : emailResult.status,
          deliveryError: emailResult.error ?? null,
          deliveryAttemptedAt: emailResult.attemptedAt,
          deliveryCompletedAt: emailResult.completedAt,
        },
      });
    }
    if (typeof sent === 'string' && /^\d{6}$/.test(sent) && sent !== code) {
      code = sent;
      await this.prisma.mobileOtpChallenge.update({
        where: { id: challenge.id },
        data: { codeHash: this.hashCode(challenge.id, code) },
      });
    }
    if (!sent && !this.devEcho()) {
      await this.prisma.mobileOtpChallenge.update({
        where: { id: challenge.id },
        data: { consumedAt: new Date() },
      });
      const devSuffix =
        process.env.NODE_ENV !== 'production' && deliveryErrorHint ? ` (${deliveryErrorHint})` : '';
      throw new ServiceUnavailableException(
        smsDelivery
          ? 'We could not send the SMS verification code right now. Please try again shortly.'
          : `We could not send the verification email right now. Please try again shortly.${devSuffix}`,
      );
    }

    return {
      challengeId: challenge.id,
      deliveryChannel: smsDelivery ? 'SMS' : 'EMAIL',
      maskedEmail: smsDelivery ? null : maskEmail(email),
      maskedPhone: smsDelivery ? maskPhone(identifier) : null,
      expiresIn: ttlMin * 60,
      resendIn: cooldownS,
      ...(this.devEcho() ? { devCode: code, devNotice: 'MOBILE_OTP_DEV_ECHO is enabled (non-production only)' } : {}),
    };
  }

  private hashCode(challengeId: string, code: string) {
    return createHmac('sha256', this.tokens.otpPepper).update(`${challengeId}:${code}`).digest('hex');
  }

  // ── 2b. Shared Registration Start (role-based OTP channel) ────────────────

  async registerStart(dto: RegisterStartDto, ip: string) {
    this.lookupLimiter.check(`ip:${ip}`);
    const email = this.parseEmail(dto.email);
    const phone = this.parsePhone(dto.phoneNumber, dto.countryCode);
    const fullName = dto.fullName.trim();
    const state = dto.state.trim();
    const lga = dto.lga.trim();

    // Always verify email via Email OTP during profile creation so no user/role
    // record is created until email ownership is proven with the 6-digit code.
    const identifierType: 'PHONE' | 'EMAIL' = 'EMAIL';
    const identifier = email;
    const smsDelivery = false;
    const emailSource: 'SMS' | 'USER_PROVIDED' = 'USER_PROVIDED';

    // Reject duplicate registration before sending an OTP if any account or role
    // record already owns this email address.
    const emailAlreadyTaken = await this.isEmailTakenByOtherAccount(email);
    if (emailAlreadyTaken) {
      throw new ConflictException(
        'An NFSG account with this email already exists. Please sign in instead.',
      );
    }

    this.otpRequestLimiter.check(`ip:${ip}`);
    this.otpRequestLimiter.check(`id:${identifier}`);

    const ttlMin = this.otpTtlMin;
    const cooldownS = this.otpResendCooldownS;
    const maxSends = this.otpMaxSendsPerHour;
    const maxAttempts = this.otpMaxAttempts;

    const hourAgo = new Date(Date.now() - 3600_000);
    const recent = await this.prisma.mobileOtpChallenge.findMany({
      where: {
        identifier,
        createdAt: { gte: hourAgo },
        OR: [{ deliveryStatus: null }, { deliveryStatus: { not: 'FAILED' } }],
      },
      orderBy: { lastSentAt: 'desc' },
    });
    const sends = recent.reduce((s, c) => s + c.sendCount, 0);
    if (sends >= maxSends) {
      throw new HttpException('Too many codes requested. Please try again in an hour.', HttpStatus.TOO_MANY_REQUESTS);
    }
    const last = recent[0];
    if (last) {
      const wait = cooldownS - Math.floor((Date.now() - last.lastSentAt.getTime()) / 1000);
      if (wait > 0) {
        throw new HttpException(
          { message: `Please wait ${wait}s before requesting another code.`, retryAfter: wait },
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
    }

    await this.prisma.mobileOtpChallenge.updateMany({
      where: { identifier, consumedAt: null },
      data: { consumedAt: new Date() },
    });

    let code = randomInt(0, 1_000_000).toString().padStart(6, '0');
    const challenge = await this.prisma.mobileOtpChallenge.create({
      data: {
        identifierType,
        identifier,
        phoneNumber: phone.e164,
        email,
        emailSource,
        purpose: 'REGISTER',
        registrationDraft: {
          role: dto.role,
          fullName,
          email,
          phoneNumber: phone.e164,
          state,
          lga,
        },
        codeHash: 'pending',
        expiresAt: new Date(Date.now() + ttlMin * 60_000),
        maxAttempts,
        ipAddress: ip?.slice(0, 64),
      },
    });
    await this.prisma.mobileOtpChallenge.update({
      where: { id: challenge.id },
      data: { codeHash: this.hashCode(challenge.id, code) },
    });

    let sent: boolean | string = false;
    let deliveryErrorHint: string | undefined;
    if (smsDelivery) {
      const attemptedAt = new Date();
      sent = await this.sms.sendOtp(phone.e164, code, ttlMin);
      await this.prisma.mobileOtpChallenge.update({
        where: { id: challenge.id },
        data: {
          deliveryProvider: 'SMS',
          deliveryStatus: sent ? 'SENT' : this.devEcho() ? 'DEV_ECHO' : 'FAILED',
          deliveryAttemptedAt: attemptedAt,
          deliveryCompletedAt: new Date(),
        },
      });
    } else {
      const emailResult = await this.mail.sendMobileOtpDetailed({
        email,
        code,
        expiresInMinutes: ttlMin,
        challengeId: challenge.id,
        purpose: 'REGISTER',
      });
      sent = emailResult.ok;
      deliveryErrorHint = emailResult.error;
      await this.prisma.mobileOtpChallenge.update({
        where: { id: challenge.id },
        data: {
          deliveryProvider: emailResult.provider,
          deliveryStatus: !sent && this.devEcho() ? 'DEV_ECHO' : emailResult.status,
          deliveryError: emailResult.error ?? null,
          deliveryAttemptedAt: emailResult.attemptedAt,
          deliveryCompletedAt: emailResult.completedAt,
        },
      });
    }
    if (typeof sent === 'string' && /^\d{6}$/.test(sent) && sent !== code) {
      code = sent;
      await this.prisma.mobileOtpChallenge.update({
        where: { id: challenge.id },
        data: { codeHash: this.hashCode(challenge.id, code) },
      });
    }
    if (!sent && !this.devEcho()) {
      await this.prisma.mobileOtpChallenge.update({
        where: { id: challenge.id },
        data: { consumedAt: new Date() },
      });
      const devSuffix =
        process.env.NODE_ENV !== 'production' && deliveryErrorHint ? ` (${deliveryErrorHint})` : '';
      throw new ServiceUnavailableException(
        smsDelivery
          ? 'We could not send the SMS verification code right now. Please try again shortly.'
          : `We could not send the verification email right now. Please try again shortly.${devSuffix}`,
      );
    }

    return {
      challengeId: challenge.id,
      identifier,
      identifierType,
      deliveryChannel: smsDelivery ? 'SMS' : 'EMAIL',
      maskedEmail: smsDelivery ? null : maskEmail(email),
      maskedPhone: smsDelivery ? maskPhone(phone.e164) : null,
      expiresIn: ttlMin * 60,
      resendIn: cooldownS,
      role: dto.role,
      ...(this.devEcho() ? { devCode: code, devNotice: 'MOBILE_OTP_DEV_ECHO is enabled (non-production only)' } : {}),
    };
  }

  // ── 2c. Public Web Registration Email OTP (must verify before recording user) ──

  async requestWebEmailOtp(rawEmail: string, ip: string) {
    this.lookupLimiter.check(`ip:${ip}`);
    const email = this.parseEmail(rawEmail);
    this.otpRequestLimiter.check(`ip:${ip}`);
    this.otpRequestLimiter.check(`web:${email}`);

    const ttlMin = this.otpTtlMin;
    const cooldownS = this.otpResendCooldownS;
    const maxSends = this.otpMaxSendsPerHour;
    const maxAttempts = this.otpMaxAttempts;

    const hourAgo = new Date(Date.now() - 3600_000);
    const recent = await this.prisma.mobileOtpChallenge.findMany({
      where: {
        identifier: email,
        purpose: 'WEB_REGISTER',
        createdAt: { gte: hourAgo },
        OR: [{ deliveryStatus: null }, { deliveryStatus: { not: 'FAILED' } }],
      },
      orderBy: { lastSentAt: 'desc' },
    });
    const sends = recent.reduce((s, c) => s + c.sendCount, 0);
    if (sends >= maxSends) {
      throw new HttpException('Too many codes requested. Please try again in an hour.', HttpStatus.TOO_MANY_REQUESTS);
    }
    const last = recent[0];
    if (last) {
      const wait = cooldownS - Math.floor((Date.now() - last.lastSentAt.getTime()) / 1000);
      if (wait > 0) {
        throw new HttpException(
          { message: `Please wait ${wait}s before requesting another code.`, retryAfter: wait },
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
    }

    await this.prisma.mobileOtpChallenge.updateMany({
      where: { identifier: email, purpose: 'WEB_REGISTER', consumedAt: null },
      data: { consumedAt: new Date() },
    });

    const code = randomInt(0, 1_000_000).toString().padStart(6, '0');
    const challenge = await this.prisma.mobileOtpChallenge.create({
      data: {
        identifierType: 'EMAIL',
        identifier: email,
        email,
        emailSource: 'USER_PROVIDED',
        purpose: 'WEB_REGISTER',
        codeHash: 'pending',
        expiresAt: new Date(Date.now() + ttlMin * 60_000),
        maxAttempts,
        ipAddress: ip?.slice(0, 64),
      },
    });
    await this.prisma.mobileOtpChallenge.update({
      where: { id: challenge.id },
      data: { codeHash: this.hashCode(challenge.id, code) },
    });

    const emailResult = await this.mail.sendMobileOtpDetailed({
      email,
      code,
      expiresInMinutes: ttlMin,
      challengeId: challenge.id,
      purpose: 'REGISTER',
    });
    await this.prisma.mobileOtpChallenge.update({
      where: { id: challenge.id },
      data: {
        deliveryProvider: emailResult.provider,
        deliveryStatus: !emailResult.ok && this.devEcho() ? 'DEV_ECHO' : emailResult.status,
        deliveryError: emailResult.error ?? null,
        deliveryAttemptedAt: emailResult.attemptedAt,
        deliveryCompletedAt: emailResult.completedAt,
      },
    });
    if (!emailResult.ok && !this.devEcho()) {
      await this.prisma.mobileOtpChallenge.update({
        where: { id: challenge.id },
        data: { consumedAt: new Date() },
      });
      throw new ServiceUnavailableException(
        'We could not send the verification email right now. Please try again shortly.',
      );
    }

    return {
      challengeId: challenge.id,
      maskedEmail: maskEmail(email),
      expiresIn: ttlMin * 60,
      resendIn: cooldownS,
      ...(this.devEcho() ? { devCode: code } : {}),
    };
  }

  async verifyWebEmailOtp(challengeId: string, code: string, ip: string) {
    this.verifyLimiter.check(`ip:${ip}`);
    const cleanCode = (code || '').replace(/\D/g, '');
    if (cleanCode.length !== 6) {
      throw new BadRequestException('Enter the 6-digit verification code sent to your email.');
    }
    const ch = await this.prisma.mobileOtpChallenge.findUnique({ where: { id: challengeId } });
    if (!ch || ch.purpose !== 'WEB_REGISTER' || ch.consumedAt) {
      throw new UnauthorizedException('This code is no longer valid. Request a new one.');
    }
    if (ch.expiresAt < new Date()) {
      throw new UnauthorizedException('This code has expired. Request a new one.');
    }
    if (ch.attempts >= ch.maxAttempts) {
      throw new UnauthorizedException('Too many incorrect attempts. Request a new code.');
    }

    const expected = Buffer.from(ch.codeHash, 'hex');
    const actual = Buffer.from(this.hashCode(ch.id, cleanCode), 'hex');
    const ok = expected.length === actual.length && timingSafeEqual(expected, actual);
    if (!ok) {
      const updated = await this.prisma.mobileOtpChallenge.update({
        where: { id: ch.id },
        data: { attempts: { increment: 1 } },
      });
      const left = updated.maxAttempts - updated.attempts;
      throw new UnauthorizedException(
        left > 0
          ? `Incorrect code. ${left} attempt${left === 1 ? '' : 's'} remaining.`
          : 'Too many incorrect attempts. Request a new code.',
      );
    }

    const consumed = await this.prisma.mobileOtpChallenge.updateMany({
      where: { id: ch.id, consumedAt: null },
      data: { consumedAt: new Date() },
    });
    if (consumed.count !== 1) {
      throw new UnauthorizedException('This code is no longer valid. Request a new one.');
    }

    const verifiedEmail = this.parseEmail(ch.email);
    const emailVerificationToken = signWebEmailOtpToken(verifiedEmail);
    return {
      verified: true,
      email: verifiedEmail,
      emailVerificationToken,
    };
  }

  // ── 3. Verify OTP -> DB-driven category identification + session ───────────

  async verifyOtp(challengeId: string, code: string, ip: string) {
    this.verifyLimiter.check(`ip:${ip}`);
    const ch = await this.prisma.mobileOtpChallenge.findUnique({ where: { id: challengeId } });
    if (!ch || ch.consumedAt) throw new UnauthorizedException('This code is no longer valid. Request a new one.');
    if (ch.expiresAt < new Date()) throw new UnauthorizedException('This code has expired. Request a new one.');
    if (ch.attempts >= ch.maxAttempts) throw new UnauthorizedException('Too many incorrect attempts. Request a new code.');

    const expected = Buffer.from(ch.codeHash, 'hex');
    const actual = Buffer.from(this.hashCode(ch.id, code), 'hex');
    let ok = expected.length === actual.length && timingSafeEqual(expected, actual);
    if (!ok && ch.emailSource === 'SMS' && (ch.phoneNumber || ch.identifier) && this.sms.verifyConfigured) {
      ok = await this.sms.checkVerifyOtp(ch.phoneNumber || ch.identifier, code);
    }
    if (!ok) {
      const updated = await this.prisma.mobileOtpChallenge.update({
        where: { id: ch.id },
        data: { attempts: { increment: 1 } },
      });
      const left = updated.maxAttempts - updated.attempts;
      throw new UnauthorizedException(
        left > 0 ? `Incorrect code. ${left} attempt${left === 1 ? '' : 's'} remaining.` : 'Too many incorrect attempts. Request a new code.',
      );
    }

    const consumed = await this.prisma.mobileOtpChallenge.updateMany({
      where: { id: ch.id, consumedAt: null },
      data: { consumedAt: new Date() },
    });
    if (consumed.count !== 1) throw new UnauthorizedException('This code is no longer valid. Request a new one.');

    const identifierType = ch.identifierType === 'EMAIL' ? 'EMAIL' : 'PHONE';
    const identifier = ch.identifier || ch.phoneNumber || ch.email;
    const m = await this.findMatches(identifier, identifierType);

    let targetFarmer: FarmerMatch | null = null;
    if (ch.targetFarmerId) {
      targetFarmer =
        m.farmers.find((f) => f.id === ch.targetFarmerId) ||
        (await this.prisma.farmer.findUnique({
          where: { id: ch.targetFarmerId },
          select: {
            id: true,
            email: true,
            emailVerifiedAt: true,
            pendingEmail: true,
            phoneNumber: true,
            nin: true,
            vin: true,
            idNumber: true,
            memberId: true,
          },
        }));
      if (targetFarmer) {
        m.farmers = [targetFarmer];
      }
    } else if (m.farmers.length === 1) {
      targetFarmer = m.farmers[0];
    }

    const smsVerified = ch.emailSource === 'SMS';
    const verifiedEmail = !smsVerified ? this.isValidEmail(ch.email) || '' : '';
    const recordEmail = this.isValidEmail(this.recordEmail(m));
    const targetFarmerExistingEmail = this.isValidEmail(targetFarmer?.email);
    const farmerMissingEmail =
      identifierType === 'PHONE' && !!targetFarmer && !targetFarmerExistingEmail && !!verifiedEmail;

    let recordVerified =
      smsVerified || (!!verifiedEmail && verifiedEmail === recordEmail) || farmerMissingEmail;

    if (identifierType === 'PHONE' && targetFarmer && verifiedEmail) {
      if (targetFarmerExistingEmail) {
        recordVerified = smsVerified || verifiedEmail === targetFarmerExistingEmail;
        if (recordVerified && (!targetFarmer.emailVerifiedAt || targetFarmer.pendingEmail)) {
          await this.prisma.farmer.update({
            where: { id: targetFarmer.id },
            data: {
              emailVerifiedAt: targetFarmer.emailVerifiedAt ?? new Date(),
              pendingEmail: null,
            },
          });
          targetFarmer.emailVerifiedAt = targetFarmer.emailVerifiedAt ?? new Date();
          targetFarmer.pendingEmail = null;
        }
      } else {
        const emailTaken = await this.isEmailTakenByOtherAccount(
          verifiedEmail,
          targetFarmer.id,
          m.account?.id,
        );
        if (emailTaken) {
          throw new ConflictException('This email address is already associated with another NFSG account.');
        }
        await this.prisma.farmer.update({
          where: { id: targetFarmer.id },
          data: {
            email: verifiedEmail,
            emailVerifiedAt: new Date(),
            pendingEmail: null,
          },
        });
        targetFarmer.email = verifiedEmail;
        targetFarmer.emailVerifiedAt = new Date();
        targetFarmer.pendingEmail = null;
        recordVerified = true;
      }
    }

    const accountByEmail =
      !smsVerified && verifiedEmail
        ? await this.prisma.mobileAccount.findFirst({
            where: { email: { equals: verifiedEmail, mode: 'insensitive' } },
            include: mobileAccountInclude,
          })
        : null;

    const accountByFarmer =
      recordVerified && targetFarmer
        ? await this.prisma.mobileAccount.findUnique({
            where: { farmerId: targetFarmer.id },
            include: mobileAccountInclude,
          })
        : null;

    // Resolve only an account the caller has actually proven control of.
    let account: AuthedMobileAccount | null;
    if (identifierType === 'EMAIL') {
      account = m.account || accountByEmail || accountByFarmer;
    } else if (smsVerified) {
      account = m.account || accountByEmail || accountByFarmer;
    } else {
      account = accountByEmail || accountByFarmer;
      if (!account && m.account && m.account.email.trim().toLowerCase() === verifiedEmail) account = m.account;
    }

    if (account) {
      account = await this.syncAccountLinks(
        account,
        smsVerified ? identifier : null,
        verifiedEmail,
        recordVerified,
        m,
      );
    } else {
      // Never claim a phone number that belongs to an existing NFSG record
      // unless this caller proved control of that phone by SMS. This prevents
      // an attacker from locking the real owner out of their own number.
      const phoneInUse = identifierType === 'PHONE' && this.phoneMatchesAnyRecord(m);
      const storePhone = identifierType === 'PHONE' && (smsVerified || !phoneInUse);
      const emailForAccount = verifiedEmail || (recordVerified ? recordEmail : null) || '';
      if (!emailForAccount || smsVerified) {
        throw new BadRequestException(
          'Verify your email address with a 6-digit Email OTP code before creating an NFSG account.',
        );
      }
      account = await this.createAccount(
        storePhone ? identifier : null,
        emailForAccount,
        recordVerified,
        m,
        ch.purpose === 'REGISTER' ? (ch.registrationDraft as any) : null,
      );
    }

    account = await ensureRoleEntityRecord(this.prisma, account);

    const role = authoritativeRole(account);
    const status = effectiveStatus({ ...account, role });
    if (role !== account.role || status !== account.status) {
      account = await this.prisma.mobileAccount.update({
        where: { id: account.id },
        data: { role, status },
        include: mobileAccountInclude,
      });
    }
    if (account.status === 'SUSPENDED') {
      throw new ForbiddenException({
        message: 'This account has been suspended. Contact NFSG support.',
        code: 'ACCOUNT_SUSPENDED',
      });
    }

    const session = await buildSession(this.prisma, account);
    const tokens = await this.tokens.issueSession(
      account,
      session.onboarding.complete ? account.adminUser : null,
    );
    return {
      ...tokens,
      session,
      // True only when no existing NFSG registration could be linked. This is
      // revealed after OTP verification, never by the public lookup endpoint.
      accountNotFound: !this.accountHasRecord(account) && account.claimStatus === 'NONE',
    };
  }

  private accountHasRecord(account: AuthedMobileAccount): boolean {
    return !!(
      account.farmerId ||
      account.wardAgentId ||
      account.lgaCoordinatorId ||
      account.supplierId ||
      account.agroDealerId ||
      account.offTakerId ||
      account.distributorId ||
      account.adminUserId
    );
  }

  private phoneMatchesAnyRecord(m: Matches): boolean {
    return !!(
      m.account ||
      m.adminUser ||
      m.wardAgent ||
      m.lgaCoordinator ||
      m.supplier ||
      m.agroDealer ||
      m.offTaker ||
      m.distributor ||
      m.farmers.length > 0
    );
  }

  private async syncAccountLinks(
    account: AuthedMobileAccount,
    verifiedPhone: string | null,
    verifiedEmail: string,
    recordVerified: boolean,
    m: Matches,
  ) {
    const resolvedEmail = verifiedEmail || (recordVerified ? this.recordEmail(m)?.trim().toLowerCase() : null) || '';
    const hasPlaceholderEmail = !account.email || account.email.endsWith('.invalid');
    const data: Record<string, any> = {
      lastLoginAt: new Date(),
      ...(verifiedEmail ? { emailVerifiedAt: account.emailVerifiedAt ?? new Date() } : {}),
      ...(hasPlaceholderEmail && resolvedEmail ? { email: resolvedEmail } : {}),
    };

    // Fill a missing phone only when it was verified by SMS and is unused.
    if (!account.phoneNumber && verifiedPhone) {
      const taken = await this.prisma.mobileAccount.findUnique({ where: { phoneNumber: verifiedPhone } });
      if (!taken) data.phoneNumber = verifiedPhone;
    }

    if (recordVerified && m.adminUser && !account.adminUserId) {
      const linked = await this.prisma.mobileAccount.findUnique({ where: { adminUserId: m.adminUser.id } });
      if (!linked) data.adminUserId = m.adminUser.id;
    }
    if (recordVerified && m.lgaCoordinator && !account.lgaCoordinatorId) {
      const linked = await this.prisma.mobileAccount.findUnique({ where: { lgaCoordinatorId: m.lgaCoordinator.id } });
      if (!linked) {
        data.lgaCoordinatorId = m.lgaCoordinator.id;
        data.claimStatus = 'VERIFIED';
      }
    }
    if (recordVerified && m.wardAgent && !account.wardAgentId) {
      const linked = await this.prisma.mobileAccount.findUnique({ where: { wardAgentId: m.wardAgent.id } });
      if (!linked) {
        data.wardAgentId = m.wardAgent.id;
        data.claimStatus = 'VERIFIED';
      }
    }
    if (recordVerified && m.supplier && !account.supplierId) {
      const linked = await this.prisma.mobileAccount.findUnique({ where: { supplierId: m.supplier.id } });
      if (!linked) {
        data.supplierId = m.supplier.id;
        data.claimStatus = 'VERIFIED';
      }
    }
    if (recordVerified && m.agroDealer && !account.agroDealerId) {
      const linked = await this.prisma.mobileAccount.findUnique({ where: { agroDealerId: m.agroDealer.id } });
      if (!linked) {
        data.agroDealerId = m.agroDealer.id;
        data.claimStatus = 'VERIFIED';
      }
    }
    if (recordVerified && m.offTaker && !account.offTakerId) {
      const linked = await this.prisma.mobileAccount.findUnique({ where: { offTakerId: m.offTaker.id } });
      if (!linked) {
        data.offTakerId = m.offTaker.id;
        data.claimStatus = 'VERIFIED';
      }
    }
    if (recordVerified && m.distributor && !account.distributorId) {
      const linked = await this.prisma.mobileAccount.findUnique({ where: { distributorId: m.distributor.id } });
      if (!linked) {
        data.distributorId = m.distributor.id;
        data.claimStatus = 'VERIFIED';
      }
    }
    if (recordVerified && !account.farmerId && m.farmers.length === 1) {
      const linked = await this.prisma.mobileAccount.findUnique({ where: { farmerId: m.farmers[0].id } });
      if (!linked) {
        data.farmerId = m.farmers[0].id;
        data.claimStatus = 'VERIFIED';
      }
    }
    if (verifiedEmail && account.farmerId) {
      await this.prisma.farmer.updateMany({
        where: {
          id: account.farmerId,
          OR: [{ email: null }, { email: { equals: verifiedEmail, mode: 'insensitive' } }],
        },
        data: { email: verifiedEmail, emailVerifiedAt: new Date(), pendingEmail: null },
      }).catch(() => {});
    }
    if (recordVerified && !account.farmerId && m.farmers.length > 1) {
      data.claimStatus = 'PENDING_PROOF';
    }

    return this.prisma.mobileAccount.update({
      where: { id: account.id },
      data,
      include: mobileAccountInclude,
    });
  }

  private async createAccount(
    phoneE164: string | null,
    email: string,
    recordVerified: boolean,
    m: Matches,
    registrationDraft?: {
      role: PublicRegistrationRole;
      fullName: string;
      email: string;
      phoneNumber: string;
      state: string;
      lga: string;
    } | null,
  ) {
    // SMS-only sign-in proves the phone but supplies no email. `email` is
    // required and unique on MobileAccount, so derive a stable placeholder
    // from the phone instead of inserting an empty string (which would collide
    // across every SMS-only account).
    const accountEmail =
      email || (phoneE164 ? `sms+${phoneE164.replace(/\D/g, '')}@nfsg.invalid` : email);
    const base = {
      ...(phoneE164 ? { phoneNumber: phoneE164 } : {}),
      email: accountEmail,
      emailVerifiedAt: email ? new Date() : null,
      lastLoginAt: new Date(),
    };

    try {
      // Authoritative DB category order: Admin > LGA Coordinator > Ward Agent > Supplier > Distributor > Farmer.
      // recordVerified is true only when the caller proved the phone by SMS or
      // the email already on that exact NFSG record.
      if (recordVerified && m.adminUser) {
        const role: MobileRole = m.adminUser.role === 'SUPER_ADMIN' ? 'SUPER_ADMIN' : 'STAFF';
        return await this.prisma.mobileAccount.create({
          data: { ...base, role, status: 'ACTIVE', adminUserId: m.adminUser.id, claimStatus: 'VERIFIED' },
          include: mobileAccountInclude,
        });
      }

      if (recordVerified && m.lgaCoordinator) {
        const linked = await this.prisma.mobileAccount.findUnique({ where: { lgaCoordinatorId: m.lgaCoordinator.id } });
        if (linked) throw new ConflictException('This coordinator record is already linked to another account.');
        return await this.prisma.mobileAccount.create({
          data: {
            ...base,
            phoneNumber: phoneE164 ?? normalizePhone(m.lgaCoordinator.phoneNumber)?.e164 ?? null,
            role: 'LGA_COORDINATOR',
            lgaCoordinatorId: m.lgaCoordinator.id,
            claimStatus: 'VERIFIED',
            status: 'PENDING_APPROVAL',
          },
          include: mobileAccountInclude,
        });
      }

      if (recordVerified && m.wardAgent) {
        const linked = await this.prisma.mobileAccount.findUnique({ where: { wardAgentId: m.wardAgent.id } });
        if (linked) throw new ConflictException('This ward agent record is already linked to another account.');
        return await this.prisma.mobileAccount.create({
          data: {
            ...base,
            phoneNumber: phoneE164 ?? normalizePhone(m.wardAgent.phoneNumber)?.e164 ?? null,
            role: 'WARD_AGENT',
            wardAgentId: m.wardAgent.id,
            claimStatus: 'VERIFIED',
            status: 'PENDING_APPROVAL',
          },
          include: mobileAccountInclude,
        });
      }

      if (recordVerified && m.supplier) {
        const linked = await this.prisma.mobileAccount.findUnique({ where: { supplierId: m.supplier.id } });
        if (linked) throw new ConflictException('This supplier record is already linked to another account.');
        return await this.prisma.mobileAccount.create({
          data: {
            ...base,
            phoneNumber: phoneE164 ?? normalizePhone(m.supplier.phoneNumber)?.e164 ?? null,
            role: 'SUPPLIER',
            supplierId: m.supplier.id,
            claimStatus: 'VERIFIED',
            status: 'PENDING_APPROVAL',
          },
          include: mobileAccountInclude,
        });
      }

      if (recordVerified && m.agroDealer) {
        const linked = await this.prisma.mobileAccount.findUnique({ where: { agroDealerId: m.agroDealer.id } });
        if (linked) throw new ConflictException('This agro-dealer record is already linked to another account.');
        return await this.prisma.mobileAccount.create({
          data: {
            ...base,
            phoneNumber: phoneE164 ?? normalizePhone(m.agroDealer.phoneNumber)?.e164 ?? null,
            role: 'AGRO_DEALER',
            agroDealerId: m.agroDealer.id,
            claimStatus: 'VERIFIED',
            status: m.agroDealer.status === 'APPROVED' && !m.agroDealer.isDraft ? 'ACTIVE' : 'PENDING_APPROVAL',
          },
          include: mobileAccountInclude,
        });
      }

      if (recordVerified && m.offTaker) {
        const linked = await this.prisma.mobileAccount.findUnique({ where: { offTakerId: m.offTaker.id } });
        if (linked) throw new ConflictException('This off-taker record is already linked to another account.');
        return await this.prisma.mobileAccount.create({
          data: {
            ...base,
            phoneNumber: phoneE164 ?? normalizePhone(m.offTaker.phoneNumber)?.e164 ?? null,
            role: 'OFF_TAKER',
            offTakerId: m.offTaker.id,
            claimStatus: 'VERIFIED',
            status: m.offTaker.status === 'APPROVED' && !m.offTaker.isDraft ? 'ACTIVE' : 'PENDING_APPROVAL',
          },
          include: mobileAccountInclude,
        });
      }

      if (recordVerified && m.distributor) {
        const linked = await this.prisma.mobileAccount.findUnique({ where: { distributorId: m.distributor.id } });
        if (linked) throw new ConflictException('This distributor record is already linked to another account.');
        return await this.prisma.mobileAccount.create({
          data: {
            ...base,
            phoneNumber: phoneE164 ?? normalizePhone(m.distributor.phoneNumber)?.e164 ?? null,
            role: 'DISTRIBUTOR',
            distributorId: m.distributor.id,
            claimStatus: 'VERIFIED',
            status: 'PENDING_APPROVAL',
          },
          include: mobileAccountInclude,
        });
      }

      if (recordVerified && m.farmers.length === 1) {
        const linked = await this.prisma.mobileAccount.findUnique({ where: { farmerId: m.farmers[0].id } });
        if (linked) throw new ConflictException('This farmer record is already linked to another account.');
        const farmerPhone = phoneE164 ?? normalizePhone(m.farmers[0].phoneNumber)?.e164 ?? null;
        return await this.prisma.mobileAccount.create({
          data: {
            ...base,
            phoneNumber: farmerPhone,
            role: 'FARMER',
            farmerId: m.farmers[0].id,
            claimStatus: 'VERIFIED',
          },
          include: mobileAccountInclude,
        });
      }

      // If this OTP came from the new shared registration flow, create the account
      // with the user's selected role and pre-populated draft profile.
      if (registrationDraft) {
        const draftPhone = normalizePhone(registrationDraft.phoneNumber)?.e164 ?? phoneE164;
        const accountBase = {
          ...base,
          phoneNumber: draftPhone,
          email: registrationDraft.email || email,
          fullName: registrationDraft.fullName,
          state: registrationDraft.state,
          lga: registrationDraft.lga,
          intendedRole: registrationDraft.role as MobileRole,
          role: registrationDraft.role as MobileRole,
        };

        if (registrationDraft.role === 'WARD_AGENT') {
          const wardAgent = await this.prisma.wardAgent.create({
            data: {
              agentId: generateId('NFSG-WARD'),
              verificationCode: generateVerificationCode(),
              fullName: registrationDraft.fullName,
              phoneNumber: draftPhone || registrationDraft.phoneNumber,
              email: registrationDraft.email,
              nin: '',
              appointmentSlipRef: '',
              state: registrationDraft.state,
              lgaJurisdiction: registrationDraft.lga,
              status: 'PENDING',
            },
          });
          return await this.prisma.mobileAccount.create({
            data: {
              ...accountBase,
              wardAgentId: wardAgent.id,
              claimStatus: 'VERIFIED',
              status: 'PENDING_APPROVAL',
            },
            include: mobileAccountInclude,
          });
        }

        if (registrationDraft.role === 'LGA_COORDINATOR') {
          const lgaCoordinator = await this.prisma.lgaCoordinator.create({
            data: {
              coordinatorId: generateId('NFSG-LGA'),
              verificationCode: generateVerificationCode(),
              fullName: registrationDraft.fullName,
              phoneNumber: draftPhone || registrationDraft.phoneNumber,
              email: registrationDraft.email,
              nin: '',
              appointmentSlipRef: '',
              state: registrationDraft.state,
              lgaJurisdiction: registrationDraft.lga,
              status: 'PENDING',
            },
          });
          return await this.prisma.mobileAccount.create({
            data: {
              ...accountBase,
              lgaCoordinatorId: lgaCoordinator.id,
              claimStatus: 'VERIFIED',
              status: 'PENDING_APPROVAL',
            },
            include: mobileAccountInclude,
          });
        }

        if (registrationDraft.role === 'SUPPLIER') {
          const supplier = await this.prisma.supplier.create({
            data: {
              supplierId: generateId('NFSG-SUP'),
              verificationCode: generateVerificationCode(),
              repName: registrationDraft.fullName,
              companyName: registrationDraft.fullName,
              phoneNumber: draftPhone || registrationDraft.phoneNumber,
              email: registrationDraft.email,
              state: registrationDraft.state,
              lga: registrationDraft.lga,
              inputAvailable: [],
              isDraft: true,
              status: 'PENDING',
            },
          });
          return await this.prisma.mobileAccount.create({
            data: {
              ...accountBase,
              supplierId: supplier.id,
              claimStatus: 'VERIFIED',
              status: 'PENDING_APPROVAL',
            },
            include: mobileAccountInclude,
          });
        }

        if (registrationDraft.role === 'DISTRIBUTOR') {
          const distributor = await this.prisma.distributor.create({
            data: {
              distributorId: generateId('NFSG-DIST'),
              verificationCode: generateVerificationCode(),
              name: registrationDraft.fullName,
              companyName: registrationDraft.fullName,
              phoneNumber: draftPhone || registrationDraft.phoneNumber,
              email: registrationDraft.email,
              storeAddress: '',
              state: registrationDraft.state,
              lgaCovered: registrationDraft.lga,
              rcNumber: '',
              status: 'PENDING',
            },
          });
          return await this.prisma.mobileAccount.create({
            data: {
              ...accountBase,
              distributorId: distributor.id,
              claimStatus: 'VERIFIED',
              status: 'PENDING_APPROVAL',
            },
            include: mobileAccountInclude,
          });
        }

        if (registrationDraft.role === 'AGRO_DEALER') {
          const agroDealer = await this.prisma.agroDealer.create({
            data: {
              agroDealerId: generateId('NFSG-AGD'),
              verificationCode: generateVerificationCode(),
              businessName: registrationDraft.fullName,
              ownerName: registrationDraft.fullName,
              phoneNumber: draftPhone || registrationDraft.phoneNumber,
              email: registrationDraft.email,
              state: registrationDraft.state,
              lga: registrationDraft.lga,
              productCategories: [],
              isDraft: true,
              status: 'PENDING',
            },
          });
          return await this.prisma.mobileAccount.create({
            data: {
              ...accountBase,
              agroDealerId: agroDealer.id,
              claimStatus: 'VERIFIED',
              status: 'PENDING_APPROVAL',
            },
            include: mobileAccountInclude,
          });
        }

        if (registrationDraft.role === 'OFF_TAKER') {
          const offTaker = await this.prisma.offTaker.create({
            data: {
              offTakerId: generateId('NFSG-OFT'),
              verificationCode: generateVerificationCode(),
              companyName: registrationDraft.fullName,
              contactName: registrationDraft.fullName,
              officialEmail: registrationDraft.email,
              phoneNumber: draftPhone || registrationDraft.phoneNumber,
              state: registrationDraft.state,
              lga: registrationDraft.lga,
              isDraft: true,
              status: 'PENDING',
            },
          });
          return await this.prisma.mobileAccount.create({
            data: {
              ...accountBase,
              offTakerId: offTaker.id,
              claimStatus: 'VERIFIED',
              status: 'PENDING_APPROVAL',
            },
            include: mobileAccountInclude,
          });
        }

        return await this.prisma.mobileAccount.create({
          data: {
            ...accountBase,
            claimStatus: registrationDraft.role === 'FARMER' ? 'NONE' : 'VERIFIED',
            status: registrationDraft.role === 'FARMER' ? 'ACTIVE' : 'PENDING_APPROVAL',
          },
          include: mobileAccountInclude,
        });
      }

      // No safe automatic link. Multiple farmer matches require ownership
      // proof; a genuine miss gets the new-registration flow.
      const claimStatus = recordVerified && m.farmers.length > 1 ? 'PENDING_PROOF' : 'NONE';
      return await this.prisma.mobileAccount.create({
        data: { ...base, role: 'FARMER', claimStatus },
        include: mobileAccountInclude,
      });
    } catch (err: any) {
      if (err?.code === 'P2002') {
        const orClauses = [
          ...(phoneE164 ? [{ phoneNumber: phoneE164 }] : []),
          ...(email ? [{ email: { equals: email, mode: 'insensitive' as const } }] : []),
        ];
        const existing = orClauses.length
          ? await this.prisma.mobileAccount.findFirst({
              where: { OR: orClauses },
              include: mobileAccountInclude,
            })
          : null;
        const sameEmail = !!existing && !!email && existing.email.toLowerCase() === email.toLowerCase();
        const samePhone = !!existing && !!phoneE164 && existing.phoneNumber === phoneE164;
        if (existing && (sameEmail || samePhone)) return existing;
        throw new ConflictException('An account already exists with this contact information.');
      }
      throw err;
    }
  }

  // ── Session lifecycle ──────────────────────────────────────────────────────

  async refresh(refreshToken: string) {
    return this.tokens.rotate(refreshToken);
  }

  async logout(refreshToken: string) {
    await this.tokens.revoke(refreshToken);
    return { success: true };
  }

  // ── Record ownership proof (never discloses records before proof) ──────────

  async claim(account: AuthedMobileAccount, idNumber: string, nin?: string, phoneNumber?: string) {
    if (account.role !== 'FARMER') throw new ForbiddenException('Only farmer accounts can link farmer records');
    if (account.claimStatus === 'VERIFIED' && account.farmerId) return { linked: true, alreadyLinked: true };
    if (account.claimAttempts >= MAX_CLAIM_ATTEMPTS) {
      throw new ForbiddenException('Too many unsuccessful attempts. Please request assistance from NFSG.');
    }

    const cleanId = idNumber.trim().toUpperCase();
    let match: {
      id: string;
      nin: string | null;
      phoneNumber: string;
      mobileAccount: { id: string } | null;
    }[] = [];

    const farmerSelect = {
      id: true,
      nin: true,
      vin: true,
      idNumber: true,
      memberId: true,
      phoneNumber: true,
      mobileAccount: { select: { id: true } },
    } as const;

    if (account.phoneNumber) {
      const cc = account.phoneNumber.startsWith('+234') ? '+234' : account.phoneNumber.slice(0, 4);
      const p = normalizePhone(account.phoneNumber, cc)!;
      const candidates = await this.prisma.farmer.findMany({
        where: { phoneNumber: { in: p.candidates } },
        select: farmerSelect,
        take: 10,
      });
      match = candidates.filter((f) =>
        [f.nin, f.vin, f.idNumber, f.memberId].some((v) => v && v.trim().toUpperCase() === cleanId),
      );
    }

    // Two-factor phone + ID proof (used when signed in via email fallback on a phone-only farmer record)
    if (match.length === 0 && phoneNumber?.trim()) {
      const p = normalizePhone(phoneNumber.trim());
      if (!p) {
        throw new BadRequestException('Enter a valid 11-digit registered mobile number, e.g. 0803 123 4567');
      }
      const candidates = await this.prisma.farmer.findMany({
        where: { phoneNumber: { in: p.candidates } },
        select: farmerSelect,
        take: 10,
      });
      match = candidates.filter((f) =>
        [f.nin, f.vin, f.idNumber, f.memberId].some((v) => v && v.trim().toUpperCase() === cleanId),
      );
    }

    // Fallback: user verified via email/different phone and supplies exact Member ID + matching NIN
    if (match.length === 0 && cleanId.startsWith('NFSG/')) {
      const f = await this.prisma.farmer.findFirst({
        where: { memberId: { equals: cleanId, mode: 'insensitive' } },
        select: {
          id: true,
          nin: true,
          vin: true,
          idNumber: true,
          phoneNumber: true,
          email: true,
          mobileAccount: { select: { id: true } },
        },
      });
      const emailOk = f?.email && f.email.toLowerCase() === account.email.toLowerCase();
      const ninOk = nin && f && [f.nin, f.idNumber].some((v) => v && v.trim() === nin.trim());
      if (f && (emailOk || ninOk)) {
        match = [f];
      }
    }

    if (match.length !== 1 || match[0].mobileAccount) {
      await this.prisma.mobileAccount.update({ where: { id: account.id }, data: { claimAttempts: { increment: 1 } } });
      const left = MAX_CLAIM_ATTEMPTS - account.claimAttempts - 1;
      throw new BadRequestException(
        match[0]?.mobileAccount
          ? 'This registration is already linked to another account. Please request assistance.'
          : `We could not confirm that ID against the registration. ${left} attempt${left === 1 ? '' : 's'} remaining.`,
      );
    }

    let phoneToSave: string | undefined;
    if (!account.phoneNumber && match[0].phoneNumber) {
      const normalized = normalizePhone(match[0].phoneNumber);
      if (normalized) {
        const existingWithPhone = await this.prisma.mobileAccount.findUnique({
          where: { phoneNumber: normalized.e164 },
          select: { id: true },
        });
        if (!existingWithPhone) phoneToSave = normalized.e164;
      }
    }

    const updated = await this.prisma.mobileAccount.update({
      where: { id: account.id },
      data: {
        farmerId: match[0].id,
        claimStatus: 'VERIFIED',
        ...(phoneToSave ? { phoneNumber: phoneToSave } : {}),
        ninStatus: match[0].nin && (match[0].nin === cleanId || match[0].nin === nin) ? 'PENDING' : account.ninStatus,
      },
      include: mobileAccountInclude,
    });
    return { linked: true, session: await buildSession(this.prisma, updated) };
  }

  async requestAssistance(account: AuthedMobileAccount, note?: string) {
    if (account.claimStatus !== 'PENDING_PROOF' && account.claimStatus !== 'PENDING_ADMIN' && account.claimStatus !== 'NONE') {
      throw new BadRequestException('No pending record claim on this account');
    }
    const updated = await this.prisma.mobileAccount.update({
      where: { id: account.id },
      data: { claimStatus: 'PENDING_ADMIN', claimNote: note?.slice(0, 500) ?? null },
      include: mobileAccountInclude,
    });
    return { session: await buildSession(this.prisma, updated) };
  }

  // ── Role-based onboarding completion (in-place updates, never alters role) ─

  async completeOnboarding(account: AuthedMobileAccount, dto: CompleteOnboardingDto) {
    account = await ensureRoleEntityRecord(this.prisma, account);

    if (account.role === 'FARMER' && !account.farmer) {
      throw new ForbiddenException('Register or link your farmer record before completing onboarding.');
    }

    if (account.role === 'FARMER' && account.farmer) {
      const f = account.farmer;
      const farmerUpdate: Record<string, any> = {};
      for (const k of ['gender', 'dateOfBirth', 'commodity', 'farmSize', 'farmersAssociation', 'groupLeaderName', 'leaderPhoneNumber'] as const) {
        if (dto[k] !== undefined && dto[k] !== '') farmerUpdate[k] = dto[k];
      }
      if (!f.fullName && dto.fullName) farmerUpdate.fullName = dto.fullName;
      if (!f.nin && dto.nin) farmerUpdate.nin = dto.nin;
      if (!f.vin && dto.vin) farmerUpdate.vin = dto.vin;
      if (!f.email && account.email) farmerUpdate.email = account.email;
      for (const k of ['state', 'lga', 'ward'] as const) {
        if (!f[k] && dto[k]) farmerUpdate[k] = dto[k];
      }
      if (Object.keys(farmerUpdate).length) {
        await this.prisma.farmer.update({ where: { id: f.id }, data: farmerUpdate });
      }
    } else if (account.role === 'WARD_AGENT' && account.wardAgent) {
      const wardUpdate: Record<string, any> = {};
      if (dto.fullName?.trim()) wardUpdate.fullName = dto.fullName.trim();
      if (dto.phoneNumber?.trim()) wardUpdate.phoneNumber = dto.phoneNumber.trim();
      if (dto.state?.trim()) wardUpdate.state = dto.state.trim();
      if (dto.lga?.trim()) wardUpdate.lgaJurisdiction = dto.lga.trim();
      if (dto.ward !== undefined && dto.ward.trim()) wardUpdate.ward = dto.ward.trim();
      if (dto.nin?.trim()) wardUpdate.nin = dto.nin.trim();
      if (dto.vin?.trim()) wardUpdate.vin = dto.vin.trim();
      if (dto.appointmentSlipRef?.trim()) wardUpdate.appointmentSlipRef = dto.appointmentSlipRef.trim();
      if (dto.recommendedBy?.trim()) wardUpdate.recommendedBy = dto.recommendedBy.trim();
      if (Object.keys(wardUpdate).length) {
        await this.prisma.wardAgent.update({ where: { id: account.wardAgent.id }, data: wardUpdate });
      }
    } else if (account.role === 'LGA_COORDINATOR' && account.lgaCoordinator) {
      const lgaUpdate: Record<string, any> = {};
      if (dto.fullName?.trim()) lgaUpdate.fullName = dto.fullName.trim();
      if (dto.phoneNumber?.trim()) lgaUpdate.phoneNumber = dto.phoneNumber.trim();
      if (dto.state?.trim()) lgaUpdate.state = dto.state.trim();
      if (dto.lga?.trim()) lgaUpdate.lgaJurisdiction = dto.lga.trim();
      if (dto.nin?.trim()) lgaUpdate.nin = dto.nin.trim();
      if (dto.vin?.trim()) lgaUpdate.vin = dto.vin.trim();
      if (dto.appointmentSlipRef?.trim()) lgaUpdate.appointmentSlipRef = dto.appointmentSlipRef.trim();
      if (dto.recommendedBy?.trim()) lgaUpdate.recommendedBy = dto.recommendedBy.trim();
      if (Object.keys(lgaUpdate).length) {
        await this.prisma.lgaCoordinator.update({ where: { id: account.lgaCoordinator.id }, data: lgaUpdate });
      }
    } else if (account.role === 'SUPPLIER' && account.supplier) {
      const supplierUpdate: Record<string, any> = {};
      for (const k of ['address', 'fissCertificateUrl', 'regulatoryBody', 'regulatoryBodyRegNumber', 'taxNumber'] as const) {
        if (dto[k] !== undefined && dto[k] !== '') supplierUpdate[k] = dto[k];
      }
      if (dto.inputAvailable?.length) supplierUpdate.inputAvailable = dto.inputAvailable;
      if (Object.keys(supplierUpdate).length) {
        await this.prisma.supplier.update({ where: { id: account.supplier.id }, data: supplierUpdate });
      }
    } else if (account.role === 'DISTRIBUTOR' && account.distributor) {
      const distributorUpdate: Record<string, any> = {};
      const contact = (dto.contactName || dto.fullName || '').trim();
      if (contact) distributorUpdate.name = contact;
      if (dto.companyName?.trim()) distributorUpdate.companyName = dto.companyName.trim();
      if (dto.rcNumber?.trim()) distributorUpdate.rcNumber = dto.rcNumber.trim();
      if (dto.phoneNumber?.trim()) distributorUpdate.phoneNumber = dto.phoneNumber.trim();
      if (dto.state?.trim()) distributorUpdate.state = dto.state.trim();
      if (dto.lgaCovered?.trim()) distributorUpdate.lgaCovered = dto.lgaCovered.trim();
      if (dto.storeAddress?.trim()) distributorUpdate.storeAddress = dto.storeAddress.trim();
      if (dto.naidaCertificateUrl?.trim()) distributorUpdate.naidaCertificateUrl = dto.naidaCertificateUrl.trim();
      if (Object.keys(distributorUpdate).length) {
        await this.prisma.distributor.update({ where: { id: account.distributor.id }, data: distributorUpdate });
      }
    } else if ((account.role === 'STAFF' || account.role === 'SUPER_ADMIN') && account.adminUser) {
      if (dto.fullName?.trim()) {
        await this.prisma.adminUser.update({
          where: { id: account.adminUser.id },
          data: { fullName: dto.fullName.trim() },
        });
      }
    }

    await this.prisma.mobileAccount.update({
      where: { id: account.id },
      data: {
        ...(dto.avatarUrl !== undefined ? { avatarUrl: dto.avatarUrl } : {}),
        ...(dto.fullName?.trim() ? { fullName: dto.fullName.trim() } : {}),
        ...(dto.state?.trim() ? { state: dto.state.trim() } : {}),
        ...(dto.lga?.trim() ? { lga: dto.lga.trim() } : {}),
        ...(dto.nin && account.ninStatus === 'NOT_SUBMITTED' ? { ninStatus: 'PENDING' } : {}),
      },
    });

    const refreshed = await this.prisma.mobileAccount.findUniqueOrThrow({
      where: { id: account.id },
      include: mobileAccountInclude,
    });
    const onboarding = evaluateOnboarding(refreshed);
    const updated = await this.prisma.mobileAccount.update({
      where: { id: account.id },
      data: {
        // Partial progress is saved, but the completion flag is only granted
        // when every role-specific mandatory requirement is satisfied.
        onboardingCompletedAt: onboarding.complete
          ? refreshed.onboardingCompletedAt ?? new Date()
          : null,
      },
      include: mobileAccountInclude,
    });
    const adminAccessToken =
      onboarding.complete && (updated.role === 'STAFF' || updated.role === 'SUPER_ADMIN') && updated.adminUser
        ? this.tokens.signAdminAccess(updated.adminUser)
        : undefined;
    return {
      session: await buildSession(this.prisma, updated),
      onboarding,
      ...(adminAccessToken ? { adminAccessToken } : {}),
    };
  }

  getOnboardingStatus(account: AuthedMobileAccount) {
    return {
      role: account.role,
      status: account.status,
      onboardingCompletedAt: account.onboardingCompletedAt,
      ...evaluateOnboarding(account),
    };
  }

  async getSession(account: AuthedMobileAccount) {
    const healed = await ensureRoleEntityRecord(this.prisma, account);
    return buildSession(this.prisma, healed);
  }

  async updateAvatar(account: AuthedMobileAccount, avatarUrl: string) {
    const clean = avatarUrl.trim();
    if (!clean) {
      throw new BadRequestException('A valid avatar URL is required');
    }

    // Keep business company logo in sync when business roles upload via the unified avatar endpoint
    if (account.role === 'SUPPLIER' && account.supplierId) {
      await this.prisma.supplier
        .update({ where: { id: account.supplierId }, data: { logoUrl: clean } })
        .catch(() => {});
    } else if (account.role === 'AGRO_DEALER' && account.agroDealerId) {
      await this.prisma.agroDealer
        .update({ where: { id: account.agroDealerId }, data: { logoUrl: clean } })
        .catch(() => {});
    } else if (account.role === 'OFF_TAKER' && account.offTakerId) {
      await this.prisma.offTaker
        .update({ where: { id: account.offTakerId }, data: { logoUrl: clean } })
        .catch(() => {});
    }

    const refreshed = await this.prisma.mobileAccount.update({
      where: { id: account.id },
      data: { avatarUrl: clean },
      include: mobileAccountInclude,
    });
    const onboarding = evaluateOnboarding(refreshed);
    const updated =
      onboarding.complete && !refreshed.onboardingCompletedAt
        ? await this.prisma.mobileAccount.update({
            where: { id: account.id },
            data: { onboardingCompletedAt: new Date() },
            include: mobileAccountInclude,
          })
        : refreshed;
    return { session: await buildSession(this.prisma, updated) };
  }

  async updatePreferences(account: AuthedMobileAccount, prefs: Record<string, boolean | number>) {
    const existing =
      (account.dashboardPrefs && typeof account.dashboardPrefs === 'object'
        ? (account.dashboardPrefs as Record<string, boolean | number>)
        : {}) ?? {};
    const merged: Record<string, boolean | number> = { ...existing };

    for (const [k, v] of Object.entries(prefs || {})) {
      if (!/^[a-zA-Z]{1,30}$/.test(k)) continue;
      if (k === 'appGuideVersion') {
        if (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1000) {
          merged[k] = Math.trunc(v);
        }
      } else if (k === 'missedCallsSeenAt' || k === 'newsSeenAt' || k === 'insightsSeenAt') {
        if (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 9_999_999_999_999) {
          merged[k] = Math.trunc(v);
        }
      } else {
        merged[k] = Boolean(v);
      }
    }

    await this.prisma.mobileAccount.update({ where: { id: account.id }, data: { dashboardPrefs: merged } });
    return { dashboardPrefs: merged };
  }

  async ensureAccount(id: string) {
    const a = await this.prisma.mobileAccount.findUnique({ where: { id }, include: mobileAccountInclude });
    if (!a) throw new NotFoundException('Account not found');
    return a;
  }

  // ── Optional PIN & Biometric Sign-In (server-side scrypt hash) ─────────────

  private hashPin(pin: string, salt = randomBytes(16).toString('hex')): string {
    const derived = scryptSync(pin, `${this.tokens.otpPepper}:${salt}`, 32).toString('hex');
    return `${salt}:${derived}`;
  }

  private verifyPinHash(pin: string, stored: string): boolean {
    const [salt, expectedHex] = stored.split(':');
    if (!salt || !expectedHex) return false;
    const actual = scryptSync(pin, `${this.tokens.otpPepper}:${salt}`, 32);
    const expected = Buffer.from(expectedHex, 'hex');
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  }

  getSecurityStatus(account: AuthedMobileAccount) {
    return {
      hasPin: !!account.pinHash,
      pinUpdatedAt: account.pinUpdatedAt,
      biometricEnabled: account.biometricEnabled,
    };
  }

  async setPin(account: AuthedMobileAccount, pin: string, currentPin?: string) {
    if (account.pinHash) {
      if (!currentPin || !this.verifyPinHash(currentPin, account.pinHash)) {
        throw new UnauthorizedException('Enter your current PIN to change it.');
      }
    }
    const updated = await this.prisma.mobileAccount.update({
      where: { id: account.id },
      data: { pinHash: this.hashPin(pin), pinUpdatedAt: new Date() },
      include: mobileAccountInclude,
    });
    return {
      hasPin: true,
      pinUpdatedAt: updated.pinUpdatedAt,
      biometricEnabled: updated.biometricEnabled,
      session: await buildSession(this.prisma, updated),
    };
  }

  async removePin(account: AuthedMobileAccount) {
    const updated = await this.prisma.mobileAccount.update({
      where: { id: account.id },
      data: { pinHash: null, pinUpdatedAt: null },
      include: mobileAccountInclude,
    });
    return {
      hasPin: false,
      pinUpdatedAt: null,
      biometricEnabled: updated.biometricEnabled,
      session: await buildSession(this.prisma, updated),
    };
  }

  async setBiometricEnabled(account: AuthedMobileAccount, enabled: boolean) {
    const updated = await this.prisma.mobileAccount.update({
      where: { id: account.id },
      data: { biometricEnabled: enabled },
      include: mobileAccountInclude,
    });
    return {
      hasPin: !!updated.pinHash,
      pinUpdatedAt: updated.pinUpdatedAt,
      biometricEnabled: updated.biometricEnabled,
      session: await buildSession(this.prisma, updated),
    };
  }

  /**
   * Permanently deletes the signed-in mobile account and anonymises any linked
   * farmer record. Refresh/device tokens and conversation membership are
   * removed so the account can no longer be used or messaged.
   */
  async deleteAccount(account: AuthedMobileAccount) {
    const fresh = await this.prisma.mobileAccount.findUnique({
      where: { id: account.id },
      select: { id: true, farmerId: true, email: true },
    });
    if (!fresh) throw new NotFoundException('Account not found');

    await this.prisma.$transaction(async (tx) => {
      await tx.mobileRefreshToken.deleteMany({ where: { accountId: fresh.id } });
      await tx.mobileDeviceToken.deleteMany({ where: { accountId: fresh.id } });
      await tx.mobileNotification.deleteMany({ where: { accountId: fresh.id } });
      await tx.conversationParticipant.deleteMany({ where: { accountId: fresh.id } });

      if (fresh.farmerId) {
        await tx.farmer.update({
          where: { id: fresh.farmerId },
          data: {
            fullName: 'Deleted user',
            phoneNumber: `deleted-${fresh.farmerId}`,
            email: null,
            nin: null,
            vin: null,
            dateOfBirth: null,
            gender: null,
            groupLeaderName: null,
            leaderPhoneNumber: null,
          },
        });
      }

      await tx.mobileAccount.update({
        where: { id: fresh.id },
        data: {
          phoneNumber: null,
          email: `deleted+${fresh.id}@nfsg.invalid`,
          fullName: 'Deleted user',
          avatarUrl: null,
          pinHash: null,
          pinUpdatedAt: null,
          bvnHash: null,
          bvnLast4: null,
          biometricEnabled: false,
          status: 'DELETED',
          deletedAt: new Date(),
        },
      });
    });

    return { deleted: true };
  }

  async pinLogin(dto: PinLoginDto, ip: string) {
    this.pinLimiter.check(`ip:${ip}`);
    let account: AuthedMobileAccount | null = null;
    if (dto.mode === 'EMAIL') {
      const email = this.parseEmail(dto.email || '');
      this.pinLimiter.check(`id:${email}`);
      account = await this.prisma.mobileAccount.findFirst({
        where: { email: { equals: email, mode: 'insensitive' } },
        include: mobileAccountInclude,
      });
    } else {
      const p = this.parsePhone(dto.phoneNumber || '', dto.countryCode);
      this.pinLimiter.check(`id:${p.e164}`);
      account = await this.prisma.mobileAccount.findUnique({
        where: { phoneNumber: p.e164 },
        include: mobileAccountInclude,
      });
    }

    if (!account || !account.pinHash || !this.verifyPinHash(dto.pin, account.pinHash)) {
      throw new UnauthorizedException('Invalid contact or PIN. Use OTP sign-in if you forgot your PIN.');
    }
    if (account.status === 'SUSPENDED') {
      throw new ForbiddenException({
        message: 'This account has been suspended. Contact NFSG support.',
        code: 'ACCOUNT_SUSPENDED',
      });
    }

    account = await ensureRoleEntityRecord(this.prisma, account);

    const role = authoritativeRole(account);
    const status = effectiveStatus({ ...account, role });
    account = await this.prisma.mobileAccount.update({
      where: { id: account.id },
      data: { role, status, lastLoginAt: new Date() },
      include: mobileAccountInclude,
    });

    const session = await buildSession(this.prisma, account);
    const tokens = await this.tokens.issueSession(
      account,
      session.onboarding.complete ? account.adminUser : null,
    );
    return { ...tokens, session };
  }
}
