import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  NotFoundException,
  OnModuleDestroy,
} from '@nestjs/common';
import { CallStatus, MessageAttachment, MessageKind, Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { AuthedMobileAccount, mobileAccountInclude } from '../common/mobile-auth.guard';
import { AttachmentStorageService } from './attachment-storage.service';
import { IceServerService } from './ice-server.service';
import { MessagingPermissionService, ParticipantSummary } from './messaging-permission.service';
import {
  CreateConversationDto,
  ListMessagesQueryDto,
  RegisterPushTokenDto,
  SendMessageDto,
  UpdateMessagingPrefsDto,
} from './messaging.dto';
import { PushNotificationService } from './push-notification.service';

class SlidingRateLimiter {
  private hits = new Map<string, number[]>();
  constructor(
    private readonly max: number,
    private readonly windowMs: number,
  ) {}
  check(key: string) {
    const now = Date.now();
    const valid = (this.hits.get(key) || []).filter((t) => now - t < this.windowMs);
    if (valid.length >= this.max) {
      throw new HttpException('Rate limit reached. Please slow down and try again shortly.', HttpStatus.TOO_MANY_REQUESTS);
    }
    valid.push(now);
    this.hits.set(key, valid);
    if (this.hits.size > 25_000) this.hits.clear();
  }
}

export interface GatewayBroadcaster {
  emitToAccount: (accountId: string, event: string, payload: unknown) => void;
}

const RING_TIMEOUT_MS = 35_000;

@Injectable()
export class MessagingService implements OnModuleDestroy {
  private readonly msgLimiter = new SlidingRateLimiter(60, 60_000);
  private readonly uploadLimiter = new SlidingRateLimiter(20, 5 * 60_000);
  private readonly convoLimiter = new SlidingRateLimiter(20, 10 * 60_000);
  private readonly callLimiter = new SlidingRateLimiter(15, 10 * 60_000);

  private readonly onlineSockets = new Map<string, Set<string>>();
  private readonly ringTimers = new Map<string, NodeJS.Timeout>();
  private broadcaster: GatewayBroadcaster | null = null;

  constructor(
    private prisma: PrismaService,
    private permissions: MessagingPermissionService,
    private storage: AttachmentStorageService,
    private push: PushNotificationService,
    private ice: IceServerService,
  ) {}

  onModuleDestroy() {
    for (const timer of this.ringTimers.values()) clearTimeout(timer);
    this.ringTimers.clear();
  }

  registerBroadcaster(broadcaster: GatewayBroadcaster) {
    this.broadcaster = broadcaster;
  }

  /** Safely emit a real-time socket event to a single connected mobile account. */
  emitToAccount(accountId: string, event: string, payload: unknown) {
    try {
      this.broadcaster?.emitToAccount(accountId, event, payload);
    } catch {
      // Never allow transient socket errors to fail HTTP requests
    }
  }

  // ── Presence ────────────────────────────────────────────────────────────────

  isOnline(accountId: string): boolean {
    return (this.onlineSockets.get(accountId)?.size ?? 0) > 0;
  }

  async markSocketConnected(accountId: string, socketId: string): Promise<string[]> {
    const set = this.onlineSockets.get(accountId) ?? new Set<string>();
    const becameOnline = set.size === 0;
    set.add(socketId);
    this.onlineSockets.set(accountId, set);

    // Mark undelivered incoming messages as DELIVERED when user reconnects
    const participations = await this.prisma.conversationParticipant.findMany({
      where: { accountId },
      select: { conversationId: true },
    });
    const convIds = participations.map((p) => p.conversationId);
    if (convIds.length) {
      const now = new Date();
      await this.prisma.message.updateMany({
        where: { conversationId: { in: convIds }, senderAccountId: { not: accountId }, status: 'SENT' },
        data: { status: 'DELIVERED', deliveredAt: now },
      });
    }

    if (becameOnline) {
      await this.broadcastPresence(accountId, true);
    }
    return convIds;
  }

  async markSocketDisconnected(accountId: string, socketId: string) {
    const set = this.onlineSockets.get(accountId);
    if (!set) return;
    set.delete(socketId);
    if (set.size === 0) {
      this.onlineSockets.delete(accountId);
      await this.broadcastPresence(accountId, false);
    }
  }

  private async broadcastPresence(accountId: string, online: boolean) {
    if (!this.broadcaster) return;
    try {
      const acc = await this.prisma.mobileAccount.findUnique({
        where: { id: accountId },
        select: { dashboardPrefs: true },
      });
      const prefs = (acc?.dashboardPrefs as Record<string, any> | null) || {};
      const visibleOnline = prefs.showOnlineStatus === false ? false : online;

      const myConvos = await this.prisma.conversationParticipant.findMany({
        where: { accountId },
        select: { conversationId: true },
      });
      if (!myConvos.length) return;
      const peerParts = await this.prisma.conversationParticipant.findMany({
        where: {
          conversationId: { in: myConvos.map((c) => c.conversationId) },
          accountId: { not: accountId },
        },
        select: { accountId: true },
        distinct: ['accountId'],
      });
      for (const p of peerParts) {
        this.broadcaster.emitToAccount(p.accountId, 'presence:update', { accountId, online: visibleOnline });
      }
    } catch {
      // Transient NeonDB pooler disconnect on WebSocket lifecycle must not crash the API server
    }
  }

  // ── Serialization helpers ──────────────────────────────────────────────────

  private serializeAttachment(att: MessageAttachment | null | undefined, viewerAccountId: string) {
    if (!att) return null;
    const token = this.storage.signDownloadToken(att.id, att.conversationId, viewerAccountId);
    return {
      id: att.id,
      kind: att.kind,
      mimeType: att.mimeType,
      fileName: att.fileName,
      sizeBytes: att.sizeBytes,
      durationMs: att.durationMs,
      downloadUrl: `/api/mobile/messaging/conversations/${att.conversationId}/attachments/${att.id}?token=${encodeURIComponent(token)}`,
      createdAt: att.createdAt.toISOString(),
    };
  }

  private serializeMessage(msg: any, viewerAccountId: string) {
    return {
      id: msg.id,
      conversationId: msg.conversationId,
      senderAccountId: msg.senderAccountId,
      clientId: msg.clientId,
      kind: msg.kind,
      body: msg.body,
      metadata: msg.metadata ?? null,
      status: msg.status,
      deliveredAt: msg.deliveredAt ? new Date(msg.deliveredAt).toISOString() : null,
      readAt: msg.readAt ? new Date(msg.readAt).toISOString() : null,
      createdAt: new Date(msg.createdAt).toISOString(),
      attachment: this.serializeAttachment(msg.attachment, viewerAccountId),
    };
  }

  private serializeConversation(conv: any, viewerAccountId: string, unreadCount: number) {
    const otherPart = conv.participants.find((p: any) => p.accountId !== viewerAccountId) || conv.participants[0];
    const other: ParticipantSummary = this.permissions.formatParticipantSummary(
      otherPart.account,
      this.isOnline(otherPart.accountId),
    );
    return {
      id: conv.id,
      type: conv.type,
      title: conv.title,
      farmId: conv.farmId,
      farm: conv.farm
        ? {
            id: conv.farm.id,
            name: conv.farm.name,
            commodity: conv.farm.commodity,
            status: conv.farm.status,
          }
        : null,
      otherParticipant: other,
      lastMessageAt: conv.lastMessageAt.toISOString(),
      lastMessagePreview: conv.lastMessagePreview,
      lastMessageKind: conv.lastMessageKind,
      lastMessageSenderId: conv.lastMessageSenderId,
      unreadCount,
      createdAt: conv.createdAt.toISOString(),
    };
  }

  private async buildDirectKey(
    type: string,
    accA: string,
    accB: string,
    farmId?: string | null,
  ): Promise<string> {
    const sorted = [accA, accB].sort().join(':');
    return farmId ? `${type}:${sorted}:${farmId}` : `${type}:${sorted}`;
  }

  // ── Contacts & Conversations ───────────────────────────────────────────────

  async eligibleContacts(account: AuthedMobileAccount, search?: string) {
    return this.permissions.getEligibleContacts(account, (id) => this.isOnline(id), search);
  }

  async getPublicProfile(account: AuthedMobileAccount, entityType: string, entityId: string, ip?: string) {
    return this.permissions.getSafePublicProfile(account, entityType, entityId, (id) => this.isOnline(id), ip);
  }

  emitNotificationToAccount(accountId: string, notification: unknown) {
    this.broadcaster?.emitToAccount(accountId, 'notification:new', notification);
  }

  async listConversations(account: AuthedMobileAccount, search?: string) {
    const participations = await this.prisma.conversationParticipant.findMany({
      where: { accountId: account.id },
      include: {
        conversation: {
          include: {
            farm: { select: { id: true, name: true, commodity: true, status: true } },
            participants: { include: { account: { include: mobileAccountInclude } } },
          },
        },
      },
      orderBy: { conversation: { lastMessageAt: 'desc' } },
      take: 100,
    });

    const unreadCounts = await Promise.all(
      participations.map((p) =>
        this.prisma.message.count({
          where: {
            conversationId: p.conversationId,
            senderAccountId: { not: account.id },
            ...(p.lastReadAt ? { createdAt: { gt: p.lastReadAt } } : {}),
          },
        }),
      ),
    );

    let items = participations.map((p, idx) => this.serializeConversation(p.conversation, account.id, unreadCounts[idx]));
    const q = search?.trim().toLowerCase();
    if (q) {
      items = items.filter(
        (c) =>
          c.otherParticipant.displayName.toLowerCase().includes(q) ||
          c.otherParticipant.subtitle.toLowerCase().includes(q) ||
          (c.otherParticipant.badge || '').toLowerCase().includes(q) ||
          (c.farm?.name || '').toLowerCase().includes(q) ||
          (c.lastMessagePreview || '').toLowerCase().includes(q),
      );
    }

    return { items };
  }

  async createOrGetConversation(account: AuthedMobileAccount, dto: CreateConversationDto, ip?: string) {
    this.convoLimiter.check(account.id);
    const { target, conversationType, farmId } = await this.permissions.authorizeConversationCreation(account, dto, ip);
    const directKey = await this.buildDirectKey(conversationType, account.id, target.id, farmId);

    const includeSpec = {
      farm: { select: { id: true, name: true, commodity: true, status: true } },
      participants: { include: { account: { include: mobileAccountInclude } } },
    };

    let conv = await this.prisma.conversation.findUnique({ where: { directKey }, include: includeSpec });
    let createdNew = false;

    if (!conv) {
      try {
        conv = await this.prisma.conversation.create({
          data: {
            type: conversationType,
            directKey,
            farmId,
            createdById: account.id,
            auditMetadata: {
              initiatorRole: account.role,
              targetRole: target.role,
              ...(farmId ? { farmId } : {}),
            },
            participants: {
              create: [
                { accountId: account.id, role: account.role },
                { accountId: target.id, role: target.role },
              ],
            },
          },
          include: includeSpec,
        });
        createdNew = true;
      } catch (err: any) {
        if (err?.code === 'P2002') {
          conv = await this.prisma.conversation.findUniqueOrThrow({ where: { directKey }, include: includeSpec });
        } else {
          throw err;
        }
      }
    }

    if (createdNew) {
      await this.permissions.writeAudit(account.id, 'CONVERSATION_CREATED', {
        conversationId: conv.id,
        targetAccountId: target.id,
        metadata: { type: conversationType, farmId },
        ipAddress: ip,
      });
    }

    if (dto.initialMessage?.trim()) {
      await this.sendMessage(
        account,
        conv.id,
        { kind: 'TEXT', body: dto.initialMessage.trim(), clientId: `init-${Date.now()}` },
        ip,
      );
      conv = await this.prisma.conversation.findUniqueOrThrow({ where: { id: conv.id }, include: includeSpec });
    }

    const myPart = conv.participants.find((p) => p.accountId === account.id);
    const unread = await this.prisma.message.count({
      where: {
        conversationId: conv.id,
        senderAccountId: { not: account.id },
        ...(myPart?.lastReadAt ? { createdAt: { gt: myPart.lastReadAt } } : {}),
      },
    });

    return { conversation: this.serializeConversation(conv, account.id, unread), created: createdNew };
  }

  async getConversation(account: AuthedMobileAccount, conversationId: string, ip?: string) {
    const part = await this.permissions.assertParticipant(account.id, conversationId, ip);
    const unread = await this.prisma.message.count({
      where: {
        conversationId,
        senderAccountId: { not: account.id },
        ...(part.lastReadAt ? { createdAt: { gt: part.lastReadAt } } : {}),
      },
    });
    return this.serializeConversation(part.conversation, account.id, unread);
  }

  // ── Messages (Cursor Pagination + Idempotency + Catch-up) ──────────────────

  async getMessages(account: AuthedMobileAccount, conversationId: string, query: ListMessagesQueryDto, ip?: string) {
    await this.permissions.assertParticipant(account.id, conversationId, ip);
    const limit = Math.min(100, Math.max(1, Number(query.limit) || 30));

    if (query.after) {
      const afterDate = new Date(query.after);
      if (Number.isNaN(afterDate.getTime())) {
        throw new BadRequestException('Invalid after timestamp');
      }
      const rows = await this.prisma.message.findMany({
        where: { conversationId, createdAt: { gt: afterDate } },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take: limit,
        include: { attachment: true },
      });
      return {
        items: rows.map((m) => this.serializeMessage(m, account.id)),
        nextCursor: null,
        hasMore: false,
      };
    }

    let cursorFilter: Prisma.MessageWhereInput = {};
    if (query.cursor) {
      const sep = query.cursor.lastIndexOf('|');
      const iso = sep > 0 ? query.cursor.slice(0, sep) : query.cursor;
      const cid = sep > 0 ? query.cursor.slice(sep + 1) : '';
      const cDate = new Date(iso);
      if (Number.isNaN(cDate.getTime())) {
        throw new BadRequestException('Invalid pagination cursor');
      }
      cursorFilter = cid
        ? { OR: [{ createdAt: { lt: cDate } }, { createdAt: cDate, id: { lt: cid } }] }
        : { createdAt: { lt: cDate } };
    }

    const rows = await this.prisma.message.findMany({
      where: { conversationId, ...cursorFilter },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      include: { attachment: true },
    });

    const hasMore = rows.length > limit;
    const slice = hasMore ? rows.slice(0, limit) : rows;
    const last = slice[slice.length - 1];
    const nextCursor = hasMore && last ? `${last.createdAt.toISOString()}|${last.id}` : null;

    return {
      items: slice.map((m) => this.serializeMessage(m, account.id)),
      nextCursor,
      hasMore,
    };
  }

  async uploadAttachment(
    account: AuthedMobileAccount,
    conversationId: string,
    file: Express.Multer.File,
    opts?: { kindHint?: string; durationMs?: number },
    ip?: string,
  ) {
    this.uploadLimiter.check(account.id);
    await this.permissions.assertParticipant(account.id, conversationId, ip);

    const { kind, safeName, ext, mimeType } = this.storage.resolveKindAndValidate(file, opts?.kindHint);
    const { storageDriver, storageKey } = await this.storage.storePrivateAttachment(
      conversationId,
      file,
      ext,
      mimeType,
    );

    const durationMs =
      opts?.durationMs != null && Number.isFinite(opts.durationMs) && opts.durationMs >= 0
        ? Math.min(600_000, Math.round(opts.durationMs))
        : null;

    const attachment = await this.prisma.messageAttachment.create({
      data: {
        conversationId,
        uploaderAccountId: account.id,
        kind,
        storageDriver,
        storageKey,
        mimeType,
        fileName: safeName,
        sizeBytes: file.size,
        durationMs,
      },
    });

    await this.permissions.writeAudit(account.id, 'ATTACHMENT_UPLOADED', {
      conversationId,
      metadata: { attachmentId: attachment.id, kind, mimeType, sizeBytes: file.size },
      ipAddress: ip,
    });

    return this.serializeAttachment(attachment, account.id)!;
  }

  async sendMessage(account: AuthedMobileAccount, conversationId: string, dto: SendMessageDto, ip?: string) {
    this.msgLimiter.check(account.id);
    const part = await this.permissions.assertParticipant(account.id, conversationId, ip);

    const cleanClientId = dto.clientId?.trim() || null;
    if (cleanClientId) {
      const existing = await this.prisma.message.findFirst({
        where: { conversationId, senderAccountId: account.id, clientId: cleanClientId },
        include: { attachment: true },
      });
      if (existing) {
        return { message: this.serializeMessage(existing, account.id), deduplicated: true };
      }
    }

    let attachment: MessageAttachment | null = null;
    if (dto.attachmentId) {
      attachment = await this.prisma.messageAttachment.findUnique({
        where: { id: dto.attachmentId },
        include: { message: { select: { id: true } } },
      }) as any;
      if (!attachment) throw new NotFoundException('Attachment not found');
      if (attachment.conversationId !== conversationId || attachment.uploaderAccountId !== account.id) {
        await this.permissions.writeAudit(account.id, 'PERMISSION_DENIED', {
          conversationId,
          metadata: { reason: 'attachment_ownership_mismatch', attachmentId: dto.attachmentId },
          ipAddress: ip,
        });
        throw new ForbiddenException('You cannot attach this file to the conversation');
      }
      if ((attachment as any).message) {
        throw new BadRequestException('This attachment was already sent in another message');
      }
    }

    let body = dto.body?.trim() || null;
    let metadata: Prisma.InputJsonValue | undefined;
    let kind: MessageKind;

    if (dto.kind === 'CONTACT_CARD' || dto.sharedContact) {
      if (!dto.sharedContact) {
        throw new BadRequestException('Select a valid contact to share');
      }
      const contactSnapshot = await this.permissions.resolveContactCardSnapshot(
        account,
        dto.sharedContact.entityType,
        dto.sharedContact.entityId,
        (id) => this.isOnline(id),
        ip,
      );
      kind = 'CONTACT_CARD';
      body = body || `Shared contact: ${contactSnapshot.displayName}`;
      metadata = { contact: contactSnapshot } as unknown as Prisma.InputJsonValue;
    } else {
      if (!body && !attachment) {
        throw new BadRequestException('Enter a message or attach a file before sending');
      }
      kind = attachment ? attachment.kind : ((dto.kind as MessageKind) || 'TEXT');
    }

    const preview =
      kind === 'VOICE_NOTE'
        ? 'Voice note'
        : kind === 'CONTACT_CARD'
          ? `Contact: ${(metadata as any)?.contact?.displayName || body || 'Shared Contact'}`
          : kind === 'IMAGE'
            ? body || 'Photo'
            : kind === 'DOCUMENT'
              ? attachment?.fileName || 'Document'
              : (body || '').slice(0, 120);

    const otherPart = part.conversation.participants.find((p) => p.accountId !== account.id);
    const peerOnline = otherPart ? this.isOnline(otherPart.accountId) : false;
    const now = new Date();

    let created: any;
    try {
      created = await this.prisma.$transaction(async (tx) => {
        const msg = await tx.message.create({
          data: {
            conversationId,
            senderAccountId: account.id,
            clientId: cleanClientId,
            kind,
            body,
            attachmentId: attachment?.id ?? null,
            metadata,
            status: peerOnline ? 'DELIVERED' : 'SENT',
            deliveredAt: peerOnline ? now : null,
          },
          include: { attachment: true },
        });
        await tx.conversation.update({
          where: { id: conversationId },
          data: {
            lastMessageAt: msg.createdAt,
            lastMessagePreview: preview,
            lastMessageKind: kind,
            lastMessageSenderId: account.id,
          },
        });
        await tx.conversationParticipant.update({
          where: { conversationId_accountId: { conversationId, accountId: account.id } },
          data: { lastReadAt: msg.createdAt, lastDeliveredAt: msg.createdAt },
        });
        return msg;
      });
    } catch (err: any) {
      if (err?.code === 'P2002' && cleanClientId) {
        const existing = await this.prisma.message.findFirstOrThrow({
          where: { conversationId, senderAccountId: account.id, clientId: cleanClientId },
          include: { attachment: true },
        });
        return { message: this.serializeMessage(existing, account.id), deduplicated: true };
      }
      throw err;
    }

    await this.permissions.writeAudit(account.id, 'MESSAGE_SENT', {
      conversationId,
      targetAccountId: otherPart?.accountId,
      metadata: { messageId: created.id, kind, hasAttachment: !!attachment },
      ipAddress: ip,
    });

    for (const participant of part.conversation.participants) {
      this.broadcaster?.emitToAccount(
        participant.accountId,
        'message:new',
        this.serializeMessage(created, participant.accountId),
      );
    }

    if (otherPart) {
      const senderSummary = this.permissions.formatParticipantSummary(account, true);
      void this.push.notifyAccount(otherPart.accountId, {
        title: senderSummary.displayName,
        body: preview,
        channelId: 'nfsg_messages',
        data: {
          type: 'CHAT_MESSAGE',
          conversationId,
          messageId: created.id,
          deepLink: `nfsg://chat/${conversationId}`,
        },
      });
    }

    return { message: this.serializeMessage(created, account.id), deduplicated: false };
  }

  /** Sends a structured farm-mapping review card from a Ward Agent to an LGA Coordinator's chatbox. */
  async sendFarmReviewCardMessage(
    senderAccount: AuthedMobileAccount,
    targetAccountId: string,
    body: string,
    metadata: Record<string, any>,
    farmId?: string,
  ) {
    const directKey = [senderAccount.id, targetAccountId].sort().join(':');
    let conversation = await this.prisma.conversation.findUnique({
      where: { directKey },
      include: { participants: true },
    });
    if (!conversation) {
      conversation = await this.prisma.conversation.create({
        data: {
          type: 'AGENT_COORDINATOR',
          directKey,
          farmId: farmId ?? null,
          createdById: senderAccount.id,
          participants: {
            create: [
              { accountId: senderAccount.id, role: senderAccount.role },
              { accountId: targetAccountId, role: 'LGA_COORDINATOR' },
            ],
          },
        },
        include: { participants: true },
      });
    }

    const preview = body.slice(0, 120);
    const peerOnline = this.isOnline(targetAccountId);
    const now = new Date();

    const created = await this.prisma.$transaction(async (tx) => {
      const msg = await tx.message.create({
        data: {
          conversationId: conversation!.id,
          senderAccountId: senderAccount.id,
          kind: 'TEXT',
          body,
          metadata: metadata as Prisma.InputJsonValue,
          status: peerOnline ? 'DELIVERED' : 'SENT',
          deliveredAt: peerOnline ? now : null,
        },
        include: { attachment: true },
      });
      await tx.conversation.update({
        where: { id: conversation!.id },
        data: {
          lastMessageAt: msg.createdAt,
          lastMessagePreview: preview,
          lastMessageKind: 'TEXT',
          lastMessageSenderId: senderAccount.id,
        },
      });
      await tx.conversationParticipant.updateMany({
        where: { conversationId: conversation!.id, accountId: senderAccount.id },
        data: { lastReadAt: msg.createdAt, lastDeliveredAt: msg.createdAt },
      });
      return msg;
    });

    for (const participant of conversation.participants) {
      this.broadcaster?.emitToAccount(
        participant.accountId,
        'message:new',
        this.serializeMessage(created, participant.accountId),
      );
    }

    const senderSummary = this.permissions.formatParticipantSummary(senderAccount, true);
    void this.push.notifyAccount(targetAccountId, {
      title: `${senderSummary.displayName} — Farm Mapping`,
      body: preview,
      channelId: 'nfsg_messages',
      data: {
        type: 'CHAT_MESSAGE',
        conversationId: conversation.id,
        messageId: created.id,
        deepLink: `nfsg://chat/${conversation.id}`,
      },
    });

    return { conversationId: conversation.id, message: this.serializeMessage(created, senderAccount.id) };
  }

  /** Updates any FARM_MAPPING_REVIEW chat cards when an LGA Coordinator or Admin approves/rejects. */
  async updateFarmReviewCardStatus(
    farmId: string,
    measurementId: string | null | undefined,
    status: 'VERIFIED' | 'REJECTED',
    reviewedByName: string,
    reviewNote?: string | null,
  ) {
    const candidates = await this.prisma.message.findMany({
      where: {
        metadata: {
          path: ['type'],
          equals: 'FARM_MAPPING_REVIEW',
        },
      },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
    for (const msg of candidates) {
      const meta = (msg.metadata as Record<string, any>) || {};
      const matches = (measurementId && meta.measurementId === measurementId) || meta.farmId === farmId;
      if (!matches) continue;
      await this.prisma.message.update({
        where: { id: msg.id },
        data: {
          metadata: {
            ...meta,
            status,
            reviewedByName,
            reviewedAt: new Date().toISOString(),
            ...(reviewNote ? { reviewNote } : {}),
          } as Prisma.InputJsonValue,
        },
      });
    }
  }

  async markDelivered(account: AuthedMobileAccount, conversationId: string, ip?: string) {
    const part = await this.permissions.assertParticipant(account.id, conversationId, ip);
    const now = new Date();
    const res = await this.prisma.message.updateMany({
      where: { conversationId, senderAccountId: { not: account.id }, status: 'SENT' },
      data: { status: 'DELIVERED', deliveredAt: now },
    });
    await this.prisma.conversationParticipant.update({
      where: { conversationId_accountId: { conversationId, accountId: account.id } },
      data: { lastDeliveredAt: now },
    });
    if (res.count > 0) {
      for (const p of part.conversation.participants) {
        if (p.accountId !== account.id) {
          this.broadcaster?.emitToAccount(p.accountId, 'conversation:delivered', {
            conversationId,
            byAccountId: account.id,
            at: now.toISOString(),
          });
        }
      }
    }
    return { updated: res.count };
  }

  async markRead(account: AuthedMobileAccount, conversationId: string, ip?: string) {
    const part = await this.permissions.assertParticipant(account.id, conversationId, ip);
    const now = new Date();
    const res = await this.prisma.message.updateMany({
      where: { conversationId, senderAccountId: { not: account.id }, status: { in: ['SENT', 'DELIVERED'] } },
      data: { status: 'READ', deliveredAt: now, readAt: now },
    });
    await this.prisma.conversationParticipant.update({
      where: { conversationId_accountId: { conversationId, accountId: account.id } },
      data: { lastDeliveredAt: now, lastReadAt: now },
    });
    for (const p of part.conversation.participants) {
      if (p.accountId !== account.id) {
        this.broadcaster?.emitToAccount(p.accountId, 'conversation:read', {
          conversationId,
          byAccountId: account.id,
          at: now.toISOString(),
        });
      }
    }
    return { updated: res.count };
  }

  async unreadSummary(account: AuthedMobileAccount) {
    const prefs = (account.dashboardPrefs as Record<string, any> | null) || {};
    const missedCallsSince =
      typeof prefs.missedCallsSeenAt === 'number' && Number.isFinite(prefs.missedCallsSeenAt) && prefs.missedCallsSeenAt > 0
        ? new Date(prefs.missedCallsSeenAt)
        : new Date(Date.now() - 7 * 86400_000);
    const newsSince =
      typeof prefs.newsSeenAt === 'number' && Number.isFinite(prefs.newsSeenAt) && prefs.newsSeenAt > 0
        ? new Date(prefs.newsSeenAt)
        : new Date(Date.now() - 14 * 86400_000);
    const insightsSince =
      typeof prefs.insightsSeenAt === 'number' && Number.isFinite(prefs.insightsSeenAt) && prefs.insightsSeenAt > 0
        ? new Date(prefs.insightsSeenAt)
        : new Date(Date.now() - 14 * 86400_000);

    const [parts, missedCalls, unreadNotifications, unreadNews, unreadInsights] = await Promise.all([
      this.prisma.conversationParticipant.findMany({
        where: { accountId: account.id },
        select: { conversationId: true, lastReadAt: true },
      }),
      this.prisma.callSession.count({
        where: {
          calleeAccountId: account.id,
          status: { in: ['MISSED', 'CANCELLED'] },
          startedAt: { gt: missedCallsSince },
        },
      }),
      this.prisma.mobileNotification.count({
        where: { accountId: account.id, readAt: null },
      }),
      this.prisma.announcement.count({
        where: { isPublished: true, publishedAt: { gt: newsSince } },
      }),
      this.prisma.opportunity.count({
        where: {
          isActive: true,
          createdAt: { gt: insightsSince },
          OR: [{ deadline: null }, { deadline: { gte: new Date() } }],
        },
      }),
    ]);

    const perConvo = await Promise.all(
      parts.map((p) =>
        this.prisma.message.count({
          where: {
            conversationId: p.conversationId,
            senderAccountId: { not: account.id },
            ...(p.lastReadAt ? { createdAt: { gt: p.lastReadAt } } : {}),
          },
        }),
      ),
    );
    const unreadMessages = perConvo.reduce((s, n) => s + n, 0);
    return {
      unreadMessages,
      missedCalls,
      unreadNotifications,
      unreadNews,
      unreadInsights,
      total: unreadMessages + missedCalls + unreadNotifications,
    };
  }

  async syncCatchup(account: AuthedMobileAccount, sinceIso: string) {
    const sinceDate = new Date(sinceIso);
    if (Number.isNaN(sinceDate.getTime())) {
      return { messages: [] };
    }
    const parts = await this.prisma.conversationParticipant.findMany({
      where: { accountId: account.id },
      select: { conversationId: true },
    });
    if (!parts.length) return { messages: [] };
    const rows = await this.prisma.message.findMany({
      where: {
        conversationId: { in: parts.map((p) => p.conversationId) },
        createdAt: { gt: sinceDate },
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: 200,
      include: { attachment: true },
    });
    return {
      messages: rows.map((m) => this.serializeMessage(m, account.id)),
    };
  }

  async resolveAttachmentDownload(
    conversationId: string,
    attachmentId: string,
    requesterAccountId: string,
    rangeHeader?: string,
    ip?: string,
  ) {
    await this.permissions.assertParticipant(requesterAccountId, conversationId, ip);
    const attachment = await this.prisma.messageAttachment.findUnique({ where: { id: attachmentId } });
    if (!attachment || attachment.conversationId !== conversationId) {
      throw new NotFoundException('Attachment not found in this conversation');
    }
    await this.permissions.writeAudit(requesterAccountId, 'ATTACHMENT_DOWNLOADED', {
      conversationId,
      metadata: { attachmentId },
      ipAddress: ip,
    });
    return this.storage.openDownloadStream(attachment, rangeHeader);
  }

  verifySignedAttachmentToken(token: string) {
    return this.storage.verifyDownloadToken(token);
  }

  // ── Voice Calling & WebRTC Signaling ───────────────────────────────────────

  async getIceServers() {
    return this.ice.getIceServers();
  }

  private async appendCallEventMessage(
    conversationId: string,
    senderAccountId: string,
    label: string,
    metadata: Record<string, any>,
  ) {
    const conv = await this.prisma.conversation.findUnique({
      where: { id: conversationId },
      include: { participants: { select: { accountId: true } } },
    });
    if (!conv) return null;

    const msg = await this.prisma.$transaction(async (tx) => {
      const created = await tx.message.create({
        data: {
          conversationId,
          senderAccountId,
          kind: 'CALL_EVENT',
          body: label,
          metadata,
          status: 'SENT',
        },
        include: { attachment: true },
      });
      await tx.conversation.update({
        where: { id: conversationId },
        data: {
          lastMessageAt: created.createdAt,
          lastMessagePreview: label,
          lastMessageKind: 'CALL_EVENT',
          lastMessageSenderId: senderAccountId,
        },
      });
      return created;
    });

    for (const p of conv.participants) {
      this.broadcaster?.emitToAccount(p.accountId, 'message:new', this.serializeMessage(msg, p.accountId));
    }
    return msg;
  }

  async initiateCall(account: AuthedMobileAccount, conversationId: string, ip?: string) {
    this.callLimiter.check(account.id);
    const part = await this.permissions.assertParticipant(account.id, conversationId, ip);
    const peerPart = part.conversation.participants.find((p) => p.accountId !== account.id);
    if (!peerPart) throw new BadRequestException('No recipient found in conversation');

    const call = await this.prisma.callSession.create({
      data: {
        conversationId,
        callerAccountId: account.id,
        calleeAccountId: peerPart.accountId,
        status: 'RINGING',
        mediaMode: 'WEBRTC_AUDIO',
        auditMetadata: {
          callerRole: account.role,
          calleeRole: peerPart.role,
          ip: ip?.slice(0, 64) ?? null,
        },
      },
    });

    await this.permissions.writeAudit(account.id, 'CALL_INITIATED', {
      conversationId,
      targetAccountId: peerPart.accountId,
      metadata: { callId: call.id },
      ipAddress: ip,
    });

    const callerSummary = this.permissions.formatParticipantSummary(account, true);
    const calleeSummary = this.permissions.formatParticipantSummary(
      peerPart.account,
      this.isOnline(peerPart.accountId),
    );

    const timer = setTimeout(() => {
      void this.handleMissedTimeout(call.id);
    }, RING_TIMEOUT_MS);
    timer.unref?.();
    this.ringTimers.set(call.id, timer);

    this.broadcaster?.emitToAccount(peerPart.accountId, 'call:incoming', {
      callId: call.id,
      conversationId,
      caller: callerSummary,
      startedAt: call.startedAt.toISOString(),
    });

    void this.push.notifyAccount(peerPart.accountId, {
      title: `Incoming voice call from ${callerSummary.displayName}`,
      body: 'Tap to answer or open conversation',
      channelId: 'nfsg_calls',
      highPriority: true,
      data: {
        type: 'INCOMING_CALL',
        callId: call.id,
        conversationId,
        deepLink: `nfsg://chat/${conversationId}?callId=${call.id}`,
      },
    });

    return {
      call: {
        id: call.id,
        conversationId,
        status: call.status,
        caller: callerSummary,
        callee: calleeSummary,
        startedAt: call.startedAt.toISOString(),
      },
    };
  }

  private clearRingTimer(callId: string) {
    const t = this.ringTimers.get(callId);
    if (t) {
      clearTimeout(t);
      this.ringTimers.delete(callId);
    }
  }

  private async dispatchMissedCallNotification(call: {
    id: string;
    conversationId: string;
    callerAccountId: string;
    calleeAccountId: string;
  }) {
    const callerAcc = await this.prisma.mobileAccount.findUnique({
      where: { id: call.callerAccountId },
      include: mobileAccountInclude,
    });
    const callerSummary = callerAcc
      ? this.permissions.formatParticipantSummary(callerAcc, this.isOnline(callerAcc.id))
      : null;
    const callerName = callerSummary?.displayName || 'NFSG Member';

    const notif = await this.prisma.mobileNotification.create({
      data: {
        accountId: call.calleeAccountId,
        type: 'MISSED_CALL',
        title: `Missed call from ${callerName}`,
        body: 'Tap to open your call log or send a message back.',
        data: {
          callId: call.id,
          conversationId: call.conversationId,
          callerName,
        },
      },
    });

    this.broadcaster?.emitToAccount(call.calleeAccountId, 'notification:new', notif);
    void this.push.notifyAccount(call.calleeAccountId, {
      title: notif.title,
      body: notif.body,
      channelId: 'nfsg_calls',
      highPriority: true,
      data: {
        type: 'MISSED_CALL',
        callId: call.id,
        conversationId: call.conversationId,
        deepLink: `nfsg://chat/${call.conversationId}`,
      },
    });
    return callerSummary;
  }

  private async handleMissedTimeout(callId: string) {
    this.ringTimers.delete(callId);
    const call = await this.prisma.callSession.findUnique({ where: { id: callId } });
    if (!call || call.status !== 'RINGING') return;

    const now = new Date();
    const updated = await this.prisma.callSession.updateMany({
      where: { id: callId, status: 'RINGING' },
      data: { status: 'MISSED', endedAt: now, endReason: 'no_answer' },
    });
    if (updated.count !== 1) return;

    const callerSummary = await this.dispatchMissedCallNotification(call);

    this.broadcaster?.emitToAccount(call.callerAccountId, 'call:ended', {
      callId,
      conversationId: call.conversationId,
      status: 'MISSED',
      durationSec: 0,
      reason: 'no_answer',
    });
    this.broadcaster?.emitToAccount(call.calleeAccountId, 'call:ended', {
      callId,
      conversationId: call.conversationId,
      status: 'MISSED',
      durationSec: 0,
      reason: 'no_answer',
      caller: callerSummary,
    });

    await this.appendCallEventMessage(call.conversationId, call.callerAccountId, 'Missed voice call', {
      callId,
      status: 'MISSED',
      durationSec: 0,
    });
  }

  async acceptCall(account: AuthedMobileAccount, callId: string) {
    const call = await this.prisma.callSession.findUnique({ where: { id: callId } });
    if (!call) throw new NotFoundException('Call session not found');
    if (call.calleeAccountId !== account.id) {
      throw new ForbiddenException('Only the called recipient can accept this call');
    }
    if (call.status !== 'RINGING') {
      throw new BadRequestException(`Cannot accept call in ${call.status} state`);
    }

    this.clearRingTimer(callId);
    const answeredAt = new Date();
    const updated = await this.prisma.callSession.update({
      where: { id: callId },
      data: { status: 'ACTIVE', answeredAt },
    });

    const payload = {
      callId: updated.id,
      conversationId: updated.conversationId,
      status: updated.status,
      answeredAt: answeredAt.toISOString(),
    };
    this.broadcaster?.emitToAccount(updated.callerAccountId, 'call:accepted', payload);
    this.broadcaster?.emitToAccount(updated.calleeAccountId, 'call:accepted', payload);
    return { call: updated };
  }

  async rejectCall(account: AuthedMobileAccount, callId: string) {
    const call = await this.prisma.callSession.findUnique({ where: { id: callId } });
    if (!call) throw new NotFoundException('Call session not found');
    if (call.calleeAccountId !== account.id) {
      throw new ForbiddenException('Only the called recipient can reject this call');
    }
    if (call.status !== 'RINGING') {
      throw new BadRequestException(`Cannot reject call in ${call.status} state`);
    }

    this.clearRingTimer(callId);
    const endedAt = new Date();
    const updated = await this.prisma.callSession.update({
      where: { id: callId },
      data: { status: 'REJECTED', endedAt, endReason: 'declined' },
    });

    const payload = {
      callId: updated.id,
      conversationId: updated.conversationId,
      status: updated.status,
      durationSec: 0,
      reason: 'declined',
    };
    this.broadcaster?.emitToAccount(updated.callerAccountId, 'call:ended', payload);
    this.broadcaster?.emitToAccount(updated.calleeAccountId, 'call:ended', payload);

    await this.appendCallEventMessage(updated.conversationId, account.id, 'Declined voice call', {
      callId: updated.id,
      status: 'REJECTED',
      durationSec: 0,
    });
    return { call: updated };
  }

  async endCall(account: AuthedMobileAccount, callId: string, reason?: string) {
    const call = await this.prisma.callSession.findUnique({ where: { id: callId } });
    if (!call) throw new NotFoundException('Call session not found');
    if (call.callerAccountId !== account.id && call.calleeAccountId !== account.id) {
      throw new ForbiddenException('You are not a participant in this call');
    }
    if (['ENDED', 'REJECTED', 'MISSED', 'CANCELLED'].includes(call.status)) {
      return { call };
    }

    this.clearRingTimer(callId);
    const endedAt = new Date();
    const wasAnswered = call.status === 'ACTIVE' && !!call.answeredAt;
    const finalStatus: CallStatus = wasAnswered ? 'ENDED' : 'CANCELLED';
    const durationSec = wasAnswered
      ? Math.max(1, Math.round((endedAt.getTime() - call.answeredAt!.getTime()) / 1000))
      : 0;

    const updated = await this.prisma.callSession.update({
      where: { id: callId },
      data: { status: finalStatus, endedAt, durationSec, endReason: reason || 'hangup' },
    });

    const payload = {
      callId: updated.id,
      conversationId: updated.conversationId,
      status: updated.status,
      durationSec,
      reason: updated.endReason,
    };
    if (!wasAnswered && updated.callerAccountId === account.id) {
      const callerSummary = await this.dispatchMissedCallNotification(updated);
      this.broadcaster?.emitToAccount(updated.callerAccountId, 'call:ended', payload);
      this.broadcaster?.emitToAccount(updated.calleeAccountId, 'call:ended', {
        ...payload,
        caller: callerSummary,
      });
    } else {
      this.broadcaster?.emitToAccount(updated.callerAccountId, 'call:ended', payload);
      this.broadcaster?.emitToAccount(updated.calleeAccountId, 'call:ended', payload);
    }

    const label = wasAnswered
      ? `Voice call (${Math.floor(durationSec / 60)}:${String(durationSec % 60).padStart(2, '0')})`
      : 'Cancelled voice call';
    await this.appendCallEventMessage(updated.conversationId, account.id, label, {
      callId: updated.id,
      status: finalStatus,
      durationSec,
    });

    return { call: updated };
  }

  async assertCallPeer(accountId: string, callId: string): Promise<{ peerAccountId: string; conversationId: string }> {
    const call = await this.prisma.callSession.findUnique({ where: { id: callId } });
    if (!call) throw new NotFoundException('Call session not found');
    if (call.callerAccountId !== accountId && call.calleeAccountId !== accountId) {
      throw new ForbiddenException('Unauthorized call signaling target');
    }
    return {
      peerAccountId: call.callerAccountId === accountId ? call.calleeAccountId : call.callerAccountId,
      conversationId: call.conversationId,
    };
  }

  async listCallHistory(account: AuthedMobileAccount, limit = 40) {
    const rows = await this.prisma.callSession.findMany({
      where: { OR: [{ callerAccountId: account.id }, { calleeAccountId: account.id }] },
      orderBy: { startedAt: 'desc' },
      take: Math.min(100, Math.max(1, limit)),
      include: {
        caller: { include: mobileAccountInclude },
        callee: { include: mobileAccountInclude },
      },
    });

    return {
      items: rows.map((c) => {
        const outgoing = c.callerAccountId === account.id;
        const peerAcc = outgoing ? c.callee : c.caller;
        return {
          id: c.id,
          conversationId: c.conversationId,
          direction: outgoing ? 'OUTGOING' : 'INCOMING',
          status: c.status,
          durationSec: c.durationSec,
          startedAt: c.startedAt.toISOString(),
          answeredAt: c.answeredAt ? c.answeredAt.toISOString() : null,
          endedAt: c.endedAt ? c.endedAt.toISOString() : null,
          peer: this.permissions.formatParticipantSummary(peerAcc, this.isOnline(peerAcc.id)),
        };
      }),
    };
  }

  // ── Push Tokens & Preferences ──────────────────────────────────────────────

  registerPushToken(account: AuthedMobileAccount, dto: RegisterPushTokenDto) {
    return this.push.registerToken(account.id, dto);
  }

  unregisterPushToken(account: AuthedMobileAccount, token: string) {
    return this.push.unregisterToken(account.id, token);
  }

  async updatePreferences(account: AuthedMobileAccount, dto: UpdateMessagingPrefsDto) {
    const current = (account.dashboardPrefs as Record<string, any> | null) || {};
    const next = {
      ...current,
      ...(dto.messagingEnabled !== undefined ? { messagingEnabled: dto.messagingEnabled } : {}),
      ...(dto.showOnlineStatus !== undefined ? { showOnlineStatus: dto.showOnlineStatus } : {}),
    };
    const updated = await this.prisma.mobileAccount.update({
      where: { id: account.id },
      data: { dashboardPrefs: next },
      select: { dashboardPrefs: true },
    });
    return { dashboardPrefs: updated.dashboardPrefs };
  }
}
