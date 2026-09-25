import { Body, Controller, Get, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { LgaCoordinatorsService } from './lga-coordinators.service';
import { RegisterLgaCoordinatorDto } from './dto/lga-coordinator.dto';
import { Public } from '../common/decorators/public.decorator';

@ApiTags('LGA Coordinators')
@Controller('lga-coordinators')
export class LgaCoordinatorsController {
  constructor(private lgaCoordinatorsService: LgaCoordinatorsService) {}

  @Public()
  @Post('register')
  @ApiOperation({ summary: 'Register a new LGA coordinator' })
  register(@Body() body: RegisterLgaCoordinatorDto) {
    return this.lgaCoordinatorsService.register(body);
  }

  @Public()
  @Get('status')
  @ApiOperation({ summary: 'Check registration status for an LGA coordinator' })
  @ApiQuery({ name: 'query', required: false, description: 'Phone number, coordinator ID, or verification code' })
  checkStatus(@Query('query') query: string) {
    if (!query) {
      return { found: false };
    }
    return this.lgaCoordinatorsService.checkStatus(query);
  }
}
