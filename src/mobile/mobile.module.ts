import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { FarmersModule } from '../farmers/farmers.module';
import { MobileTokenService } from './common/mobile-token.service';
import { MobileAuthGuard } from './common/mobile-auth.guard';
import { SmsService } from './common/sms.service';
import { MobileAuthService } from './auth/mobile-auth.service';
import { MobileAuthController, MobileMeController } from './auth/mobile-auth.controller';
import { MobileFarmerService } from './farmer/mobile-farmer.service';
import { MobileFarmerController } from './farmer/mobile-farmer.controller';
import { LgaCoordinatorService, WardAgentService } from './field/field.service';
import { LgaCoordinatorController, WardAgentController } from './field/field.controller';
import { ContentService, WeatherService } from './content/content.service';
import { MarketPriceFeedService } from './content/market-price.service';
import { MobileContentController } from './content/content.controller';
import { MobileUploadService } from './content/mobile-upload.service';
import { MobileAdminController } from './admin/mobile-admin.controller';
import { MobilePartnerController } from './partner/partner.controller';

/** NFSG mobile application API — all routes under /api/mobile/*. Additive; no existing routes changed. */
@Module({
  imports: [AuthModule, FarmersModule],
  providers: [
    MobileTokenService,
    MobileAuthGuard,
    SmsService,
    MobileAuthService,
    MobileFarmerService,
    WardAgentService,
    LgaCoordinatorService,
    ContentService,
    MarketPriceFeedService,
    WeatherService,
    MobileUploadService,
  ],
  controllers: [
    MobileAuthController,
    MobileMeController,
    MobileFarmerController,
    WardAgentController,
    LgaCoordinatorController,
    MobilePartnerController,
    MobileContentController,
    MobileAdminController,
  ],
})
export class MobileModule {}
