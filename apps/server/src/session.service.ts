import { Injectable } from '@nestjs/common';
import { createHmac, randomBytes, timingSafeEqual } from 'crypto';
import { Request, Response } from 'express';
import { RedisService } from './redis.service';

@Injectable()
export class SessionService {
  private readonly cookieName = process.env.SESSION_COOKIE_NAME ?? 'watch_sid';
  private readonly ttlSec = Number(process.env.SESSION_TTL_SEC ?? 60 * 60 * 24 * 365);
  private readonly sessionSecret = process.env.SESSION_SECRET ?? (process.env.NODE_ENV === 'production' ? '' : 'watch-local-development-secret');

  constructor(private readonly redis: RedisService) {
    if (!this.sessionSecret) throw new Error('SESSION_SECRET is required in production');
  }

  private sign(sid: string) {
    return createHmac('sha256', this.sessionSecret).update(sid).digest('base64url');
  }

  private encode(sid: string) {
    return `${sid}.${this.sign(sid)}`;
  }

  private decode(value: string | null | undefined) {
    if (!value) return null;
    const separator = value.lastIndexOf('.');
    if (separator < 1) return null;
    const sid = value.slice(0, separator);
    const signature = value.slice(separator + 1);
    const expected = Buffer.from(this.sign(sid));
    const actual = Buffer.from(signature);
    return actual.length === expected.length && timingSafeEqual(actual, expected) ? sid : null;
  }

  async create(userId: string, deviceId?: string) {
    const sid = randomBytes(32).toString('base64url');
    await this.redis.getClient().set(
      `cinema:v1:session:${sid}`,
      JSON.stringify({ userId, deviceId }),
      { EX: this.ttlSec },
    );
    if (deviceId) await this.redis.getClient().sAdd(`cinema:v1:user:${userId}:device:${deviceId}:sessions`, sid);
    return this.encode(sid);
  }

  setCookie(res: Response, sid: string) {
    const parts = [
      `${this.cookieName}=${encodeURIComponent(sid)}`,
      'Path=/',
      'HttpOnly',
      'SameSite=Lax',
      `Max-Age=${this.ttlSec}`,
    ];
    if (process.env.NODE_ENV === 'production') parts.push('Secure');
    res.append('Set-Cookie', parts.join('; '));
  }

  clearCookie(res: Response) {
    res.append('Set-Cookie', `${this.cookieName}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
  }

  getSessionId(req: Pick<Request, 'headers'>) {
    const bearer = req.headers.authorization?.match(/^Bearer\s+(.+)$/i)?.[1];
    if (bearer) return bearer;
    return this.getSessionIdFromCookie(req.headers.cookie);
  }

  getSessionIdFromCookie(cookie?: string) {
    for (const pair of cookie?.split(';') ?? []) {
      const [name, ...value] = pair.trim().split('=');
      if (name === this.cookieName) return decodeURIComponent(value.join('='));
    }
    return null;
  }

  async resolve(sid: string | null | undefined) {
    const decodedSid = this.decode(sid);
    if (!decodedSid) return null;
    const raw = await this.redis.getClient().get(`cinema:v1:session:${decodedSid}`);
    if (!raw) return null;
    try {
      return JSON.parse(raw) as { userId: string; deviceId?: string };
    } catch {
      return null;
    }
  }

  async getUserId(req: Pick<Request, 'headers'>) {
    return (await this.resolve(this.getSessionId(req)))?.userId ?? null;
  }

  async createSocketTicket(userId: string) {
    const ticket = randomBytes(32).toString('base64url');
    await this.redis.getClient().set(
      `cinema:v1:socket-ticket:${ticket}`,
      userId,
      { EX: 60 },
    );
    return ticket;
  }

  async resolveSocketAuthorization(value: string | null | undefined) {
    const session = await this.resolve(value);
    if (session) return session;
    if (!value) return null;
    const userId = await this.redis.getClient().get(`cinema:v1:socket-ticket:${value}`);
    return userId ? { userId } : null;
  }

  async bindDevice(req: Pick<Request, 'headers'>, deviceId: string) {
    const sid = this.getSessionId(req);
    const session = await this.resolve(sid);
    const decodedSid = this.decode(sid);
    if (!decodedSid || !session) return false;
    await this.redis.getClient().multi()
      .set(`cinema:v1:session:${decodedSid}`, JSON.stringify({ ...session, deviceId }), { EX: this.ttlSec })
      .sAdd(`cinema:v1:user:${session.userId}:device:${deviceId}:sessions`, decodedSid)
      .exec();
    return true;
  }

  async destroy(req: Pick<Request, 'headers'>) {
    const sid = this.getSessionId(req);
    const decodedSid = this.decode(sid);
    if (decodedSid) await this.redis.getClient().del(`cinema:v1:session:${decodedSid}`);
  }

  async revokeDevice(userId: string, deviceId: string) {
    const key = `cinema:v1:user:${userId}:device:${deviceId}:sessions`;
    const ids = await this.redis.getClient().sMembers(key);
    if (ids.length) await this.redis.getClient().del(ids.map((id) => `cinema:v1:session:${id}`));
    await this.redis.getClient().del(key);
  }

  async revokeUser(userId: string) {
    const client = this.redis.getClient();
    let cursor = '0';
    const sessionKeys: string[] = [];
    do {
      const result = await client.scan(cursor, { MATCH: 'cinema:v1:session:*', COUNT: 200 });
      cursor = result.cursor;
      if (result.keys.length) {
        const values = await client.mGet(result.keys);
        values.forEach((raw, index) => {
          if (!raw) return;
          try { if ((JSON.parse(raw) as { userId?: string }).userId === userId) sessionKeys.push(result.keys[index]); } catch { /* ignore malformed expired sessions */ }
        });
      }
    } while (cursor !== '0');
    if (sessionKeys.length) await client.del(sessionKeys);
  }
}
