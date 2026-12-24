import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Headers,
  Param,
  Patch,
  Post,
  Query,
  Req,
  Res,
  UnauthorizedException,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Request, Response } from 'express';
import { Public } from '../../common/decorators/public.decorator';
import { PrismaService } from '../../prisma/prisma.service';
import { clientIp } from '../auth/mobile-auth.controller';
import {
  AllowIncompleteOnboarding,
  AllowPendingAccount,
  AuthedMobileAccount,
  CurrentMobileAccount,
  MobileAuthGuard,
} from '../common/mobile-auth.guard';
import { MobileTokenService } from '../common/mobile-token.service';
import {
  CreateConversationDto,
  EndCallDto,
  InitiateCallDto,
  ListMessagesQueryDto,
  RegisterPushTokenDto,
  SendMessageDto,
  UnregisterPushTokenDto,
  UpdateMessagingPrefsDto,
} from './messaging.dto';
import { MessagingService } from './messaging.service';

@ApiTags('Mobile Messaging & Calling')
@ApiBearerAuth('JWT-auth')
@Public()
@UseGuards(MobileAuthGuard)
@AllowPendingAccount()
@AllowIncompleteOnboarding()
@Controller('mobile/messaging')
export class MobileMessagingController {
  constructor(private readonly messaging: MessagingService) {}

  @Get('contacts/eligible')
  eligibleContacts(@CurrentMobileAccount() a: AuthedMobileAccount, @Query('search') search?: string) {
    return this.messaging.eligibleContacts(a, search);
  }

  @Get('profiles/:entityType/:entityId')
  publicProfile(
    @CurrentMobileAccount() a: AuthedMobileAccount,
    @Param('entityType') entityType: string,
    @Param('entityId') entityId: string,
    @Req() req: Request,
  ) {
    return this.messaging.getPublicProfile(a, entityType, entityId, clientIp(req));
  }

  @Get('unread-summary')
  unreadSummary(@CurrentMobileAccount() a: AuthedMobileAccount) {
    return this.messaging.unreadSummary(a);
  }

  @Patch('preferences')
  preferences(@CurrentMobileAccount() a: AuthedMobileAccount, @Body() body: UpdateMessagingPrefsDto) {
    return this.messaging.updatePreferences(a, body);
  }

  @Post('push-tokens')
  registerPushToken(@CurrentMobileAccount() a: AuthedMobileAccount, @Body() body: RegisterPushTokenDto) {
    return this.messaging.registerPushToken(a, body);
  }

  @Delete('push-tokens')
  unregisterPushToken(@CurrentMobileAccount() a: AuthedMobileAccount, @Body() body: UnregisterPushTokenDto) {
    return this.messaging.unregisterPushToken(a, body.token);
  }

  @Get('conversations')
  listConversations(@CurrentMobileAccount() a: AuthedMobileAccount, @Query('search') search?: string) {
    return this.messaging.listConversations(a, search);
  }

  @Post('conversations')
  createOrGetConversation(
    @CurrentMobileAccount() a: AuthedMobileAccount,
    @Body() body: CreateConversationDto,
    @Req() req: Request,
  ) {
    return this.messaging.createOrGetConversation(a, body, clientIp(req));
  }

  @Get('conversations/:id')
  getConversation(@CurrentMobileAccount() a: AuthedMobileAccount, @Param('id') id: string, @Req() req: Request) {
    return this.messaging.getConversation(a, id, clientIp(req));
  }

  @Get('conversations/:id/messages')
  getMessages(
    @CurrentMobileAccount() a: AuthedMobileAccount,
    @Param('id') id: string,
    @Query() query: ListMessagesQueryDto,
    @Req() req: Request,
  ) {
    return this.messaging.getMessages(a, id, query, clientIp(req));
  }

  @Post('conversations/:id/messages')
  sendMessage(
    @CurrentMobileAccount() a: AuthedMobileAccount,
    @Param('id') id: string,
    @Body() body: SendMessageDto,
    @Req() req: Request,
  ) {
    return this.messaging.sendMessage(a, id, body, clientIp(req));
  }

  @Patch('conversations/:id/delivered')
  markDelivered(@CurrentMobileAccount() a: AuthedMobileAccount, @Param('id') id: string, @Req() req: Request) {
    return this.messaging.markDelivered(a, id, clientIp(req));
  }

  @Patch('conversations/:id/read')
  markRead(@CurrentMobileAccount() a: AuthedMobileAccount, @Param('id') id: string, @Req() req: Request) {
    return this.messaging.markRead(a, id, clientIp(req));
  }

  @Post('conversations/:id/attachments')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 10 * 1024 * 1024 } }))
  uploadAttachment(
    @CurrentMobileAccount() a: AuthedMobileAccount,
    @Param('id') id: string,
    @UploadedFile() file: Express.Multer.File,
    @Body('kind') kindHint?: string,
    @Body('durationMs') durationMsRaw?: string,
    @Req() req?: Request,
  ) {
    const durationMs = durationMsRaw != null ? Number(durationMsRaw) : undefined;
    return this.messaging.uploadAttachment(
      a,
      id,
      file,
      { kindHint, durationMs: Number.isFinite(durationMs) ? durationMs : undefined },
      req ? clientIp(req) : undefined,
    );
  }

  @Get('calls/ice-servers')
  getIceServers() {
    return this.messaging.getIceServers();
  }

  @Get('calls/history')
  listCallHistory(@CurrentMobileAccount() a: AuthedMobileAccount, @Query('limit') limit?: string) {
    return this.messaging.listCallHistory(a, limit ? Number(limit) : 40);
  }

  @Post('calls')
  initiateCall(@CurrentMobileAccount() a: AuthedMobileAccount, @Body() body: InitiateCallDto, @Req() req: Request) {
    return this.messaging.initiateCall(a, body.conversationId, clientIp(req));
  }

  @Post('calls/:id/accept')
  acceptCall(@CurrentMobileAccount() a: AuthedMobileAccount, @Param('id') id: string) {
    return this.messaging.acceptCall(a, id);
  }

  @Post('calls/:id/reject')
  rejectCall(@CurrentMobileAccount() a: AuthedMobileAccount, @Param('id') id: string) {
    return this.messaging.rejectCall(a, id);
  }

  @Post('calls/:id/end')
  endCall(@CurrentMobileAccount() a: AuthedMobileAccount, @Param('id') id: string, @Body() body: EndCallDto) {
    return this.messaging.endCall(a, id, body?.reason);
  }
}

/**
 * Participant-authenticated private attachment stream.
 * Accepts either Authorization Bearer mobile JWT OR short-lived HMAC-signed `?token=`
 * (needed so native <Image source> and audio players can stream byte-ranges safely).
 */
@ApiTags('Mobile Messaging Attachments')
@Public()
@Controller('mobile/messaging')
export class MobileAttachmentDownloadController {
  constructor(
    private readonly messaging: MessagingService,
    private readonly tokens: MobileTokenService,
    private readonly prisma: PrismaService,
  ) {}

  @Get('conversations/:id/attachments/:attachmentId')
  async downloadAttachment(
    @Param('id') conversationId: string,
    @Param('attachmentId') attachmentId: string,
    @Query('token') signedToken: string | undefined,
    @Headers('authorization') authHeader: string | undefined,
    @Headers('range') rangeHeader: string | undefined,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    let accountId: string | null = null;

    if (authHeader && authHeader.startsWith('Bearer ')) {
      const payload = this.tokens.verify<{ sub: string }>(authHeader.slice(7).trim(), 'mobile_access');
      accountId = payload.sub;
    } else if (signedToken) {
      const decoded = this.messaging.verifySignedAttachmentToken(signedToken);
      if (!decoded || decoded.aid !== attachmentId || decoded.cid !== conversationId) {
        throw new ForbiddenException('Invalid or expired attachment token');
      }
      accountId = decoded.uid;
    } else {
      throw new UnauthorizedException('Authentication required to access attachment');
    }

    const account = await this.prisma.mobileAccount.findUnique({
      where: { id: accountId },
      select: { id: true, status: true },
    });
    if (!account || account.status === 'SUSPENDED') {
      throw new ForbiddenException('Account does not have access to this attachment');
    }

    const file = await this.messaging.resolveAttachmentDownload(
      conversationId,
      attachmentId,
      account.id,
      rangeHeader,
      clientIp(req),
    );

    const safeFileName = String(file.fileName || 'attachment')
      .replace(/[\r\n"\\]/g, '')
      .replace(/[^a-zA-Z0-9._ -]/g, '_')
      .slice(0, 120) || 'attachment';

    res.status(file.statusCode);
    res.setHeader('Content-Type', file.contentType);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Accept-Ranges', file.acceptRanges);
    res.setHeader('Cache-Control', 'private, max-age=300');
    res.setHeader('Content-Disposition', `inline; filename="${safeFileName}"`);
    if (file.contentLength != null) res.setHeader('Content-Length', String(file.contentLength));
    if (file.contentRange) res.setHeader('Content-Range', file.contentRange);
    file.stream.pipe(res);
  }
}
