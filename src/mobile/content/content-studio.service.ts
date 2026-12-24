import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { MessagingService } from '../messaging/messaging.service';
import { PushNotificationService } from '../messaging/push-notification.service';

export type ReminderFrequency =
  | 'NONE'
  | 'DAILY'
  | 'EVERY_3_DAYS'
  | 'WEEKLY'
  | 'BIWEEKLY'
  | 'MONTHLY'
  | 'CUSTOM';

export interface ContentBlock {
  id: string;
  type: 'paragraph' | 'heading' | 'subheading' | 'bullet' | 'callout' | 'quote' | 'image' | 'link' | 'divider';
  text?: string;
  url?: string;
  caption?: string;
  label?: string;
  description?: string;
  tone?: 'info' | 'tip' | 'warning';
  items?: string[];
  openInApp?: boolean;
}

export interface MediaAttachment {
  id?: string;
  url: string;
  type: 'image' | 'video' | 'pdf';
  caption?: string;
  name?: string;
}

export interface LinkAttachment {
  id?: string;
  label: string;
  url: string;
  description?: string;
  openInApp?: boolean;
}

const FREQUENCY_HOURS: Record<string, number | null> = {
  NONE: null,
  DAILY: 24,
  EVERY_3_DAYS: 72,
  WEEKLY: 168,
  BIWEEKLY: 336,
  MONTHLY: 720,
};

export function computeNextReminderAt(
  frequency?: string | null,
  intervalHours?: number | null,
  from: Date = new Date(),
  deadline?: Date | null,
): Date | null {
  const freq = (frequency || 'NONE').toUpperCase();
  if (freq === 'NONE') return null;
  const hours =
    freq === 'CUSTOM'
      ? Math.max(1, Math.min(24 * 90, Number(intervalHours) || 24))
      : FREQUENCY_HOURS[freq] ?? null;
  if (!hours) return null;
  const next = new Date(from.getTime() + hours * 3600_000);
  if (deadline && next > deadline) return null;
  return next;
}

export function extractPlainText(blocks?: unknown, fallback = ''): string {
  if (!Array.isArray(blocks) || blocks.length === 0) return fallback.trim();
  const lines: string[] = [];
  for (const raw of blocks) {
    if (!raw || typeof raw !== 'object') continue;
    const b = raw as ContentBlock;
    if (b.type === 'divider') {
      lines.push('---');
    } else if (b.type === 'bullet') {
      if (Array.isArray(b.items) && b.items.length) {
        b.items.filter(Boolean).forEach((item) => lines.push(`• ${item}`));
      } else if (b.text?.trim()) {
        lines.push(`• ${b.text.trim()}`);
      }
    } else if (b.type === 'image') {
      if (b.caption?.trim()) lines.push(`[Image: ${b.caption.trim()}]`);
    } else if (b.type === 'link') {
      const lbl = b.label?.trim() || b.url?.trim();
      if (lbl) lines.push(`${lbl}${b.url ? ` (${b.url})` : ''}`);
    } else if (b.text?.trim()) {
      lines.push(b.text.trim());
    }
  }
  const joined = lines.join('\n\n').trim();
  return joined || fallback.trim();
}

@Injectable()
export class ContentStudioService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ContentStudioService.name);
  private schedulerTimer: NodeJS.Timeout | null = null;
  private bootTimer: NodeJS.Timeout | null = null;
  private runningTick = false;

  constructor(
    private prisma: PrismaService,
    private push: PushNotificationService,
    private messaging: MessagingService,
  ) {}

  onModuleInit() {
    // Check for due opportunity/news reminders 30s after startup, then every 15 minutes
    this.bootTimer = setTimeout(() => {
      void this.processDueReminders();
    }, 30_000);
    this.schedulerTimer = setInterval(() => {
      void this.processDueReminders();
    }, 15 * 60_000);
  }

  onModuleDestroy() {
    if (this.bootTimer) clearTimeout(this.bootTimer);
    if (this.schedulerTimer) clearInterval(this.schedulerTimer);
  }

  // ── Audience Targeting & Broadcasting ──────────────────────────────────────

  private normalizeTargetRoles(raw?: unknown): string[] {
    const allowed = new Set([
      'FARMER',
      'WARD_AGENT',
      'LGA_COORDINATOR',
      'SUPPLIER',
      'DISTRIBUTOR',
      'AGRO_DEALER',
      'OFF_TAKER',
      'ALL',
    ]);
    if (!Array.isArray(raw)) return ['FARMER'];
    const cleaned = Array.from(
      new Set(
        raw
          .map((r) => String(r || '').trim().toUpperCase())
          .filter((r) => allowed.has(r)),
      ),
    );
    if (!cleaned.length) return ['FARMER'];
    if (cleaned.includes('ALL')) return ['ALL'];
    return cleaned;
  }

  private async resolveTargetAccounts(
    targetRolesRaw?: unknown,
    eligibility?: Record<string, any> | null,
  ) {
    const targetRoles = this.normalizeTargetRoles(targetRolesRaw);
    const allRoles = [
      'FARMER',
      'WARD_AGENT',
      'LGA_COORDINATOR',
      'SUPPLIER',
      'DISTRIBUTOR',
      'AGRO_DEALER',
      'OFF_TAKER',
    ];
    const roleList = targetRoles.includes('ALL') ? allRoles : targetRoles;

    const accounts = await this.prisma.mobileAccount.findMany({
      where: {
        role: { in: roleList as any },
        status: { notIn: ['SUSPENDED', 'DELETED'] },
      },
      select: {
        id: true,
        role: true,
        state: true,
        farmer: { select: { state: true, commodity: true } },
        wardAgent: { select: { state: true } },
        lgaCoordinator: { select: { state: true } },
      },
    });

    const states: string[] = Array.isArray(eligibility?.states)
      ? eligibility.states.map((s: string) => s.trim().toLowerCase()).filter(Boolean)
      : [];
    const commodities: string[] = Array.isArray(eligibility?.commodities)
      ? eligibility.commodities.map((c: string) => c.trim().toLowerCase()).filter(Boolean)
      : [];

    const matched = !states.length && !commodities.length
      ? accounts
      : accounts.filter((a) => {
          const userState = (
            a.farmer?.state ||
            a.wardAgent?.state ||
            a.lgaCoordinator?.state ||
            a.state ||
            ''
          )
            .trim()
            .toLowerCase();
          const stateOk = !states.length || !userState || states.includes(userState);
          if (a.role !== 'FARMER') {
            return stateOk;
          }
          const f = a.farmer;
          if (!f) return stateOk;
          const cropOk =
            !commodities.length || commodities.includes((f.commodity || '').trim().toLowerCase());
          return stateOk && cropOk;
        });

    const matchedFarmers = matched.filter((a) => a.role === 'FARMER').length;
    const matchedWardAgents = matched.filter((a) => a.role === 'WARD_AGENT').length;
    const matchedCoordinators = matched.filter((a) => a.role === 'LGA_COORDINATOR').length;

    return {
      totalAudience: accounts.length,
      totalFarmers: accounts.filter((a) => a.role === 'FARMER').length,
      matchedAccountIds: matched.map((a) => a.id),
      matchedFarmers,
      matchedWardAgents,
      matchedCoordinators,
      targetRoles,
    };
  }

  async estimateAudience(states?: string[], commodities?: string[], targetRoles?: string[]) {
    const res = await this.resolveTargetAccounts(targetRoles, {
      states: states?.filter(Boolean),
      commodities: commodities?.filter(Boolean),
    });
    return {
      totalAudience: res.totalAudience,
      matchedAudience: res.matchedAccountIds.length,
      totalFarmers: res.totalFarmers,
      matchedFarmers: res.matchedAccountIds.length,
      matchedFarmerCount: res.matchedFarmers,
      matchedWardAgents: res.matchedWardAgents,
      matchedCoordinators: res.matchedCoordinators,
      targetRoles: res.targetRoles,
    };
  }

  private async broadcastToFarmers(params: {
    title: string;
    body: string;
    type: string;
    data: Record<string, any>;
    eligibility?: Record<string, any> | null;
    targetRoles?: string[] | null;
  }) {
    const { matchedAccountIds } = await this.resolveTargetAccounts(
      params.targetRoles,
      params.eligibility,
    );
    if (!matchedAccountIds.length) return { notifiedCount: 0 };

    // 1. Persist in-app notifications in bulk so farmers see them immediately in the Bell tab
    const nowIso = new Date().toISOString();
    await this.prisma.mobileNotification.createMany({
      data: matchedAccountIds.map((accountId) => ({
        accountId,
        title: params.title,
        body: params.body,
        type: params.type,
        data: params.data as Prisma.InputJsonValue,
      })),
    });

    // 1b. Emit real-time Socket.IO notification:new to all currently connected farmer apps
    for (const accountId of matchedAccountIds) {
      this.messaging.emitToAccount(accountId, 'notification:new', {
        title: params.title,
        body: params.body,
        type: params.type,
        data: params.data,
        createdAt: nowIso,
      });
    }

    // 2. Dispatch push notifications asynchronously in small batches
    const pushData: Record<string, string> = {};
    for (const [k, v] of Object.entries(params.data)) {
      if (v !== undefined && v !== null) {
        pushData[k] = typeof v === 'string' ? v : JSON.stringify(v);
      }
    }

    void (async () => {
      const BATCH_SIZE = 20;
      for (let i = 0; i < matchedAccountIds.length; i += BATCH_SIZE) {
        const chunk = matchedAccountIds.slice(i, i + BATCH_SIZE);
        await Promise.allSettled(
          chunk.map((accountId) =>
            this.push.notifyAccount(accountId, {
              title: params.title,
              body: params.body,
              channelId: 'nfsg_updates',
              highPriority: true,
              data: pushData,
            }),
          ),
        );
      }
    })();

    return { notifiedCount: matchedAccountIds.length };
  }

  // ── Opportunities CRUD & Reminders ─────────────────────────────────────────

  async listOpportunities(params?: { status?: string; type?: string; search?: string }) {
    const where: Prisma.OpportunityWhereInput = {};
    if (params?.status && params.status !== 'ALL') where.status = params.status;
    if (params?.type && params.type !== 'ALL') where.type = params.type;
    if (params?.search?.trim()) {
      const s = params.search.trim();
      where.OR = [
        { title: { contains: s, mode: 'insensitive' } },
        { provider: { contains: s, mode: 'insensitive' } },
        { summary: { contains: s, mode: 'insensitive' } },
      ];
    }

    const [items, total, publishedCount, draftCount, farmerCount] = await Promise.all([
      this.prisma.opportunity.findMany({
        where,
        orderBy: [{ updatedAt: 'desc' }, { createdAt: 'desc' }],
        take: 150,
      }),
      this.prisma.opportunity.count(),
      this.prisma.opportunity.count({ where: { status: 'PUBLISHED', isActive: true } }),
      this.prisma.opportunity.count({ where: { status: 'DRAFT' } }),
      this.prisma.mobileAccount.count({ where: { role: 'FARMER', status: { notIn: ['SUSPENDED', 'DELETED'] } } }),
    ]);

    return {
      items,
      stats: {
        total,
        published: publishedCount,
        drafts: draftCount,
        farmerAudience: farmerCount,
      },
    };
  }

  async getOpportunity(id: string) {
    const item = await this.prisma.opportunity.findUnique({ where: { id } });
    if (!item) throw new NotFoundException('Opportunity not found');
    return item;
  }

  async createOpportunity(body: any, authorId: string) {
    const status = (body.status || 'PUBLISHED').toUpperCase();
    const isPublished = status === 'PUBLISHED';
    const deadline = body.deadline ? new Date(body.deadline) : null;
    const reminderFrequency = (body.reminderFrequency || 'NONE').toUpperCase();
    const reminderIntervalHours = body.reminderIntervalHours ? Number(body.reminderIntervalHours) : null;
    const plainDescription =
      (body.description || '').trim() ||
      extractPlainText(body.contentBlocks, body.summary || body.title || '');

    const now = new Date();
    const nextReminderAt = isPublished
      ? computeNextReminderAt(reminderFrequency, reminderIntervalHours, now, deadline)
      : null;

    const created = await this.prisma.opportunity.create({
      data: {
        title: body.title.trim(),
        provider: (body.provider || 'NFSG Partner').trim(),
        providerLogoUrl: body.providerLogoUrl?.trim() || null,
        coverImageUrl: body.coverImageUrl?.trim() || null,
        type: body.type || 'PROGRAMME',
        summary: (body.summary || body.title).trim(),
        description: plainDescription || body.title.trim(),
        contentBlocks: Array.isArray(body.contentBlocks) ? body.contentBlocks : Prisma.JsonNull,
        media: Array.isArray(body.media) ? body.media : Prisma.JsonNull,
        links: Array.isArray(body.links) ? body.links : Prisma.JsonNull,
        eligibility: body.eligibility && Object.keys(body.eligibility).length ? body.eligibility : Prisma.JsonNull,
        applyUrl: body.applyUrl?.trim() || null,
        deadline,
        status,
        publishedAt: isPublished ? now : null,
        authorId,
        isActive: body.isActive !== undefined ? Boolean(body.isActive) : status !== 'ARCHIVED',
        targetRoles: this.normalizeTargetRoles(body.targetRoles),
        notifyFarmers: body.notifyFarmers !== undefined ? Boolean(body.notifyFarmers) : true,
        reminderFrequency,
        reminderIntervalHours,
        reminderMessage: body.reminderMessage?.trim() || null,
        nextReminderAt,
      },
    });

    let notifiedCount = 0;
    if (isPublished && created.notifyFarmers) {
      const res = await this.broadcastToFarmers({
        title: `New Opportunity: ${created.title}`,
        body: `${created.provider} — ${created.summary}`,
        type: 'OPPORTUNITY',
        eligibility: (created.eligibility as Record<string, any>) || null,
        targetRoles: created.targetRoles,
        data: {
          kind: 'OPPORTUNITY',
          opportunityId: created.id,
          title: created.title,
          provider: created.provider,
          providerLogoUrl: created.providerLogoUrl,
          applyUrl: created.applyUrl,
          openInApp: true,
        },
      });
      notifiedCount = res.notifiedCount;
    }

    return { ...created, notifiedCount };
  }

  async updateOpportunity(id: string, body: any) {
    const existing = await this.prisma.opportunity.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Opportunity not found');

    const nextStatus = body.status ? body.status.toUpperCase() : existing.status;
    const wasPublished = existing.status === 'PUBLISHED';
    const isNowPublished = nextStatus === 'PUBLISHED';
    const deadline =
      body.deadline !== undefined ? (body.deadline ? new Date(body.deadline) : null) : existing.deadline;
    const reminderFrequency = body.reminderFrequency
      ? body.reminderFrequency.toUpperCase()
      : existing.reminderFrequency;
    const reminderIntervalHours =
      body.reminderIntervalHours !== undefined
        ? body.reminderIntervalHours
          ? Number(body.reminderIntervalHours)
          : null
        : existing.reminderIntervalHours;

    const blocks = body.contentBlocks !== undefined ? body.contentBlocks : existing.contentBlocks;
    const plainDescription =
      body.description !== undefined
        ? body.description.trim() || extractPlainText(blocks, body.summary || existing.summary)
        : body.contentBlocks !== undefined
          ? extractPlainText(blocks, existing.description)
          : existing.description;

    const now = new Date();
    const shouldRecomputeReminder =
      body.reminderFrequency !== undefined ||
      body.reminderIntervalHours !== undefined ||
      body.deadline !== undefined ||
      (!wasPublished && isNowPublished);

    const nextReminderAt = !isNowPublished
      ? null
      : shouldRecomputeReminder
        ? computeNextReminderAt(reminderFrequency, reminderIntervalHours, now, deadline)
        : existing.nextReminderAt;

    const updated = await this.prisma.opportunity.update({
      where: { id },
      data: {
        ...(body.title !== undefined ? { title: body.title.trim() } : {}),
        ...(body.provider !== undefined ? { provider: body.provider.trim() } : {}),
        ...(body.providerLogoUrl !== undefined ? { providerLogoUrl: body.providerLogoUrl?.trim() || null } : {}),
        ...(body.coverImageUrl !== undefined ? { coverImageUrl: body.coverImageUrl?.trim() || null } : {}),
        ...(body.type !== undefined ? { type: body.type } : {}),
        ...(body.summary !== undefined ? { summary: body.summary.trim() } : {}),
        description: plainDescription,
        ...(body.contentBlocks !== undefined
          ? { contentBlocks: Array.isArray(body.contentBlocks) ? body.contentBlocks : Prisma.JsonNull }
          : {}),
        ...(body.media !== undefined
          ? { media: Array.isArray(body.media) ? body.media : Prisma.JsonNull }
          : {}),
        ...(body.links !== undefined
          ? { links: Array.isArray(body.links) ? body.links : Prisma.JsonNull }
          : {}),
        ...(body.eligibility !== undefined
          ? {
              eligibility:
                body.eligibility && Object.keys(body.eligibility).length ? body.eligibility : Prisma.JsonNull,
            }
          : {}),
        ...(body.applyUrl !== undefined ? { applyUrl: body.applyUrl?.trim() || null } : {}),
        deadline,
        status: nextStatus,
        publishedAt: !wasPublished && isNowPublished ? now : existing.publishedAt,
        isActive: body.isActive !== undefined ? Boolean(body.isActive) : nextStatus !== 'ARCHIVED',
        ...(body.targetRoles !== undefined
          ? { targetRoles: this.normalizeTargetRoles(body.targetRoles) }
          : {}),
        ...(body.notifyFarmers !== undefined ? { notifyFarmers: Boolean(body.notifyFarmers) } : {}),
        reminderFrequency,
        reminderIntervalHours,
        ...(body.reminderMessage !== undefined ? { reminderMessage: body.reminderMessage?.trim() || null } : {}),
        nextReminderAt,
      },
    });

    let notifiedCount = 0;
    const shouldNotify =
      isNowPublished &&
      ((!wasPublished && updated.notifyFarmers) || Boolean(body.notifyNow));

    if (shouldNotify) {
      const res = await this.broadcastToFarmers({
        title: !wasPublished ? `New Opportunity: ${updated.title}` : `Updated Opportunity: ${updated.title}`,
        body: `${updated.provider} — ${updated.summary}`,
        type: 'OPPORTUNITY',
        eligibility: (updated.eligibility as Record<string, any>) || null,
        targetRoles: updated.targetRoles,
        data: {
          kind: 'OPPORTUNITY',
          opportunityId: updated.id,
          title: updated.title,
          provider: updated.provider,
          providerLogoUrl: updated.providerLogoUrl,
          applyUrl: updated.applyUrl,
          openInApp: true,
        },
      });
      notifiedCount = res.notifiedCount;
    }

    return { ...updated, notifiedCount };
  }

  async deleteOpportunity(id: string) {
    const existing = await this.prisma.opportunity.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Opportunity not found');
    await this.prisma.opportunity.delete({ where: { id } });
    return { success: true };
  }

  async sendOpportunityReminder(id: string, customMessage?: string) {
    const opp = await this.prisma.opportunity.findUnique({ where: { id } });
    if (!opp) throw new NotFoundException('Opportunity not found');
    if (opp.status !== 'PUBLISHED') {
      throw new BadRequestException('Publish this opportunity before sending a reminder to farmers');
    }

    const now = new Date();
    const messageBody =
      customMessage?.trim() ||
      opp.reminderMessage?.trim() ||
      `Reminder from ${opp.provider}: ${opp.summary}`;

    const res = await this.broadcastToFarmers({
      title: `Reminder: ${opp.title}`,
      body: messageBody,
      type: 'OPPORTUNITY_REMINDER',
      eligibility: (opp.eligibility as Record<string, any>) || null,
      targetRoles: opp.targetRoles,
      data: {
        kind: 'OPPORTUNITY',
        opportunityId: opp.id,
        title: opp.title,
        provider: opp.provider,
        providerLogoUrl: opp.providerLogoUrl,
        applyUrl: opp.applyUrl,
        openInApp: true,
        isReminder: true,
      },
    });

    const nextReminderAt = computeNextReminderAt(
      opp.reminderFrequency,
      opp.reminderIntervalHours,
      now,
      opp.deadline,
    );

    const updated = await this.prisma.opportunity.update({
      where: { id },
      data: {
        lastRemindedAt: now,
        nextReminderAt,
        reminderCount: { increment: 1 },
      },
    });

    return { ...updated, notifiedCount: res.notifiedCount };
  }

  // ── News / Insights (Announcement) CRUD & Reminders ────────────────────────

  async listAnnouncements(params?: { status?: string; category?: string; search?: string }) {
    const where: Prisma.AnnouncementWhereInput = {};
    if (params?.status === 'PUBLISHED') where.isPublished = true;
    else if (params?.status === 'DRAFT') where.isPublished = false;
    if (params?.category && params.category !== 'ALL') where.category = params.category;
    if (params?.search?.trim()) {
      const s = params.search.trim();
      where.OR = [
        { title: { contains: s, mode: 'insensitive' } },
        { summary: { contains: s, mode: 'insensitive' } },
        { sourceName: { contains: s, mode: 'insensitive' } },
      ];
    }

    const [items, total, publishedCount, draftCount, farmerCount] = await Promise.all([
      this.prisma.announcement.findMany({
        where,
        orderBy: [{ updatedAt: 'desc' }, { createdAt: 'desc' }],
        take: 150,
      }),
      this.prisma.announcement.count(),
      this.prisma.announcement.count({ where: { isPublished: true } }),
      this.prisma.announcement.count({ where: { isPublished: false } }),
      this.prisma.mobileAccount.count({ where: { role: 'FARMER', status: { notIn: ['SUSPENDED', 'DELETED'] } } }),
    ]);

    return {
      items,
      stats: {
        total,
        published: publishedCount,
        drafts: draftCount,
        farmerAudience: farmerCount,
      },
    };
  }

  async getAnnouncement(id: string) {
    const item = await this.prisma.announcement.findUnique({ where: { id } });
    if (!item) throw new NotFoundException('Article not found');
    return item;
  }

  async createAnnouncement(body: any, authorId: string) {
    const isPublished = body.isPublished !== undefined ? Boolean(body.isPublished) : false;
    const reminderFrequency = (body.reminderFrequency || 'NONE').toUpperCase();
    const reminderIntervalHours = body.reminderIntervalHours ? Number(body.reminderIntervalHours) : null;
    const plainBody =
      (body.body || '').trim() ||
      extractPlainText(body.contentBlocks, body.summary || body.title || '');
    const now = new Date();
    const nextReminderAt = isPublished
      ? computeNextReminderAt(reminderFrequency, reminderIntervalHours, now)
      : null;

    const created = await this.prisma.announcement.create({
      data: {
        title: body.title.trim(),
        summary: (body.summary || body.title).trim(),
        body: plainBody || body.title.trim(),
        category: (body.category || 'NEWS').trim(),
        imageUrl: body.imageUrl?.trim() || null,
        sourceName: body.sourceName?.trim() || null,
        sourceLogoUrl: body.sourceLogoUrl?.trim() || null,
        contentBlocks: Array.isArray(body.contentBlocks) ? body.contentBlocks : Prisma.JsonNull,
        media: Array.isArray(body.media) ? body.media : Prisma.JsonNull,
        links: Array.isArray(body.links) ? body.links : Prisma.JsonNull,
        isPublished,
        publishedAt: isPublished ? now : null,
        authorId,
        targetRoles: this.normalizeTargetRoles(body.targetRoles),
        notifyFarmers: body.notifyFarmers !== undefined ? Boolean(body.notifyFarmers) : true,
        reminderFrequency,
        reminderIntervalHours,
        reminderMessage: body.reminderMessage?.trim() || null,
        nextReminderAt,
      },
    });

    let notifiedCount = 0;
    if (isPublished && created.notifyFarmers) {
      const res = await this.broadcastToFarmers({
        title: created.title,
        body: created.summary,
        type: 'NEWS',
        targetRoles: created.targetRoles,
        data: {
          kind: 'NEWS',
          articleId: created.id,
          title: created.title,
          category: created.category,
          sourceName: created.sourceName,
          openInApp: true,
        },
      });
      notifiedCount = res.notifiedCount;
    }

    return { ...created, notifiedCount };
  }

  async updateAnnouncement(id: string, body: any) {
    const existing = await this.prisma.announcement.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Article not found');

    const wasPublished = existing.isPublished;
    const isNowPublished = body.isPublished !== undefined ? Boolean(body.isPublished) : existing.isPublished;
    const reminderFrequency = body.reminderFrequency
      ? body.reminderFrequency.toUpperCase()
      : existing.reminderFrequency;
    const reminderIntervalHours =
      body.reminderIntervalHours !== undefined
        ? body.reminderIntervalHours
          ? Number(body.reminderIntervalHours)
          : null
        : existing.reminderIntervalHours;

    const blocks = body.contentBlocks !== undefined ? body.contentBlocks : existing.contentBlocks;
    const plainBody =
      body.body !== undefined
        ? body.body.trim() || extractPlainText(blocks, body.summary || existing.summary)
        : body.contentBlocks !== undefined
          ? extractPlainText(blocks, existing.body)
          : existing.body;

    const now = new Date();
    const shouldRecomputeReminder =
      body.reminderFrequency !== undefined ||
      body.reminderIntervalHours !== undefined ||
      (!wasPublished && isNowPublished);

    const nextReminderAt = !isNowPublished
      ? null
      : shouldRecomputeReminder
        ? computeNextReminderAt(reminderFrequency, reminderIntervalHours, now)
        : existing.nextReminderAt;

    const updated = await this.prisma.announcement.update({
      where: { id },
      data: {
        ...(body.title !== undefined ? { title: body.title.trim() } : {}),
        ...(body.summary !== undefined ? { summary: body.summary.trim() } : {}),
        body: plainBody,
        ...(body.category !== undefined ? { category: body.category.trim() } : {}),
        ...(body.imageUrl !== undefined ? { imageUrl: body.imageUrl?.trim() || null } : {}),
        ...(body.sourceName !== undefined ? { sourceName: body.sourceName?.trim() || null } : {}),
        ...(body.sourceLogoUrl !== undefined ? { sourceLogoUrl: body.sourceLogoUrl?.trim() || null } : {}),
        ...(body.contentBlocks !== undefined
          ? { contentBlocks: Array.isArray(body.contentBlocks) ? body.contentBlocks : Prisma.JsonNull }
          : {}),
        ...(body.media !== undefined
          ? { media: Array.isArray(body.media) ? body.media : Prisma.JsonNull }
          : {}),
        ...(body.links !== undefined
          ? { links: Array.isArray(body.links) ? body.links : Prisma.JsonNull }
          : {}),
        isPublished: isNowPublished,
        publishedAt: !wasPublished && isNowPublished ? now : existing.publishedAt,
        ...(body.targetRoles !== undefined
          ? { targetRoles: this.normalizeTargetRoles(body.targetRoles) }
          : {}),
        ...(body.notifyFarmers !== undefined ? { notifyFarmers: Boolean(body.notifyFarmers) } : {}),
        reminderFrequency,
        reminderIntervalHours,
        ...(body.reminderMessage !== undefined ? { reminderMessage: body.reminderMessage?.trim() || null } : {}),
        nextReminderAt,
      },
    });

    let notifiedCount = 0;
    const shouldNotify =
      isNowPublished &&
      ((!wasPublished && updated.notifyFarmers) || Boolean(body.notifyNow));

    if (shouldNotify) {
      const res = await this.broadcastToFarmers({
        title: updated.title,
        body: updated.summary,
        type: 'NEWS',
        targetRoles: updated.targetRoles,
        data: {
          kind: 'NEWS',
          articleId: updated.id,
          title: updated.title,
          category: updated.category,
          sourceName: updated.sourceName,
          openInApp: true,
        },
      });
      notifiedCount = res.notifiedCount;
    }

    return { ...updated, notifiedCount };
  }

  async deleteAnnouncement(id: string) {
    const existing = await this.prisma.announcement.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Article not found');
    await this.prisma.announcement.delete({ where: { id } });
    return { success: true };
  }

  async sendAnnouncementReminder(id: string, customMessage?: string) {
    const article = await this.prisma.announcement.findUnique({ where: { id } });
    if (!article) throw new NotFoundException('Article not found');
    if (!article.isPublished) {
      throw new BadRequestException('Publish this article before sending a reminder to farmers');
    }

    const now = new Date();
    const messageBody =
      customMessage?.trim() || article.reminderMessage?.trim() || article.summary;

    const res = await this.broadcastToFarmers({
      title: `Reminder: ${article.title}`,
      body: messageBody,
      type: 'NEWS_REMINDER',
      targetRoles: article.targetRoles,
      data: {
        kind: 'NEWS',
        articleId: article.id,
        title: article.title,
        category: article.category,
        sourceName: article.sourceName,
        openInApp: true,
        isReminder: true,
      },
    });

    const nextReminderAt = computeNextReminderAt(
      article.reminderFrequency,
      article.reminderIntervalHours,
      now,
    );

    const updated = await this.prisma.announcement.update({
      where: { id },
      data: {
        lastRemindedAt: now,
        nextReminderAt,
        reminderCount: { increment: 1 },
      },
    });

    return { ...updated, notifiedCount: res.notifiedCount };
  }

  // ── Automated Scheduled Reminder Engine ────────────────────────────────────

  async processDueReminders() {
    if (this.runningTick) return;
    this.runningTick = true;
    try {
      const now = new Date();
      const dueOpportunities = await this.prisma.opportunity.findMany({
        where: {
          status: 'PUBLISHED',
          isActive: true,
          reminderFrequency: { not: 'NONE' },
          nextReminderAt: { lte: now },
          OR: [{ deadline: null }, { deadline: { gte: now } }],
        },
        take: 25,
      });

      for (const opp of dueOpportunities) {
        try {
          const res = await this.sendOpportunityReminder(opp.id);
          this.logger.log(
            `Sent scheduled opportunity reminder "${opp.title}" to ${res.notifiedCount} farmers`,
          );
        } catch (err) {
          this.logger.warn(`Scheduled opportunity reminder failed for ${opp.id}: ${(err as Error).message}`);
        }
      }

      const dueArticles = await this.prisma.announcement.findMany({
        where: {
          isPublished: true,
          reminderFrequency: { not: 'NONE' },
          nextReminderAt: { lte: now },
        },
        take: 25,
      });

      for (const article of dueArticles) {
        try {
          const res = await this.sendAnnouncementReminder(article.id);
          this.logger.log(
            `Sent scheduled news reminder "${article.title}" to ${res.notifiedCount} farmers`,
          );
        } catch (err) {
          this.logger.warn(`Scheduled news reminder failed for ${article.id}: ${(err as Error).message}`);
        }
      }
    } catch (err) {
      this.logger.warn(`Reminder scheduler tick failed: ${(err as Error).message}`);
    } finally {
      this.runningTick = false;
    }
  }
}
