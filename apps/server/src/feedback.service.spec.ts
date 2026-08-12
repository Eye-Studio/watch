import { BadRequestException, HttpException } from '@nestjs/common';
import { FeedbackService } from './feedback.service';

describe('FeedbackService', () => {
  const redis = {
    incr: jest.fn(), expire: jest.fn(), rPush: jest.fn(), lTrim: jest.fn(),
  };
  const service = new FeedbackService({ getClient: () => redis } as never);

  beforeEach(() => {
    jest.clearAllMocks();
    redis.incr.mockResolvedValue(1);
    redis.expire.mockResolvedValue(true);
    redis.rPush.mockResolvedValue(1);
    redis.lTrim.mockResolvedValue('OK');
  });

  it('validates and stores a normalized message without the client address', async () => {
    const result = await service.submit({ name: '  Андрей ', email: ' USER@Example.com ', message: '  Отличный сервис, спасибо!  ' }, '203.0.113.10');
    expect(result.accepted).toBe(true);
    const stored = JSON.parse(redis.rPush.mock.calls[0][1]);
    expect(stored).toMatchObject({ name: 'Андрей', email: 'user@example.com', message: 'Отличный сервис, спасибо!', status: 'open' });
    expect(JSON.stringify(stored)).not.toContain('203.0.113.10');
    expect(redis.lTrim).toHaveBeenCalledWith('cinema:v1:feedback', -10_000, -1);
  });

  it('silently accepts honeypot submissions without storing them', async () => {
    await expect(service.submit({ website: 'spam.example', message: 'A long enough message' }, '203.0.113.11')).resolves.toEqual({ accepted: true });
    expect(redis.incr).not.toHaveBeenCalled();
    expect(redis.rPush).not.toHaveBeenCalled();
  });

  it('rejects malformed fields', async () => {
    await expect(service.submit({ email: 'wrong', message: 'A long enough message' }, '203.0.113.12')).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.submit({ message: 'short' }, '203.0.113.12')).rejects.toBeInstanceOf(BadRequestException);
  });

  it('limits one client to three submissions per ten minutes', async () => {
    redis.incr.mockResolvedValue(4);
    await expect(service.submit({ message: 'A long enough message' }, '203.0.113.13')).rejects.toBeInstanceOf(HttpException);
    expect(redis.rPush).not.toHaveBeenCalled();
  });
});
