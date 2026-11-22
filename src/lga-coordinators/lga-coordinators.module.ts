import { Module } from '@nestjs/common';
import { LgaCoordinatorsService } from './lga-coordinators.service';
import { LgaCoordinatorsController } from './lga-coordinators.controller';

@Module({
  providers: [LgaCoordinatorsService],
  controllers: [LgaCoordinatorsController],
  exports: [LgaCoordinatorsService],
})
export class LgaCoordinatorsModule {}
