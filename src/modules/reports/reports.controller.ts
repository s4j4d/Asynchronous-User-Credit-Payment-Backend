import {
  Controller,
  Inject,
  Query,
  QueryMethod,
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
import type { AuthenticatedUser } from '../../common/types/auth.types.ts';
import { AdminPolicy } from '../auth/policies/admin.policy.ts';
import { CacheInterceptor } from '../../common/interceptors/cache.interceptor.ts';
import { ThrottleGuard } from '../../common/guards/throttle.guard.ts';
import { Throttle } from '../../common/decorators/throttle.decorator.ts';
import { Cached } from '../../common/decorators/cache.decorator.ts';
import { ReportsService } from './reports.service.ts';
import { AdminReportQuerySchema } from './dto/admin-report-query.dto.ts';
import type { AdminReportQueryDto } from './dto/admin-report-query.dto.ts';
import { AdminReportResponseDto } from './dto/admin-report-response.dto.ts';

@ApiTags('reports')
@ApiBearerAuth()
@Controller('reports')
export class ReportsController {
  constructor(@Inject(ReportsService) private readonly reportsService: ReportsService) {}

  @QueryMethod()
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
    @Query({ schema: AdminReportQuerySchema }) query: AdminReportQueryDto,
  ): Promise<AdminReportResponseDto> {
    return this.reportsService.adminReport(query);
  }
}
