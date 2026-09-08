import { AuthController } from './auth.controller';

describe('AuthController mobile callbacks', () => {
  const originalFrontend = process.env.FRONTEND_URL;
  afterEach(() => {
    if (originalFrontend === undefined) delete process.env.FRONTEND_URL; else process.env.FRONTEND_URL = originalFrontend;
    jest.restoreAllMocks();
  });

  it.each(['watch://oauth', 'https://watch.net.ru/mobile/oauth'])('issues a one-time code only to an approved mobile return URL: %s', async (returnTo) => {
    process.env.FRONTEND_URL = 'https://watch.net.ru';
    const oauth = { isProvider: () => true, callback: jest.fn().mockResolvedValue({ returnTo, user: { id: 'user-1' } }) };
    const set = jest.fn().mockResolvedValue('OK');
    const controller = new AuthController(oauth as never, {} as never, {} as never, { getClient: () => ({ set }) } as never, {} as never, {} as never, {} as never);
    const redirect = jest.fn();
    await controller.auth('google', { code: 'oauth-code', state: 'oauth-state' }, { redirect } as never);
    expect(set).toHaveBeenCalledWith(expect.stringMatching(/^cinema:v1:mobile-auth:/), 'user-1', { EX: 120 });
    const callback = new URL(redirect.mock.calls[0][0] as string);
    expect(`${callback.protocol}//${callback.host}${callback.pathname}`).toBe(returnTo);
    expect(callback.searchParams.get('ok')).toBe('true');
    expect(callback.searchParams.get('code')).toBeTruthy();
  });

  it('preserves the preview base path when redirecting to a root-relative returnTo', async () => {
    process.env.FRONTEND_URL = 'https://watch.net.ru/version/review-123';
    const oauth = { isProvider: () => true, callback: jest.fn().mockResolvedValue({ returnTo: '/account/delete', user: { id: 'user-1' } }) };
    const sessions = { create: jest.fn().mockResolvedValue('session-1'), setCookie: jest.fn() };
    const controller = new AuthController(oauth as never, sessions as never, {} as never, {} as never, {} as never, {} as never, {} as never);
    const redirect = jest.fn();

    await controller.auth('google', { code: 'oauth-code', state: 'oauth-state' }, { redirect } as never);

    expect(sessions.setCookie).toHaveBeenCalled();
    expect(redirect).toHaveBeenCalledWith('https://watch.net.ru/version/review-123/account/delete');
  });

  it('publishes a stable target session and allows pairing status retries', async () => {
    const pairings = new Map<string, string>([
      ['cinema:v1:pair:pair-token', JSON.stringify({ deviceId: 'tv-1', name: 'TV', status: 'pending' })],
    ]);
    const redisClient = {
      set: jest.fn(async (key: string, value: string, options?: { NX?: boolean }) => {
        if (options?.NX) return 'OK';
        pairings.set(key, value);
        return 'OK';
      }),
      get: jest.fn(async (key: string) => pairings.get(key) ?? null),
      del: jest.fn(async (key: string) => Number(pairings.delete(key))),
    };
    const sessions = {
      getUserId: jest.fn().mockResolvedValue('user-1'),
      create: jest.fn().mockResolvedValue('stable-target-token'),
      setCookie: jest.fn(),
    };
    const accounts = { saveDevice: jest.fn().mockResolvedValue(undefined) };
    const controller = new AuthController(
      {} as never,
      sessions as never,
      accounts as never,
      { getClient: () => redisClient } as never,
      {} as never,
      {} as never,
      {} as never,
    );
    const scanResponse = { json: jest.fn((value) => value) };

    await controller.scanPairing(
      'pair-token',
      { deviceId: 'phone-1', name: 'Phone' },
      { headers: {} } as never,
      scanResponse as never,
    );

    expect(scanResponse.json).toHaveBeenCalledWith({ action: 'authorize-target' });
    expect(sessions.create).toHaveBeenCalledTimes(1);
    expect(redisClient.set).toHaveBeenCalledWith(
      'cinema:v1:pair:pair-token',
      expect.stringContaining('stable-target-token'),
      { EX: 900 },
    );
    const firstResponse = { json: jest.fn((value) => value) };
    const secondResponse = { json: jest.fn((value) => value) };
    await controller.pairingStatus('pair-token', firstResponse as never);
    await controller.pairingStatus('pair-token', secondResponse as never);

    expect(firstResponse.json).toHaveBeenCalledWith({ status: 'approved', accessToken: 'stable-target-token' });
    expect(secondResponse.json).toHaveBeenCalledWith({ status: 'approved', accessToken: 'stable-target-token' });
    expect(sessions.create).toHaveBeenCalledTimes(1);
    expect(redisClient.del).not.toHaveBeenCalledWith('cinema:v1:pair:pair-token');
  });

  it('exposes foreign-provider eligibility from a trusted country header', async () => {
    const controller = new AuthController({} as never, {} as never, {} as never, {} as never, {} as never, {} as never, {} as never);
    await expect(controller.clientRegion({ headers: { 'cf-ipcountry': 'DE' } } as never))
      .resolves.toEqual({ countryCode: 'DE', foreign: true });
    await expect(controller.clientRegion({ headers: { 'x-country-code': 'RU' } } as never))
      .resolves.toEqual({ countryCode: 'RU', foreign: false });
  });

  it('fails closed when the proxy does not provide a country', async () => {
    const controller = new AuthController({} as never, {} as never, {} as never, {} as never, {} as never, {} as never, {} as never);
    await expect(controller.clientRegion({ headers: { 'x-real-ip': '203.0.113.8' }, socket: {} } as never))
      .resolves.toEqual({ countryCode: null, foreign: false });
  });
});
