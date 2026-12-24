import { BadRequestException, Injectable, InternalServerErrorException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { MailService } from '../mail/mail.service';
import { RegisterFarmerDto } from './dto/farmer.dto';
import { RegistrationStatus } from '@prisma/client';
import { generateId, generateVerificationCode } from '../common/utils/id.util';
import { verifyWebEmailOtpToken } from '../common/utils/web-email-otp.util';

// Prisma unique-constraint error code
const PRISMA_UNIQUE_VIOLATION = 'P2002';

@Injectable()
export class FarmersService {
  constructor(
    private prisma: PrismaService,
    private mail: MailService,
  ) {}

  async register(
    dto: RegisterFarmerDto,
    opts?: { skipEmailOtpCheck?: boolean; emailVerifiedAt?: Date | null },
  ) {
    const verifiedEmail = opts?.skipEmailOtpCheck
      ? (dto.email || '').trim().toLowerCase() || null
      : verifyWebEmailOtpToken(dto.emailVerificationToken, dto.email);

    // Check for duplicate registration by phone number
    const existing = await this.prisma.farmer.findFirst({
      where: { phoneNumber: dto.phoneNumber },
    });

    if (existing) {
      throw new BadRequestException(
        'A registration already exists with this phone number. ' +
          'Use your Member ID or verification code to check your status.',
      );
    }

    // Retry up to 5 times in the extremely unlikely event of a memberId collision
    const MAX_RETRIES = 5;
    for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
      const memberId = generateId('NFSG', new Date().getFullYear());
      const verificationCode = generateVerificationCode();

      try {
        const farmer = await this.prisma.farmer.create({
          data: {
            memberId,
            verificationCode,
            fullName: dto.fullName,
            gender: dto.gender ?? null,
            dateOfBirth: dto.dateOfBirth ?? null,
            phoneNumber: dto.phoneNumber,
            email: verifiedEmail,
            emailVerifiedAt: verifiedEmail ? (opts?.emailVerifiedAt ?? new Date()) : null,
            nin: dto.nin ?? null,
            vin: dto.vin ?? null,
            state: dto.state,
            lga: dto.lga,
            ward: dto.ward,
            commodity: dto.commodity,
            farmSize: dto.farmSize,
            groupLeaderName: dto.groupLeaderName ?? null,
            leaderPhoneNumber: dto.leaderPhoneNumber ?? null,
            farmersAssociation: dto.farmersAssociation ?? null,
            status: RegistrationStatus.APPROVED,
            category: 'AWAITING_DISTRIBUTION',
          },
        });

        // Send confirmation email if email provided
        if (farmer.email) {
          await this.mail.sendFarmerRegistrationSuccess({
            email: farmer.email,
            fullName: farmer.fullName,
            memberId: farmer.memberId,
            verificationCode: farmer.verificationCode,
            state: farmer.state,
            lga: farmer.lga,
          });
        }

        return {
          memberId: farmer.memberId,
          verificationCode: farmer.verificationCode,
          status: farmer.status,
          fullName: farmer.fullName,
          state: farmer.state,
          lga: farmer.lga,
          ward: farmer.ward,
          commodity: farmer.commodity,
        };
      } catch (err: any) {
        const isUniqueViolation =
          err?.code === PRISMA_UNIQUE_VIOLATION &&
          (err?.meta?.target as string[])?.includes('memberId');

        if (isUniqueViolation && attempt < MAX_RETRIES) {
          // Collision on memberId — regenerate and retry
          continue;
        }

        // Re-throw anything else (or exhausted retries)
        throw err;
      }
    }

    // Should never reach here, but satisfies TypeScript
    throw new InternalServerErrorException('Failed to generate a unique member ID. Please try again.');
  }

  async checkStatus(query: string) {
    const trimmed = query.trim();

    const farmer = await this.prisma.farmer.findFirst({
      where: {
        OR: [
          { phoneNumber: trimmed },
          { memberId: trimmed },
          { verificationCode: trimmed },
        ],
      },
      select: {
        memberId: true,
        fullName: true,
        phoneNumber: true,
        gender: true,
        dateOfBirth: true,
        state: true,
        lga: true,
        ward: true,
        commodity: true,
        farmSize: true,
        groupLeaderName: true,
        leaderPhoneNumber: true,
        farmersAssociation: true,
        status: true,
        verificationCode: true,
        createdAt: true,
      },
    });

    if (!farmer) {
      return { found: false };
    }

    return {
      found: true,
      memberId: farmer.memberId,
      fullName: farmer.fullName,
      phoneNumber: farmer.phoneNumber,
      gender: farmer.gender,
      dateOfBirth: farmer.dateOfBirth,
      location: `${farmer.state} | ${farmer.lga} | ${farmer.ward}`,
      commodity: farmer.commodity,
      farmSize: farmer.farmSize,
      groupLeaderName: farmer.groupLeaderName,
      leaderPhoneNumber: farmer.leaderPhoneNumber,
      farmersAssociation: farmer.farmersAssociation,
      status: farmer.status,
      registeredAt: farmer.createdAt,
    };
  }
}
