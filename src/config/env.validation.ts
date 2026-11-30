import Joi from 'joi';

export const envValidationSchema = Joi.object({
  NODE_ENV: Joi.string()
    .valid('development', 'test', 'production')
    .default('development'),
  PORT: Joi.number().integer().positive().default(3000),
  API_PREFIX: Joi.string().default('api'),
  LOG_LEVEL: Joi.string()
    .valid('fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent')
    .default('info'),

  POSTGRES_HOST: Joi.string().hostname().default('localhost'),
  POSTGRES_PORT: Joi.number().integer().positive().default(5432),
  POSTGRES_USER: Joi.string().required(),
  POSTGRES_PASSWORD: Joi.string().allow('').required(),
  POSTGRES_DB: Joi.string().required(),
  DATABASE_URL: Joi.string().uri().required(),

  REDIS_HOST: Joi.string().hostname().default('localhost'),
  REDIS_PORT: Joi.number().integer().positive().default(6379),
  REDIS_PASSWORD: Joi.string().allow('').default(''),
  REDIS_DB: Joi.number().integer().min(0).default(0),
  REDIS_URL: Joi.string().uri().required(),

  RABBITMQ_HOST: Joi.string().hostname().default('localhost'),
  RABBITMQ_PORT: Joi.number().integer().positive().default(5672),
  RABBITMQ_MANAGEMENT_PORT: Joi.number().integer().positive().default(15672),
  RABBITMQ_USER: Joi.string().required(),
  RABBITMQ_PASSWORD: Joi.string().allow('').required(),
  RABBITMQ_URL: Joi.string().uri().required(),
  RABBITMQ_PREFETCH: Joi.number().integer().positive().default(10),
  RABBITMQ_CANCEL_TIMEOUT_MS: Joi.number().integer().positive().default(10000),

  JWT_SECRET: Joi.string().min(16).required(),
  JWT_EXPIRES_IN: Joi.string().default('1h'),

  THROTTLE_TTL_MS: Joi.number().integer().positive().default(60000),
  THROTTLE_LIMIT: Joi.number().integer().positive().default(100),
  AUTH_THROTTLE_TTL_MS: Joi.number().integer().positive().default(60000),
  AUTH_THROTTLE_LIMIT: Joi.number().integer().positive().default(10),
  PAYMENT_THROTTLE_TTL_MS: Joi.number().integer().positive().default(60000),
  PAYMENT_THROTTLE_LIMIT: Joi.number().integer().positive().default(30),

  PAYMENT_MAX_ATTEMPTS: Joi.number().integer().min(1).default(4),
  PAYMENT_RETRY_BACKOFF_MS: Joi.string().default('5000,30000,120000'),
  PAYMENT_RETRY_JITTER_RATIO: Joi.number().min(0).max(1).default(0.2),
  PROCESSING_TIMEOUT_MS: Joi.number().integer().positive().default(120000),
  PAYMENT_RETRY_POLL_MS: Joi.number().integer().positive().default(5000),
  PAYMENT_STRANDED_REAP_INTERVAL_MS: Joi.number()
    .integer()
    .positive()
    .default(60000),
  OUTBOX_POLL_INTERVAL_MS: Joi.number().integer().positive().default(1000),
  OUTBOX_BATCH_SIZE: Joi.number().integer().positive().default(20),
  OUTBOX_PUBLISH_MAX_ATTEMPTS: Joi.number().integer().positive().default(10),

  FAILURE_FAIL_TOKEN: Joi.string().default('FAIL'),
  FAILURE_FLAKY_TOKEN: Joi.string().default('FLAKY'),
  FAILURE_RANDOM_BASE: Joi.number().min(0).max(1).default(0.05),
  FAILURE_RANDOM_CAP: Joi.number().min(0).max(1).default(0.6),
  FAILURE_RANDOM_AMOUNT_DIVISOR: Joi.number().positive().default(100000),

  ADMIN_REPORT_CACHE_TTL_SECONDS: Joi.number().integer().positive().default(60),
});
