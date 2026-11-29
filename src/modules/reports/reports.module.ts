import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.ts';
import { ReportsController } from './reports.controller.ts';
import { ReportsService } from './reports.service.ts';
import { ThrottleGuard } from '../../common/guards/throttle.guard.ts';
import { CacheInterceptor } from '../../common/interceptors/cache.interceptor.ts';

@Module({
  imports: [AuthModule],
  controllers: [ReportsController],
  providers: [ReportsService, ThrottleGuard, CacheInterceptor],
  exports: [ReportsService],
})
export class ReportsModule {}
