import { Body, Controller, Get, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { WardAgentsService } from './ward-agents.service';
import { RegisterWardAgentDto } from './dto/ward-agent.dto';
import { Public } from '../common/decorators/public.decorator';

@ApiTags('Ward Agents')
@Controller('ward-agents')
export class WardAgentsController {
  constructor(private wardAgentsService: WardAgentsService) {}

  @Public()
  @Post('register')
  @ApiOperation({ summary: 'Register a new ward agent' })
  register(@Body() body: RegisterWardAgentDto) {
    return this.wardAgentsService.register(body);
  }

  @Public()
  @Get('status')
  @ApiOperation({ summary: 'Check registration status for a ward agent' })
  @ApiQuery({ name: 'query', required: false, description: 'Phone number, agent ID, or verification code' })
  checkStatus(@Query('query') query: string) {
    if (!query) {
      return { found: false };
    }
    return this.wardAgentsService.checkStatus(query);
  }
}
