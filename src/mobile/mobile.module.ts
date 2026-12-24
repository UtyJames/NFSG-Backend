import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { FarmersModule } from '../farmers/farmers.module';
import { MobileTokenService } from './common/mobile-token.service';
import { MobileAuthGuard } from './common/mobile-auth.guard';
import { SmsService } from './common/sms.service';
import { MobileAuthService } from './auth/mobile-auth.service';
import {
  MobileAuthController,
  MobileMeController,
  PublicEmailOtpController,
} from './auth/mobile-auth.controller';
import { MobileFarmerService } from './farmer/mobile-farmer.service';
import { MobileFarmerController } from './farmer/mobile-farmer.controller';
import { LgaCoordinatorService, WardAgentService } from './field/field.service';
import { LgaCoordinatorController, WardAgentController } from './field/field.controller';
import { ContentService, WeatherService } from './content/content.service';
import { ContentStudioService } from './content/content-studio.service';
import { AiAssistantService } from './content/ai-assistant.service';
import { MarketPriceFeedService } from './content/market-price.service';
import { MobileContentController } from './content/content.controller';
import { MobileUploadService } from './content/mobile-upload.service';
import { MobileAdminController } from './admin/mobile-admin.controller';
import { MobilePartnerController } from './partner/partner.controller';
import { PartnerService } from './partner/partner.service';
import { AgroDealerController } from './partner/agro-dealer.controller';
import { OffTakerController } from './partner/off-taker.controller';
import { AttachmentStorageService } from './messaging/attachment-storage.service';
import { IceServerService } from './messaging/ice-server.service';
import { PushNotificationService } from './messaging/push-notification.service';
import { MessagingPermissionService } from './messaging/messaging-permission.service';
import { MessagingService } from './messaging/messaging.service';
import { MessagingGateway } from './messaging/messaging.gateway';
import {
  MobileAttachmentDownloadController,
  MobileMessagingController,
} from './messaging/messaging.controller';
import { MobileGisService } from './gis/gis.service';
import { MobileGisController } from './gis/gis.controller';
import { MobileWalletService } from './wallet/wallet.service';
import { MobileWalletController } from './wallet/wallet.controller';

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
    ContentStudioService,
    AiAssistantService,
    MarketPriceFeedService,
    WeatherService,
    MobileUploadService,
    AttachmentStorageService,
    IceServerService,
    PushNotificationService,
    MessagingPermissionService,
    MessagingService,
    MessagingGateway,
    MobileGisService,
    PartnerService,
    MobileWalletService,
  ],
  controllers: [
    PublicEmailOtpController,
    MobileAuthController,
    MobileMeController,
    MobileFarmerController,
    WardAgentController,
    LgaCoordinatorController,
    MobilePartnerController,
    AgroDealerController,
    OffTakerController,
    MobileContentController,
    MobileAdminController,
    MobileMessagingController,
    MobileAttachmentDownloadController,
    MobileGisController,
    MobileWalletController,
  ],
})
export class MobileModule {}
