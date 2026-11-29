import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { PaymentsController } from './payments.controller.js';
import { PaymentsService } from './payments.service.js';
import { PaymentsWorkerService } from './payments.worker.js';
import { ThrottleGuard } from '../../common/guards/throttle.guard.js';

@Module({
  imports: [AuthModule],
  controllers: [PaymentsController],
  providers: [PaymentsService, PaymentsWorkerService, ThrottleGuard],
  exports: [PaymentsService, PaymentsWorkerService],
})
export class PaymentsModule {}
