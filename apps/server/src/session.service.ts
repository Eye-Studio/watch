import { Injectable } from '@nestjs/common';
import { randomBytes } from 'crypto';
import { Request, Response } from 'express';
import { RedisService } from './redis.service';

@Injectable()
export class SessionService {
  private readonly cookieName = process.env.SESSION_COOKIE_NAME ?? 'watch_sid';
  private readonly ttlSec = Number(process.env.SESSION_TTL_SEC ?? 60 * 60 * 24 * 365);

  constructor(private readonly redis: RedisService) {}

  async create(userId: string, deviceId?: string) {
    const sid = randomBytes(32).toString('base64url');
    await this.redis.getClient().set(
      `cinema:v1:session:${sid}`,
      JSON.stringify({ userId, deviceId }),
      { EX: this.ttlSec },
    );
    if (deviceId) await this.redis.getClient().sAdd(`cinema:v1:user:${userId}:device:${deviceId}:sessions`, sid);
    return sid;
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
    if (!sid) return null;
    const raw = await this.redis.getClient().get(`cinema:v1:session:${sid}`);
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

  async bindDevice(req: Pick<Request, 'headers'>, deviceId: string) {
    const sid = this.getSessionId(req);
    const session = await this.resolve(sid);
    if (!sid || !session) return false;
    await this.redis.getClient().multi()
      .set(`cinema:v1:session:${sid}`, JSON.stringify({ ...session, deviceId }), { EX: this.ttlSec })
      .sAdd(`cinema:v1:user:${session.userId}:device:${deviceId}:sessions`, sid)
      .exec();
    return true;
  }

  async destroy(req: Pick<Request, 'headers'>) {
    const sid = this.getSessionId(req);
    if (sid) await this.redis.getClient().del(`cinema:v1:session:${sid}`);
  }

  async revokeDevice(userId: string, deviceId: string) {
    const key = `cinema:v1:user:${userId}:device:${deviceId}:sessions`;
    const ids = await this.redis.getClient().sMembers(key);
    if (ids.length) await this.redis.getClient().del(ids.map((id) => `cinema:v1:session:${id}`));
    await this.redis.getClient().del(key);
  }
}
