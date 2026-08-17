import { ReviewerAuthService } from './reviewer-auth.service';
import { scryptSync } from 'crypto';

describe('ReviewerAuthService', () => {
  const previous = process.env.REVIEW_ACCOUNTS_JSON;
  afterEach(() => {
    if (previous === undefined) delete process.env.REVIEW_ACCOUNTS_JSON;
    else process.env.REVIEW_ACCOUNTS_JSON = previous;
  });

  it('fails closed when reviewer accounts are not configured', async () => {
    delete process.env.REVIEW_ACCOUNTS_JSON;
    const redis = { incr: jest.fn().mockResolvedValue(1), expire: jest.fn(), del: jest.fn() };
    const service = new ReviewerAuthService({} as never, {} as never, { getClient: () => redis } as never);
    await expect(service.login('review', 'secret', { deviceId: 'phone-1' }, '127.0.0.1')).rejects.toThrow('Неверный логин или пароль');
  });

  it('creates an ordinary account session for a valid scrypt credential', async () => {
    const salt = Buffer.from('0123456789abcdef');
    const hash = scryptSync('correct horse', salt, 32);
    process.env.REVIEW_ACCOUNTS_JSON = JSON.stringify([{ login: 'reviewer', displayName: 'Store Reviewer', salt: salt.toString('base64'), hash: hash.toString('base64') }]);
    const redis = { incr: jest.fn().mockResolvedValue(1), expire: jest.fn(), del: jest.fn() };
    const accounts = { findOrCreate: jest.fn().mockResolvedValue({ user: { id: 'u1' } }), saveDevice: jest.fn() };
    const sessions = { create: jest.fn().mockResolvedValue('token-1') };
    const service = new ReviewerAuthService(accounts as never, sessions as never, { getClient: () => redis } as never);
    await expect(service.login('REVIEWER', 'correct horse', { deviceId: 'iphone', platform: 'ios' }, '127.0.0.1'))
      .resolves.toEqual({ accessToken: 'token-1', user: { id: 'u1' } });
    expect(accounts.saveDevice).toHaveBeenCalledWith('u1', expect.objectContaining({ id: 'iphone', platform: 'ios' }));
  });
});
