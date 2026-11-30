import type { ConsumeMessage } from 'amqplib';
import type { ProcessEnvelope } from '../types/payment-process.types.ts';

export function parseMessage(
  msg: ConsumeMessage,
): ProcessEnvelope {
  const payload = msg.content.toString('utf8');
  const parsedPayload = JSON.parse(payload) as unknown;
  if (!parsedPayload || typeof parsedPayload !== 'object') {
    throw new Error('Message body is not a JSON object');
  }
  return parsedPayload as ProcessEnvelope;
}
