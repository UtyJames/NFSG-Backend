import { Body, Controller, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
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
}
