import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { Can } from '@nestjs/authorization';
import { CurrentUser } from '@nestjs/authentication';
import type { AuthenticatedUser } from '../../common/types/auth.types.ts';
import { AdminPolicy } from '../auth/policies/admin.policy.ts';
import { AuthenticatedUserPolicy } from '../auth/policies/user.policy.ts';
import { ThrottleGuard } from '../../common/guards/throttle.guard.ts';
import { Throttle } from '../../common/decorators/throttle.decorator.ts';
import { CreatePaymentRequestSchema } from './dto/create-payment-request.dto.ts';
import { PaymentListResponseDto } from './dto/payment-list-response.dto.ts';
import type { CreatePaymentRequestDto } from './dto/create-payment-request.dto.ts';
import { PaymentRequestDto } from './dto/payment-request-response.dto.ts';
import {
  PaymentDlqListResponseDto,
  RetryPaymentSchema,
} from './dto/payment-retry.dto.ts';
import type { RetryPaymentDto } from './dto/payment-retry.dto.ts';
import { PaymentsService } from './payments.service.ts';

@ApiTags('payments')
@ApiBearerAuth()
@Controller('payments')
export class PaymentsController {
  constructor(@Inject(PaymentsService) private readonly paymentsService: PaymentsService) {}

  @Post()
  @Can(AuthenticatedUserPolicy, 'access')
  @UseGuards(ThrottleGuard)
  @Throttle({ scope: 'payment', limit: 30, ttlMs: 60_000 })
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: 'Submit a payment request (idempotent)',
    description:
      'Creates a PENDING payment request, a CREATED payment event, and an outbox row in one transaction. Replaying the same idempotencyKey returns the original request.',
  })
  @ApiCreatedResponse({
    type: PaymentRequestDto,
    description: 'Payment request accepted (202) or replayed (200).',
  })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({ description: 'Authenticated user required' })
  async submit(
    @CurrentUser() user: AuthenticatedUser,
    @Body({ schema: CreatePaymentRequestSchema }) dto: CreatePaymentRequestDto,
  ): Promise<PaymentRequestDto> {
    const { request } = await this.paymentsService.submit(user.id, dto);
    return request;
  }

  @Get()
  @Can(AuthenticatedUserPolicy, 'access')
  @ApiOperation({ summary: 'List payment requests for the current user' })
  @ApiOkResponse({ type: PaymentListResponseDto })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({ description: 'Authenticated user required' })
  async list(
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<PaymentListResponseDto> {
    const items = await this.paymentsService.listForUser(user.id);
    return { items };
  }

  @Get(':id')
  @Can(AuthenticatedUserPolicy, 'access')
  @ApiOperation({ summary: 'Get a payment request by id (own requests only)' })
  @ApiOkResponse({ type: PaymentRequestDto })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({ description: 'Authenticated user required' })
  @ApiNotFoundResponse({ description: 'Payment request not found' })
  getById(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
  ): Promise<PaymentRequestDto> {
    return this.paymentsService.getByIdForUser(user.id, id);
  }

  @Post(':id/cancel')
  @Can(AuthenticatedUserPolicy, 'access')
  @ApiOperation({
    summary: 'Cancel a payment request',
    description:
      'User can cancel own PENDING/QUEUED request. Admin can cancel any PENDING/QUEUED request. SUCCEEDED/FAILED/PROCESSING cannot be cancelled by this endpoint.',
  })
  @ApiOkResponse({ type: PaymentRequestDto })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({ description: 'Not allowed to cancel this request' })
  @ApiNotFoundResponse({ description: 'Payment request not found' })
  @ApiConflictResponse({ description: 'Request is in a non-cancellable state' })
  cancel(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
  ): Promise<PaymentRequestDto> {
    return this.paymentsService.cancel(id, user);
  }

  @Post(':id/retry')
  @Can(AuthenticatedUserPolicy, 'access')
  @ApiOperation({
    summary: 'Manually retry a FAILED payment request',
    description:
      'Requeues a FAILED (TECHNICAL) payment back to PENDING with a fresh nextRetryAt and RETRY_TRIGGERED event. BUSINESS failures, SUCCEEDED, CANCELLED, PENDING/QUEUED, and PROCESSING cannot be retried. Owner or admin only.',
  })
  @ApiOkResponse({ type: PaymentRequestDto })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid bearer token' })
  @ApiForbiddenResponse({ description: 'Not allowed to retry this request' })
  @ApiNotFoundResponse({ description: 'Payment request not found' })
  @ApiConflictResponse({ description: 'Request is in a non-retriable state' })
  retry(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body({ schema: RetryPaymentSchema }) dto: RetryPaymentDto,
  ): Promise<PaymentRequestDto> {
    return this.paymentsService.manualRetry(id, user, dto.reason);
  }

  @Get('admin/dlq')
  @Can(AdminPolicy, 'administer')
  @ApiOperation({
    summary: 'List dead-letter queue entries (admin only)',
    description:
      'Returns FAILED payments and FAILED outbox messages for operator inspection.',
  })
  @ApiOkResponse({ type: PaymentDlqListResponseDto })
  @ApiForbiddenResponse({ description: 'Admin role required' })
  listDlq(
    @Query('limit') limit?: string,
  ): Promise<PaymentDlqListResponseDto> {
    const parsed = limit ? Number.parseInt(limit, 10) : undefined;
    return this.paymentsService.listDlq(
      Number.isFinite(parsed) && parsed! > 0 ? parsed! : undefined,
    );
  }
}