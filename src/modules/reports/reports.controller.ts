import {
  Controller,
  Get,
  Query,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { Can } from '@nestjs/authorization';
import { CurrentUser } from '@nestjs/authentication';
import type { AuthenticatedUser } from '../../common/types/auth.types.js';
import { AdminPolicy } from '../auth/policies/admin.policy.js';
import { CacheInterceptor } from '../../common/interceptors/cache.interceptor.js';
import { ThrottleGuard } from '../../common/guards/throttle.guard.js';
import { Throttle } from '../../common/decorators/throttle.decorator.js';
import { Cached } from '../../common/decorators/cache.decorator.js';
import { ReportsService } from './reports.service.js';
import type { AdminReportQueryDto } from './dto/admin-report.dto.js';
import { AdminReportResponseDto } from './dto/admin-report.dto.js';

@ApiTags('reports')
@ApiBearerAuth()
@Controller('reports')
export class ReportsController {
  constructor(private readonly reportsService: ReportsService) {}

  @Get()
  @Can(AdminPolicy, 'administer')
  @UseGuards(ThrottleGuard)
  @UseInterceptors(CacheInterceptor)
  @Throttle({ scope: 'general', limit: 60, ttlMs: 60_000 })
  @Cached({ keyPrefix: 'admin-report', ttlSeconds: 60 })
  @ApiOperation({
    summary: 'Admin report (cached, rate limited)',
    description:
      'Aggregated payment/user/balance report for admin operators. Cached per user+query per ttlSeconds.',
  })
  @ApiOkResponse({ type: AdminReportResponseDto })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({ description: 'Admin role required' })
  async adminReport(
    @CurrentUser() _user: AuthenticatedUser,
    @Query() query: AdminReportQueryDto,
  ): Promise<AdminReportResponseDto> {
    return this.reportsService.adminReport(query);
  }
}
