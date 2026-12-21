import { Injectable, Logger, OnModuleInit, OnModuleDestroy } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PrismaService.name);

  async onModuleInit() {
    let lastError: unknown;
    for (let attempt = 1; attempt <= 4; attempt++) {
      try {
        await this.$connect();
        return;
      } catch (err) {
        lastError = err;
        this.logger.warn(
          `Database connection attempt ${attempt}/4 failed: ${(err as Error).message}. Retrying...`,
        );
        await new Promise((r) => setTimeout(r, attempt * 1500));
      }
    }
    throw lastError;
  }

  async onModuleDestroy() {
    await this.$disconnect();
  }
}
