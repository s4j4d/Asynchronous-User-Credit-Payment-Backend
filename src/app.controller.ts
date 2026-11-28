import { Controller, Get } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AppService } from './app.service.js';

@ApiTags('root')
@Controller()
export class AppController {
  constructor(private readonly appService: AppService) {}

  @Get()
  @ApiOperation({ summary: 'API root' })
  @ApiOkResponse({ description: 'Service metadata' })
  getRoot(): { name: string; status: string; docs: string } {
    return this.appService.getRoot();
  }
}
