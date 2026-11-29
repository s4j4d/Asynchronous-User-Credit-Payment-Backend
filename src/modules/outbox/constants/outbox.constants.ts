export const OUTBOX_AGGREGATE = {
  PAYMENT_REQUEST: 'payment_request',
} as const;

export const OUTBOX_EVENT = {
  PAYMENT_REQUEST_CREATED: 'payment_request.created',
} as const;

export const PAYMENTS_EXCHANGE = 'payments.events';
export const PAYMENTS_DLX_EXCHANGE = 'payments.dlx';

export const PAYMENTS_ROUTING_KEY = {
  CREATED: 'payment.request.created',
  PROCESS: 'payment.request.process',
  DEAD: 'payment.request.dead',
} as const;

export const PAYMENTS_QUEUE = {
  PROCESS: 'payments.process',
  DLQ: 'payments.process.dlq',
} as const;
