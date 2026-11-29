import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.ts';
import { PaymentsController } from './payments.controller.ts';
import { PaymentsService } from './payments.service.ts';
import { PaymentsWorkerService } from './payments.worker.ts';
import { ThrottleGuard } from '../../common/guards/throttle.guard.ts';

@Module({
  imports: [AuthModule],
  controllers: [PaymentsController],
  providers: [PaymentsService, PaymentsWorkerService, ThrottleGuard],
  exports: [PaymentsService, PaymentsWorkerService],
})
export class PaymentsModule {}
