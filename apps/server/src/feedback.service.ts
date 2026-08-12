import { BadRequestException, HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { RedisService } from './redis.service';

export type FeedbackInput = {
  name?: string;
  email?: string;
  message?: string;
  website?: string;
};

type StoredFeedback = {
  id: string;
  name: string | null;
  email: string | null;
  message: string;
  createdAt: number;
  status: 'open';
};

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

@Injectable()
export class FeedbackService {
  constructor(private readonly redis: RedisService) {}

  async submit(input: FeedbackInput, clientAddress: string) {
    const name = input.name?.trim() || null;
    const email = input.email?.trim().toLowerCase() || null;
    const message = input.message?.trim() || '';

    if (input.website?.trim()) return { accepted: true };
    if (name && name.length > 80) throw new BadRequestException('Name is too long');
    if (email && (email.length > 254 || !EMAIL_PATTERN.test(email))) throw new BadRequestException('Invalid email');
    if (message.length < 10 || message.length > 2000) throw new BadRequestException('Message must contain 10–2000 characters');

    const client = this.redis.getClient();
    const identity = createHash('sha256')
      .update(`${process.env.SESSION_SECRET || 'watch-feedback'}:${clientAddress}`)
      .digest('hex')
      .slice(0, 32);
    const rateKey = `cinema:v1:feedback-rate:${identity}`;
    const count = await client.incr(rateKey);
    if (count === 1) await client.expire(rateKey, 600);
    if (count > 3) throw new HttpException('Too many requests. Try again later.', HttpStatus.TOO_MANY_REQUESTS);

    const feedback: StoredFeedback = {
      id: randomUUID(),
      name,
      email,
      message,
      createdAt: Date.now(),
      status: 'open',
    };
    await client.rPush('cinema:v1:feedback', JSON.stringify(feedback));
    await client.lTrim('cinema:v1:feedback', -10_000, -1);
    void this.deliverToTelegram(feedback);
    return { accepted: true, id: feedback.id };
  }

  private async deliverToTelegram(feedback: StoredFeedback) {
    const token = process.env.FEEDBACK_TELEGRAM_BOT_TOKEN;
    const chatId = process.env.FEEDBACK_TELEGRAM_CHAT_ID;
    if (!token || !chatId) return;
    const escape = (value: string) => value.replace(/[&<>]/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[character]!);
    const lines = [
      '<b>Watch — обратная связь</b>',
      feedback.name ? `Имя: ${escape(feedback.name)}` : null,
      feedback.email ? `Email: ${escape(feedback.email)}` : null,
      '',
      escape(feedback.message),
      `ID: <code>${feedback.id}</code>`,
    ].filter((line): line is string => line !== null);
    try {
      const response = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ chat_id: chatId, text: lines.join('\n'), parse_mode: 'HTML', disable_web_page_preview: true }),
        signal: AbortSignal.timeout(4_000),
      });
      if (!response.ok) console.warn('Feedback notification delivery failed');
    } catch {
      console.warn('Feedback notification delivery failed');
    }
  }
}
