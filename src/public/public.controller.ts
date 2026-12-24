import { Body, Controller, Get, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { PublicService } from './public.service';
import { Public } from '../common/decorators/public.decorator';
import { RateLimit } from '../common/guards/rate-limit.guard';
import { IsEmail, IsString } from 'class-validator';

class NewsletterDto {
  @IsEmail()
  email: string;
}

class AllocationSearchDto {
  @IsString()
  query: string;
}

class AssistantDto {
  @IsString()
  message: string;
}

@ApiTags('Public')
@Public()
@Controller()
export class PublicController {
  constructor(private publicService: PublicService) {}

  @Get('homepage-metrics')
  @ApiOperation({ summary: 'Get live statistics/metrics for the public landing page' })
  getHomepageMetrics() {
    return this.publicService.getHomepageMetrics();
  }

  @RateLimit(30, 300, 'public-status')
  @Get('status')
  @ApiOperation({ summary: 'Check registration status by registration code' })
  @ApiQuery({ name: 'code', required: false, description: 'Registration reference code' })
  checkStatus(@Query('code') code: string) {
    if (!code) return { found: false };
    return this.publicService.checkByCode(code);
  }

  @RateLimit(25, 300, 'public-allocation-search')
  @Post('public/allocation-search')
  @ApiOperation({ summary: 'Search allocations for public lookup' })
  searchAllocation(@Body() body: AllocationSearchDto) {
    return this.publicService.searchAllocation(body.query);
  }

  @RateLimit(10, 600, 'newsletter-sub')
  @Post('newsletter/subscribe')
  @ApiOperation({ summary: 'Subscribe to newsletter' })
  subscribeNewsletter(@Body() body: NewsletterDto) {
    return this.publicService.subscribeNewsletter(body.email);
  }

  @RateLimit(30, 300, 'public-assistant')
  @Post('assistant/ask')
  @ApiOperation({ summary: 'Ask the NFSG AI Assistant a question' })
  askAssistant(@Body() body: AssistantDto) {
    return this.publicService.ask(body.message);
  }
}

