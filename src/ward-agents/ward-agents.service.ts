import { BadRequestException, Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { MailService } from '../mail/mail.service';
import { RegisterWardAgentDto } from './dto/ward-agent.dto';
import { generateVerificationCode } from '../common/utils/id.util';
import { verifyWebEmailOtpToken } from '../common/utils/web-email-otp.util';

function generateWardAgentId(year: number = new Date().getFullYear()): string {
  const rand = Math.floor(1000 + Math.random() * 9000);
  return `NFSG-WARD/${year}/${rand}`;
}

@Injectable()
export class WardAgentsService {
  constructor(
    private prisma: PrismaService,
    private mail: MailService,
  ) {}

  async register(dto: RegisterWardAgentDto) {
    const verifiedEmail = verifyWebEmailOtpToken(dto.emailVerificationToken, dto.email);

    // Check duplicate by NIN or phone
    const existing = await this.prisma.wardAgent.findFirst({
      where: {
        OR: [{ nin: dto.nin }, { phoneNumber: dto.phoneNumber }],
      },
    });
    if (existing) {
      throw new BadRequestException(
        'A ward agent with this NIN or phone number is already registered.',
      );
    }

    const agentId = generateWardAgentId();
    const verificationCode = generateVerificationCode();

    const agent = await this.prisma.wardAgent.create({
      data: {
        agentId,
        verificationCode,
        fullName: dto.fullName,
        phoneNumber: dto.phoneNumber,
        email: verifiedEmail,
        nin: dto.nin,
        appointmentSlipRef: dto.appointmentSlipRef,
        state: dto.state,
        lgaJurisdiction: dto.lgaJurisdiction,
        ward: dto.ward ?? null,
        vin: dto.vin ?? null,
        recommendedBy: dto.recommendedBy ?? null,
      },
    });

    // Send confirmation email
    await this.mail.sendWardAgentRegistrationSuccess({
      email: agent.email,
      fullName: agent.fullName,
      agentId: agent.agentId,
      verificationCode: agent.verificationCode,
      state: agent.state,
      lgaJurisdiction: agent.lgaJurisdiction,
      ward: agent.ward ?? undefined,
    });

    return {
      agentId: agent.agentId,
      verificationCode: agent.verificationCode,
      status: agent.status,
      state: agent.state,
      lgaJurisdiction: agent.lgaJurisdiction,
    };
  }

  async checkStatus(query: string) {
    const trimmed = query.trim();

    const agent = await this.prisma.wardAgent.findFirst({
      where: {
        OR: [
          { phoneNumber: trimmed },
          { agentId: trimmed },
          { verificationCode: trimmed },
        ],
      },
      select: {
        agentId: true,
        fullName: true,
        phoneNumber: true,
        state: true,
        lgaJurisdiction: true,
        ward: true,
        status: true,
        createdAt: true,
      },
    });

    if (!agent) {
      return { found: false };
    }

    return {
      found: true,
      memberId: agent.agentId,
      fullName: agent.fullName,
      phoneNumber: agent.phoneNumber,
      location: [agent.state, agent.lgaJurisdiction, agent.ward].filter(Boolean).join(' | '),
      status: agent.status,
      registeredAt: agent.createdAt,
    };
  }
}
