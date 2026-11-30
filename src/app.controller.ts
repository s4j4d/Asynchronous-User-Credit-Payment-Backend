import { Controller, Get, Inject } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Public } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import { AppService } from './app.service.ts';

@ApiTags('root')
@Controller()
export class AppController {
  constructor(@Inject(AppService) private readonly appService: AppService) {}

  @Public()
  @Can.Anyone()
  @Get()
  @ApiOperation({ summary: 'API root' })
  @ApiOkResponse({ description: 'Service metadata' })
  getRoot(): { name: string; status: string; docs: string } {
    return this.appService.getRoot();
  }
}
