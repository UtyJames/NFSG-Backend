import { Module } from '@nestjs/common';
import { WardAgentsService } from './ward-agents.service';
import { WardAgentsController } from './ward-agents.controller';

@Module({
  providers: [WardAgentsService],
  controllers: [WardAgentsController],
  exports: [WardAgentsService],
})
export class WardAgentsModule {}
