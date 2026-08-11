import { BadRequestException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { connect } from 'http2';
import { createCipheriv, createDecipheriv, createPrivateKey, randomBytes, sign } from 'crypto';
import { RedisService } from './redis.service';

export type PushProvider = 'apns' | 'fcm';
export type PushEnvironment = 'sandbox' | 'production';

interface PushRegistration {
  userId: string;
  deviceId: string;
  provider: PushProvider;
  tokenCiphertext: string;
  environment?: PushEnvironment;
  updatedAt: number;
}

export interface WatchPushMessage {
  type: 'followed' | 'friend_request' | 'friend_accepted' | 'friend_rejected' | 'room_presence';
  action: 'show' | 'cancel';
  notificationId: string;
  title?: string;
  body?: string;
  deepLink?: string;
}

@Injectable()
export class PushNotificationService {
  private apnsJwt: { value: string; expiresAt: number } | null = null;
  private fcmAccessToken: { value: string; expiresAt: number } | null = null;

  constructor(private readonly redis: RedisService) {}

  private key(deviceId: string) { return `cinema:v1:push-device:${deviceId}`; }

  private encryptionKey() {
    const key = Buffer.from(process.env.PUSH_TOKEN_ENCRYPTION_KEY ?? '', 'base64');
    if (key.length !== 32) throw new ServiceUnavailableException('Push token encryption is not configured');
    return key;
  }

  private encryptToken(value: string) {
    const iv = randomBytes(12); const cipher = createCipheriv('aes-256-gcm', this.encryptionKey(), iv);
    const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
    return `${iv.toString('base64url')}.${cipher.getAuthTag().toString('base64url')}.${encrypted.toString('base64url')}`;
  }

  private decryptToken(value: string) {
    const [iv, tag, encrypted] = value.split('.');
    const decipher = createDecipheriv('aes-256-gcm', this.encryptionKey(), Buffer.from(iv, 'base64url'));
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([decipher.update(Buffer.from(encrypted, 'base64url')), decipher.final()]).toString('utf8');
  }

  async register(userId: string, deviceId: string, provider: PushProvider, token: string, environment?: PushEnvironment) {
    if (await this.redis.getClient().get(`cinema:v1:device-owner:${deviceId}`) !== userId) throw new BadRequestException('Device does not belong to this account');
    const normalized = token.trim();
    if (provider === 'apns' && !/^[a-fA-F0-9]{64,200}$/.test(normalized)) throw new BadRequestException('Invalid APNs device token');
    if (provider === 'fcm' && (!/^[^\s]{20,4096}$/.test(normalized))) throw new BadRequestException('Invalid FCM registration token');
    if (provider === 'apns' && !environment) throw new BadRequestException('APNs environment is required');
    const registration: PushRegistration = { userId, deviceId, provider, tokenCiphertext: this.encryptToken(normalized), environment, updatedAt: Date.now() };
    await this.redis.getClient().set(this.key(deviceId), JSON.stringify(registration));
  }

  async unregister(userId: string, deviceId: string) {
    const raw = await this.redis.getClient().get(this.key(deviceId));
    if (!raw) return;
    try { if ((JSON.parse(raw) as PushRegistration).userId !== userId) throw new BadRequestException('Device does not belong to this account'); }
    catch (error) { if (error instanceof BadRequestException) throw error; }
    await this.redis.getClient().del(this.key(deviceId));
  }

  async removeDevice(deviceId: string) { await this.redis.getClient().del(this.key(deviceId)); }

  async sendToUser(userId: string, message: WatchPushMessage) {
    const deviceIds = await this.redis.getClient().hKeys(`cinema:v1:user:${userId}:devices`);
    if (!deviceIds.length) return;
    const rows = await this.redis.getClient().mGet(deviceIds.map((id) => this.key(id)));
    const registrations = rows.flatMap((raw) => {
      if (!raw) return [];
      try { const value = JSON.parse(raw) as PushRegistration; return value.userId === userId ? [value] : []; } catch { return []; }
    });
    const active = (await Promise.all(registrations.map(async (registration) => await this.hasActiveSession(registration) ? registration : null))).filter((registration): registration is PushRegistration => Boolean(registration));
    await Promise.all(active.map(async (registration) => {
      try {
        const status = registration.provider === 'apns' ? await this.sendApns(registration, message) : await this.sendFcm(registration, message);
        if (status === 404 || status === 410) await this.removeDevice(registration.deviceId);
        else if (status < 200 || status >= 300) console.warn('[Push] delivery failed', { provider: registration.provider, status });
      } catch { console.warn('[Push] provider request failed', { provider: registration.provider }); }
    }));
  }

  private async hasActiveSession(registration: PushRegistration) {
    const client = this.redis.getClient();
    const sessionIndexKey = `cinema:v1:user:${registration.userId}:device:${registration.deviceId}:sessions`;
    const sessionIds = await client.sMembers(sessionIndexKey);
    if (sessionIds.length) {
      const rows = await client.mGet(sessionIds.map((id) => `cinema:v1:session:${id}`));
      if (rows.some((raw) => {
        if (!raw) return false;
        try { const session = JSON.parse(raw) as { userId?: string; deviceId?: string }; return session.userId === registration.userId && session.deviceId === registration.deviceId; } catch { return false; }
      })) return true;
    }
    await client.del(sessionIndexKey);
    await this.removeDevice(registration.deviceId);
    return false;
  }

  private alert(message: WatchPushMessage) {
    return message.body ?? ({ followed: 'Someone followed you', friend_request: 'You have a new friend request', friend_accepted: 'Your friend request was accepted', friend_rejected: 'Your friend request was declined', room_presence: 'A friend is watching now' })[message.type];
  }

  private apnsConfiguration() {
    const teamId = process.env.APNS_TEAM_ID?.trim(); const keyId = process.env.APNS_KEY_ID?.trim();
    const privateKey = process.env.APNS_PRIVATE_KEY_B64
      ? Buffer.from(process.env.APNS_PRIVATE_KEY_B64, 'base64').toString('utf8').trim()
      : process.env.APNS_PRIVATE_KEY?.replace(/\\n/g, '\n').trim();
    const topic = process.env.APNS_BUNDLE_ID?.trim();
    if (!teamId || !keyId || !privateKey || !topic) throw new ServiceUnavailableException('APNs is not configured');
    return { teamId, keyId, privateKey, topic };
  }

  private apnsAuthorization() {
    if (this.apnsJwt && this.apnsJwt.expiresAt > Date.now()) return this.apnsJwt.value;
    const config = this.apnsConfiguration(); const now = Math.floor(Date.now() / 1000);
    const header = Buffer.from(JSON.stringify({ alg: 'ES256', kid: config.keyId })).toString('base64url');
    const claims = Buffer.from(JSON.stringify({ iss: config.teamId, iat: now })).toString('base64url');
    const signature = sign('sha256', Buffer.from(`${header}.${claims}`), { key: createPrivateKey(config.privateKey), dsaEncoding: 'ieee-p1363' }).toString('base64url');
    const value = `${header}.${claims}.${signature}`;
    this.apnsJwt = { value, expiresAt: Date.now() + 45 * 60 * 1000 };
    return value;
  }

  private async sendApns(registration: PushRegistration, message: WatchPushMessage) {
    const config = this.apnsConfiguration();
    const origin = registration.environment === 'sandbox' ? 'https://api.sandbox.push.apple.com' : 'https://api.push.apple.com';
    const client = connect(origin);
    return new Promise<number>((resolve, reject) => {
      const timer = setTimeout(() => { client.destroy(); reject(new Error('APNs timeout')); }, 8_000);
      client.once('error', (error) => { clearTimeout(timer); reject(error); });
      const request = client.request({ ':method': 'POST', ':path': `/3/device/${this.decryptToken(registration.tokenCiphertext)}`, authorization: `bearer ${this.apnsAuthorization()}`, 'apns-topic': config.topic, 'apns-push-type': message.action === 'cancel' ? 'background' : 'alert', 'apns-priority': message.action === 'cancel' ? '5' : '10', 'apns-collapse-id': message.notificationId });
      let status = 0;
      request.on('response', (headers) => { status = Number(headers[':status'] ?? 0); });
      request.on('data', () => undefined);
      request.on('end', () => { clearTimeout(timer); client.close(); resolve(status); });
      request.on('error', (error) => { clearTimeout(timer); client.destroy(); reject(error); });
      request.end(JSON.stringify(message.action === 'cancel'
        ? { aps: { 'content-available': 1 }, notificationId: message.notificationId, action: 'cancel', type: message.type }
        : { aps: { alert: { title: message.title ?? 'Watch', body: this.alert(message) }, sound: 'default', 'thread-id': message.type === 'room_presence' ? 'watch-rooms' : 'watch-social' }, notificationId: message.notificationId, action: 'show', type: message.type, ...(message.deepLink ? { deepLink: message.deepLink } : {}) }));
    });
  }

  private fcmConfiguration() {
    const projectId = process.env.FCM_PROJECT_ID?.trim(); const clientEmail = process.env.FCM_CLIENT_EMAIL?.trim();
    const privateKey = process.env.FCM_PRIVATE_KEY_B64
      ? Buffer.from(process.env.FCM_PRIVATE_KEY_B64, 'base64').toString('utf8').trim()
      : process.env.FCM_PRIVATE_KEY?.replace(/\\n/g, '\n').trim();
    if (!projectId || !clientEmail || !privateKey) throw new ServiceUnavailableException('FCM is not configured');
    return { projectId, clientEmail, privateKey };
  }

  private async fcmAuthorization() {
    if (this.fcmAccessToken && this.fcmAccessToken.expiresAt > Date.now()) return this.fcmAccessToken.value;
    const config = this.fcmConfiguration(); const now = Math.floor(Date.now() / 1000);
    const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
    const claims = Buffer.from(JSON.stringify({ iss: config.clientEmail, scope: 'https://www.googleapis.com/auth/firebase.messaging', aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 })).toString('base64url');
    const assertion = `${header}.${claims}.${sign('RSA-SHA256', Buffer.from(`${header}.${claims}`), createPrivateKey(config.privateKey)).toString('base64url')}`;
    const response = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }), signal: AbortSignal.timeout(8_000) });
    const payload = await response.json() as { access_token?: string; expires_in?: number };
    if (!response.ok || !payload.access_token) throw new ServiceUnavailableException('FCM authorization failed');
    this.fcmAccessToken = { value: payload.access_token, expiresAt: Date.now() + Math.max(60, (payload.expires_in ?? 3600) - 300) * 1000 };
    return payload.access_token;
  }

  private async sendFcm(registration: PushRegistration, message: WatchPushMessage) {
    const config = this.fcmConfiguration();
    const data = {
      notificationId: message.notificationId, action: message.action, type: message.type,
      channelId: 'watch_updates',
      ...(message.action === 'show' ? { title: message.title ?? 'Watch', body: this.alert(message) } : {}),
      ...(message.deepLink ? { deepLink: message.deepLink } : {}),
    };
    const response = await fetch(`https://fcm.googleapis.com/v1/projects/${encodeURIComponent(config.projectId)}/messages:send`, {
      method: 'POST', headers: { authorization: `Bearer ${await this.fcmAuthorization()}`, 'content-type': 'application/json' }, signal: AbortSignal.timeout(8_000),
      body: JSON.stringify({ message: { token: this.decryptToken(registration.tokenCiphertext), data, android: { priority: 'high', collapse_key: message.notificationId } } }),
    });
    return response.status;
  }
}
