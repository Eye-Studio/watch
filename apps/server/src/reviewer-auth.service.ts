import { HttpException, HttpStatus, Injectable, UnauthorizedException } from '@nestjs/common';
import { createHash, scrypt as scryptCallback, timingSafeEqual } from 'crypto';
import { promisify } from 'util';
import { AccountsService } from './accounts.service';
import { RedisService } from './redis.service';
import { SessionService } from './session.service';

const scrypt = promisify(scryptCallback);

interface ReviewerAccount {
  login: string;
  displayName: string;
  salt: string;
  hash: string;
}

interface ReviewerDevice {
  deviceId?: string;
  name?: string;
  type?: 'ios' | 'android' | 'tv';
  platform?: 'ios' | 'android';
  client?: 'app';
  formFactor?: 'phone' | 'tablet' | 'tv';
}

@Injectable()
export class ReviewerAuthService {
  constructor(private readonly accounts: AccountsService, private readonly sessions: SessionService, private readonly redis: RedisService) {}

  private configuredAccounts(): ReviewerAccount[] {
    const raw = process.env.REVIEW_ACCOUNTS_JSON_B64
      ? Buffer.from(process.env.REVIEW_ACCOUNTS_JSON_B64, 'base64').toString('utf8')
      : process.env.REVIEW_ACCOUNTS_JSON;
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw) as ReviewerAccount[];
      return Array.isArray(parsed) ? parsed.filter((entry) => entry?.login && entry?.salt && entry?.hash && entry?.displayName) : [];
    } catch {
      return [];
    }
  }

  async login(loginRaw: string | undefined, password: string | undefined, device: ReviewerDevice, ip: string) {
    const login = String(loginRaw ?? '').trim().toLowerCase();
    if (!login || !password || !device.deviceId) throw new UnauthorizedException('Неверный логин или пароль');
    const fingerprint = createHash('sha256').update(`${ip}\0${login}`).digest('hex');
    const rateKey = `cinema:v1:review-login-rate:${fingerprint}`;
    const attempts = await this.redis.getClient().incr(rateKey);
    if (attempts === 1) await this.redis.getClient().expire(rateKey, 600);
    if (attempts > 5) throw new HttpException('Слишком много попыток. Попробуйте позже', HttpStatus.TOO_MANY_REQUESTS);

    const configured = this.configuredAccounts();
    const account = configured.find((entry) => entry.login.toLowerCase() === login);
    const fallbackSalt = Buffer.alloc(16);
    const fallbackHash = Buffer.alloc(32);
    const salt = account ? Buffer.from(account.salt, 'base64') : fallbackSalt;
    const expected = account ? Buffer.from(account.hash, 'base64') : fallbackHash;
    const actual = await scrypt(password, salt, expected.length) as Buffer;
    if (!account || expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
      throw new UnauthorizedException('Неверный логин или пароль');
    }

    const { user } = await this.accounts.findOrCreate('review', login, { displayName: account.displayName, email: null });
    const platform = device.platform ?? (device.type === 'ios' ? 'ios' : 'android');
    const type = device.type ?? (platform === 'ios' ? 'ios' : 'android');
    await this.accounts.saveDevice(user.id, {
      id: device.deviceId,
      name: device.name?.trim() || `Review ${platform} · ${device.deviceId.slice(-4)}`,
      type,
      platform,
      client: device.client ?? 'app',
      formFactor: device.formFactor ?? (type === 'tv' ? 'tv' : 'phone'),
    });
    await this.redis.getClient().del(rateKey);
    return { accessToken: await this.sessions.create(user.id, device.deviceId), user };
  }
}
