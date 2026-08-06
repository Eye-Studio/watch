import { createHash, generateKeyPairSync, randomBytes, sign } from 'crypto';
import { AppleIdentityService } from './apple-identity.service';

describe('AppleIdentityService', () => {
  const originalClientId = process.env.APPLE_CLIENT_ID;
  afterEach(() => {
    if (originalClientId === undefined) delete process.env.APPLE_CLIENT_ID;
    else process.env.APPLE_CLIENT_ID = originalClientId;
    jest.restoreAllMocks();
  });

  it('verifies signature, audience, expiry and hashed nonce', async () => {
    process.env.APPLE_CLIENT_ID = 'ru.net.watch.ios';
    const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'test-key', alg: 'RS256' };
    jest.spyOn(global, 'fetch').mockResolvedValue(new Response(JSON.stringify({ keys: [jwk] }), { status: 200 }));
    const rawNonce = randomBytes(16).toString('hex');
    const header = Buffer.from(JSON.stringify({ alg: 'RS256', kid: 'test-key' })).toString('base64url');
    const payload = Buffer.from(JSON.stringify({ iss: 'https://appleid.apple.com', aud: 'ru.net.watch.ios', exp: Math.floor(Date.now() / 1000) + 300, sub: 'apple-user', nonce: createHash('sha256').update(rawNonce).digest('hex'), email: 'review@example.com', email_verified: true })).toString('base64url');
    const signature = sign('RSA-SHA256', Buffer.from(`${header}.${payload}`), privateKey).toString('base64url');
    await expect(new AppleIdentityService({} as never).verify(`${header}.${payload}.${signature}`, rawNonce)).resolves.toEqual({ subject: 'apple-user', email: 'review@example.com' });
  });
});
