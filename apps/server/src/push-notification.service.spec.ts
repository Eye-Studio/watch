import { PushNotificationService } from './push-notification.service';
import { generateKeyPairSync } from 'crypto';

describe('PushNotificationService registrations', () => {
  beforeEach(() => { process.env.PUSH_TOKEN_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64'); });
  afterEach(() => { jest.restoreAllMocks(); delete process.env.PUSH_TOKEN_ENCRYPTION_KEY; delete process.env.FCM_PROJECT_ID; delete process.env.FCM_CLIENT_EMAIL; delete process.env.FCM_PRIVATE_KEY; });
  it('stores a valid token only for a device owned by the authenticated user', async () => {
    const set = jest.fn();
    const client = { get: jest.fn().mockResolvedValue('user-1'), set };
    const service = new PushNotificationService({ getClient: () => client } as never);
    await service.register('user-1', 'ios-device', 'apns', 'a'.repeat(64), 'sandbox');
    expect(set).toHaveBeenCalledTimes(1);
    const [key, raw] = set.mock.calls[0] as [string, string];
    expect(key).toBe('cinema:v1:push-device:ios-device');
    expect(JSON.parse(raw)).toMatchObject({ userId: 'user-1', deviceId: 'ios-device', provider: 'apns', environment: 'sandbox' });
    expect(raw).not.toContain('a'.repeat(64));
  });

  it('rejects registration for somebody else’s device', async () => {
    const client = { get: jest.fn().mockResolvedValue('user-2'), set: jest.fn() };
    const service = new PushNotificationService({ getClient: () => client } as never);
    await expect(service.register('user-1', 'android-device', 'fcm', 'f'.repeat(40))).rejects.toThrow('Device does not belong');
    expect(client.set).not.toHaveBeenCalled();
  });

  it('sends a minimal FCM HTTP v1 payload without actor data', async () => {
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    process.env.FCM_PROJECT_ID = 'watch-test'; process.env.FCM_CLIENT_EMAIL = 'push@example.test';
    process.env.FCM_PRIVATE_KEY = privateKey.export({ format: 'pem', type: 'pkcs8' }).toString();
    let registration = '';
    const client = {
      get: jest.fn().mockResolvedValue('user-1'), set: jest.fn().mockImplementation(async (_key, raw) => { registration = raw; }),
      hKeys: jest.fn().mockResolvedValue(['android-device']), sMembers: jest.fn().mockResolvedValue(['session-1']),
      mGet: jest.fn().mockImplementation(async (keys: string[]) => keys[0]?.startsWith('cinema:v1:session:') ? [JSON.stringify({ userId: 'user-1', deviceId: 'android-device' })] : [registration]), del: jest.fn(),
    };
    const fetchMock = jest.spyOn(global, 'fetch')
      .mockResolvedValueOnce(new Response(JSON.stringify({ access_token: 'oauth-access', expires_in: 3600 }), { status: 200 }))
      .mockResolvedValueOnce(new Response('{}', { status: 200 }));
    const service = new PushNotificationService({ getClient: () => client } as never);
    await service.register('user-1', 'android-device', 'fcm', 'f'.repeat(40));
    await service.sendToUser('user-1', { type: 'friend_request', action: 'show', notificationId: 'social:friend_request:actor' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const request = fetchMock.mock.calls[1][1]!;
    const payload = JSON.parse(String(request.body));
    expect(payload.message.data).toEqual({ notificationId: 'social:friend_request:actor', action: 'show', type: 'friend_request', channelId: 'watch_updates', title: 'Watch', body: 'You have a new friend request' });
    expect(payload.message.notification).toBeUndefined();
    expect(payload.message.android.collapse_key).toBe('social:friend_request:actor');
    expect(JSON.stringify(payload)).not.toContain('user-1');
  });

  it('removes a registration instead of pushing after the device session expired', async () => {
    const registration = JSON.stringify({ userId: 'user-1', deviceId: 'stale-device', provider: 'fcm', tokenCiphertext: 'unused', updatedAt: 1 });
    const client = { hKeys: jest.fn().mockResolvedValue(['stale-device']), mGet: jest.fn().mockResolvedValueOnce([registration]), sMembers: jest.fn().mockResolvedValue([]), del: jest.fn() };
    const fetchMock = jest.spyOn(global, 'fetch');
    await new PushNotificationService({ getClient: () => client } as never).sendToUser('user-1', { type: 'followed', action: 'show', notificationId: 'social:followed:actor' });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(client.del).toHaveBeenCalledWith('cinema:v1:push-device:stale-device');
  });
});
