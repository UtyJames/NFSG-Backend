import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  ParseFloatPipe,
  Patch,
  Post,
  Query,
  Res,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import type { Response } from 'express';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Public } from '../../common/decorators/public.decorator';
import {
  AllowIncompleteOnboarding,
  AllowPendingAccount,
  AuthedMobileAccount,
  CurrentMobileAccount,
  MobileAuthGuard,
  MobileRoles,
} from '../common/mobile-auth.guard';
import { AiAssistantService } from './ai-assistant.service';
import { ContentService, WeatherService } from './content.service';
import { MobileUploadService } from './mobile-upload.service';

@ApiTags('Mobile Content')
@ApiBearerAuth('JWT-auth')
@Public()
@UseGuards(MobileAuthGuard)
@Controller('mobile')
export class MobileContentController {
  constructor(
    private content: ContentService,
    private weather: WeatherService,
    private uploads: MobileUploadService,
    private assistant: AiAssistantService,
  ) {}

  @Post('assistant/ask')
  @MobileRoles(
    'FARMER',
    'WARD_AGENT',
    'LGA_COORDINATOR',
    'SUPPLIER',
    'DISTRIBUTOR',
    'AGRO_DEALER',
    'OFF_TAKER',
    'STAFF',
    'SUPER_ADMIN',
  )
  @AllowPendingAccount()
  @AllowIncompleteOnboarding()
  askAssistant(
    @CurrentMobileAccount() a: AuthedMobileAccount,
    @Body()
    body: {
      question: string;
      language?: string;
      commodity?: string;
      history?: Array<{ role: 'user' | 'assistant'; content: string }>;
    },
  ) {
    return this.assistant.ask(a, body.question, body.language || 'en', body.commodity, body.history);
  }

  @Post('assistant/stream')
  @MobileRoles(
    'FARMER',
    'WARD_AGENT',
    'LGA_COORDINATOR',
    'SUPPLIER',
    'DISTRIBUTOR',
    'AGRO_DEALER',
    'OFF_TAKER',
    'STAFF',
    'SUPER_ADMIN',
  )
  @AllowPendingAccount()
  @AllowIncompleteOnboarding()
  async streamAssistant(
    @CurrentMobileAccount() a: AuthedMobileAccount,
    @Body()
    body: {
      question: string;
      language?: string;
      commodity?: string;
      history?: Array<{ role: 'user' | 'assistant'; content: string }>;
    },
    @Res() res: Response,
  ) {
    await this.assistant.streamAsk(
      a,
      body.question,
      body.language || 'en',
      body.commodity,
      body.history,
      res,
    );
  }

  @Post('assistant/transcribe')
  @MobileRoles(
    'FARMER',
    'WARD_AGENT',
    'LGA_COORDINATOR',
    'SUPPLIER',
    'DISTRIBUTOR',
    'AGRO_DEALER',
    'OFF_TAKER',
    'STAFF',
    'SUPER_ADMIN',
  )
  @AllowPendingAccount()
  @AllowIncompleteOnboarding()
  @UseInterceptors(FileInterceptor('audio', { limits: { fileSize: 6 * 1024 * 1024 } }))
  transcribeAssistantVoice(
    @CurrentMobileAccount() a: AuthedMobileAccount,
    @UploadedFile() file?: Express.Multer.File,
    @Body('language') language?: string,
  ) {
    if (!file) throw new BadRequestException('No audio file uploaded');
    return this.assistant.transcribeAudio(a, file, language || 'en');
  }

  @Get('weather')
  @AllowPendingAccount()
  @AllowIncompleteOnboarding()
  weatherForecast(@Query('lat', ParseFloatPipe) lat: number, @Query('lng', ParseFloatPipe) lng: number) {
    return this.weather.forecast(lat, lng);
  }

  @Get('weather/lga')
  @AllowPendingAccount()
  @AllowIncompleteOnboarding()
  weatherForLga(
    @Query('lga') lga?: string,
    @Query('state') state?: string,
    @Query('lat') lat?: string,
    @Query('lng') lng?: string,
  ) {
    const fallbackLat = lat != null && lat !== '' ? parseFloat(lat) : undefined;
    const fallbackLng = lng != null && lng !== '' ? parseFloat(lng) : undefined;
    return this.weather.forecastForPlace(lga, state, fallbackLat, fallbackLng);
  }

  @Get('market/prices')
  prices(
    @CurrentMobileAccount() a: AuthedMobileAccount,
    @Query('commodity') commodity?: string,
    @Query('mine') mine?: string,
  ) {
    return this.content.marketPrices(a, commodity, mine === 'true');
  }

  @Get('opportunities')
  @AllowPendingAccount()
  @AllowIncompleteOnboarding()
  opportunities(@CurrentMobileAccount() a: AuthedMobileAccount) {
    return this.content.opportunities(a);
  }

  @Get('opportunities/:id')
  @AllowPendingAccount()
  @AllowIncompleteOnboarding()
  opportunity(@Param('id') id: string, @CurrentMobileAccount() a: AuthedMobileAccount) {
    return this.content.opportunity(id, a);
  }

  @Get('news')
  @AllowPendingAccount()
  @AllowIncompleteOnboarding()
  news(@CurrentMobileAccount() a: AuthedMobileAccount, @Query('page') page?: string) {
    return this.content.news(Math.max(1, parseInt(page || '1', 10) || 1), 20, a);
  }

  @Get('news/:id')
  @AllowPendingAccount()
  @AllowIncompleteOnboarding()
  article(@Param('id') id: string) {
    return this.content.article(id);
  }

  @Get('notifications')
  @AllowPendingAccount()
  @AllowIncompleteOnboarding()
  notifications(@CurrentMobileAccount() a: AuthedMobileAccount) {
    return this.content.notifications(a);
  }

  @Patch('notifications/read-all')
  @AllowPendingAccount()
  @AllowIncompleteOnboarding()
  readAll(@CurrentMobileAccount() a: AuthedMobileAccount) {
    return this.content.markRead(a);
  }

  @Patch('notifications/:id/read')
  @AllowPendingAccount()
  @AllowIncompleteOnboarding()
  read(@CurrentMobileAccount() a: AuthedMobileAccount, @Param('id') id: string) {
    return this.content.markRead(a, id);
  }

  @Post('uploads')
  @AllowPendingAccount()
  @AllowIncompleteOnboarding()
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 8 * 1024 * 1024 } }))
  upload(@CurrentMobileAccount() a: AuthedMobileAccount, @UploadedFile() file?: Express.Multer.File) {
    if (!file) throw new BadRequestException('No file uploaded');
    if (!/^(image\/(jpeg|png|webp|heic)|application\/pdf)$/.test(file.mimetype)) {
      throw new BadRequestException('Only images or PDFs are allowed');
    }
    return this.uploads.save(file, `mobile/${a.role.toLowerCase()}/${a.id}`);
  }
}
