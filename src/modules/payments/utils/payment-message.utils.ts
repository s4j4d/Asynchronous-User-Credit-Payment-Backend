import type { ConsumeMessage } from 'amqplib';
import type { ProcessEnvelope } from '../types/payment-process.types.ts';

export function parseMessage(
  msg: ConsumeMessage,
): ProcessEnvelope {
  const raw = msg.content.toString('utf8');
  const parsed = JSON.parse(raw) as unknown;
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Message body is not a JSON object');
  }
  return parsed as ProcessEnvelope;
}
