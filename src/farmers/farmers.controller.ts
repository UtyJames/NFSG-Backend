import { Body, Controller, Get, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { FarmersService } from './farmers.service';
import { RegisterFarmerDto } from './dto/farmer.dto';
import { Public } from '../common/decorators/public.decorator';
import { RateLimit } from '../common/guards/rate-limit.guard';

@ApiTags('Farmers')
@Controller('farmers')
export class FarmersController {
  constructor(private farmersService: FarmersService) {}

  @Public()
  @RateLimit(15, 900, 'farmer-register')
  @Post('register')
  @ApiOperation({ summary: 'Register a new farmer' })
  register(@Body() body: RegisterFarmerDto) {
    return this.farmersService.register(body);
  }

  @Public()
  @RateLimit(30, 300, 'farmer-status')
  @Get('status')
  @ApiOperation({ summary: 'Check registration / allocation status for a farmer' })
  @ApiQuery({ name: 'query', required: false, description: 'NIN, phone number, or registration code' })
  checkStatus(@Query('query') query: string) {
    if (!query) {
      return { found: false };
    }
    return this.farmersService.checkStatus(query);
  }
}

