import { BadRequestException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { createCipheriv, createDecipheriv, createHash, createPrivateKey, createPublicKey, randomBytes, sign, type JsonWebKey, verify as verifySignature } from 'crypto';
import { RedisService } from './redis.service';

type AppleJwk = JsonWebKey & { kid: string; alg?: string; use?: string };

@Injectable()
export class AppleIdentityService {
  private keys: { expiresAt: number; values: AppleJwk[] } | null = null;

  constructor(private readonly redis: RedisService) {}

  private decodePart<T>(value: string): T {
    try { return JSON.parse(Buffer.from(value, 'base64url').toString('utf8')) as T; }
    catch { throw new BadRequestException('Invalid Apple identity token'); }
  }

  private async publicKeys() {
    if (this.keys && this.keys.expiresAt > Date.now()) return this.keys.values;
    let response: Response;
    try { response = await fetch('https://appleid.apple.com/auth/keys', { signal: AbortSignal.timeout(5_000) }); }
    catch { throw new ServiceUnavailableException('Apple identity service is unavailable'); }
    if (!response.ok) throw new ServiceUnavailableException('Apple identity service is unavailable');
    const body = await response.json() as { keys?: AppleJwk[] };
    if (!body.keys?.length) throw new ServiceUnavailableException('Apple identity keys are unavailable');
    this.keys = { values: body.keys, expiresAt: Date.now() + 60 * 60 * 1000 };
    return body.keys;
  }

  async verify(token: string, rawNonce: string) {
    const clientId = process.env.APPLE_CLIENT_ID?.trim();
    if (!clientId) throw new ServiceUnavailableException('Apple sign-in is not configured');
    const parts = token.split('.');
    if (parts.length !== 3) throw new BadRequestException('Invalid Apple identity token');
    const header = this.decodePart<{ alg?: string; kid?: string }>(parts[0]);
    const payload = this.decodePart<{ iss?: string; aud?: string | string[]; exp?: number; iat?: number; sub?: string; nonce?: string; email?: string; email_verified?: string | boolean }>(parts[1]);
    if (header.alg !== 'RS256' || !header.kid) throw new BadRequestException('Unsupported Apple identity token');
    const key = (await this.publicKeys()).find((candidate) => candidate.kid === header.kid && (!candidate.alg || candidate.alg === 'RS256'));
    if (!key) { this.keys = null; throw new BadRequestException('Unknown Apple signing key'); }
    const validSignature = verifySignature('RSA-SHA256', Buffer.from(`${parts[0]}.${parts[1]}`), createPublicKey({ key, format: 'jwk' }), Buffer.from(parts[2], 'base64url'));
    if (!validSignature) throw new BadRequestException('Invalid Apple identity token signature');
    const now = Math.floor(Date.now() / 1000);
    const audiences = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
    const expectedNonce = createHash('sha256').update(rawNonce).digest('hex');
    if (payload.iss !== 'https://appleid.apple.com' || !audiences.includes(clientId) || !payload.exp || payload.exp <= now || (payload.iat && payload.iat > now + 300) || !payload.sub || payload.nonce !== expectedNonce) {
      throw new BadRequestException('Invalid Apple identity token claims');
    }
    return { subject: payload.sub, email: payload.email_verified === false || payload.email_verified === 'false' ? undefined : payload.email };
  }

  private configuration() {
    const clientId = process.env.APPLE_CLIENT_ID?.trim();
    const teamId = process.env.APPLE_TEAM_ID?.trim();
    const keyId = process.env.APPLE_KEY_ID?.trim();
    const privateKey = process.env.APPLE_PRIVATE_KEY_B64
      ? Buffer.from(process.env.APPLE_PRIVATE_KEY_B64, 'base64').toString('utf8').trim()
      : process.env.APPLE_PRIVATE_KEY?.replace(/\\n/g, '\n').trim();
    const encryptionKey = Buffer.from(process.env.APPLE_TOKEN_ENCRYPTION_KEY ?? '', 'base64');
    if (!clientId || !teamId || !keyId || !privateKey || encryptionKey.length !== 32) throw new ServiceUnavailableException('Apple token exchange is not configured');
    return { clientId, teamId, keyId, privateKey, encryptionKey };
  }

  assertTokenExchangeConfigured() { this.configuration(); }

  private clientSecret(config: ReturnType<AppleIdentityService['configuration']>) {
    const now = Math.floor(Date.now() / 1000);
    const header = Buffer.from(JSON.stringify({ alg: 'ES256', kid: config.keyId })).toString('base64url');
    const claims = Buffer.from(JSON.stringify({ iss: config.teamId, iat: now, exp: now + 15 * 60, aud: 'https://appleid.apple.com', sub: config.clientId })).toString('base64url');
    const signature = sign('sha256', Buffer.from(`${header}.${claims}`), { key: createPrivateKey(config.privateKey), dsaEncoding: 'ieee-p1363' }).toString('base64url');
    return `${header}.${claims}.${signature}`;
  }

  private encrypt(value: string, key: Buffer) {
    const iv = randomBytes(12); const cipher = createCipheriv('aes-256-gcm', key, iv);
    const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
    return `${iv.toString('base64url')}.${cipher.getAuthTag().toString('base64url')}.${encrypted.toString('base64url')}`;
  }

  private decrypt(value: string, key: Buffer) {
    const [iv, tag, encrypted] = value.split('.');
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'));
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([decipher.update(Buffer.from(encrypted, 'base64url')), decipher.final()]).toString('utf8');
  }

  async exchangeAuthorizationCode(userId: string, authorizationCode: string) {
    const config = this.configuration();
    const body = new URLSearchParams({ client_id: config.clientId, client_secret: this.clientSecret(config), code: authorizationCode, grant_type: 'authorization_code' });
    const response = await fetch('https://appleid.apple.com/auth/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body, signal: AbortSignal.timeout(5_000) });
    const payload = await response.json() as { refresh_token?: string; error?: string };
    if (!response.ok || !payload.refresh_token) throw new BadRequestException(`Apple authorization code exchange failed${payload.error ? `: ${payload.error}` : ''}`);
    await this.redis.getClient().set(`cinema:v1:apple-refresh:${userId}`, this.encrypt(payload.refresh_token, config.encryptionKey));
  }

  async revokeUser(userId: string) {
    const key = `cinema:v1:apple-refresh:${userId}`;
    const encrypted = await this.redis.getClient().get(key);
    if (!encrypted) return;
    const config = this.configuration();
    const body = new URLSearchParams({ client_id: config.clientId, client_secret: this.clientSecret(config), token: this.decrypt(encrypted, config.encryptionKey), token_type_hint: 'refresh_token' });
    const response = await fetch('https://appleid.apple.com/auth/revoke', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body, signal: AbortSignal.timeout(5_000) });
    if (!response.ok) throw new ServiceUnavailableException('Apple token revocation failed');
    await this.redis.getClient().del(key);
  }
}
