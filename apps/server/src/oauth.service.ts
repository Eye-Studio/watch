import { BadRequestException, Injectable } from '@nestjs/common';
import { createHash, randomBytes } from 'crypto';
import { AccountsService } from './accounts.service';
import { AuthProvider } from './auth.types';
import { RedisService } from './redis.service';

const providers = {
  google: { authorize: 'https://accounts.google.com/o/oauth2/v2/auth', token: 'https://oauth2.googleapis.com/token', scope: 'openid email profile' },
  yandex: { authorize: 'https://oauth.yandex.com/authorize', token: 'https://oauth.yandex.com/token', scope: 'login:email login:info login:avatar' },
  vk: { authorize: 'https://id.vk.ru/authorize', token: 'https://id.vk.ru/oauth2/auth', scope: 'email phone' },
} satisfies Record<AuthProvider, { authorize: string; token: string; scope: string }>;

@Injectable()
export class OAuthService {
  constructor(private readonly redis: RedisService, private readonly accounts: AccountsService) {}

  isProvider(value: string): value is AuthProvider { return value in providers; }
  private env(provider: AuthProvider, suffix: 'CLIENT_ID' | 'CLIENT_SECRET') {
    const value = process.env[`${provider.toUpperCase()}_${suffix}`];
    if (!value) throw new BadRequestException(`Missing ${provider.toUpperCase()}_${suffix}`);
    return value;
  }
  private callbackUrl(provider: AuthProvider) {
    return `${(process.env.AUTH_CALLBACK_BASE ?? 'http://localhost:3000').replace(/\/$/, '')}/auth/${provider}/callback`;
  }

  async start(provider: AuthProvider, returnTo?: string) {
    const state = randomBytes(24).toString('base64url');
    const verifier = provider === 'vk' ? randomBytes(32).toString('base64url') : undefined;
    await this.redis.getClient().set(`cinema:v1:oauth-state:${state}`, JSON.stringify({ provider, returnTo, verifier }), { EX: 600 });
    const params = new URLSearchParams({ response_type: 'code', client_id: this.env(provider, 'CLIENT_ID'), redirect_uri: this.callbackUrl(provider), scope: providers[provider].scope, state });
    if (verifier) {
      params.set('code_challenge', createHash('sha256').update(verifier).digest('base64url'));
      params.set('code_challenge_method', 'S256');
    }
    return `${providers[provider].authorize}?${params}`;
  }

  async callback(provider: AuthProvider, code: string, state: string, deviceId?: string) {
    const key = `cinema:v1:oauth-state:${state}`;
    const raw = await this.redis.getClient().get(key);
    if (!raw) throw new BadRequestException('OAuth state expired');
    await this.redis.getClient().del(key);
    const flow = JSON.parse(raw) as { provider: AuthProvider; returnTo?: string; verifier?: string };
    if (flow.provider !== provider) throw new BadRequestException('OAuth provider mismatch');
    const body = new URLSearchParams({ grant_type: 'authorization_code', code, client_id: this.env(provider, 'CLIENT_ID'), client_secret: this.env(provider, 'CLIENT_SECRET'), redirect_uri: this.callbackUrl(provider) });
    if (flow.verifier) body.set('code_verifier', flow.verifier);
    if (deviceId) body.set('device_id', deviceId);
    const tokenResponse = await fetch(providers[provider].token, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body });
    const token = await tokenResponse.json() as Record<string, unknown>;
    if (!tokenResponse.ok || typeof token.access_token !== 'string') throw new BadRequestException('OAuth token exchange failed');
    const profile = await this.profile(provider, token.access_token, token);
    const result = await this.accounts.findOrCreate(provider, profile.id, { displayName: profile.name, email: profile.email, avatarUrl: profile.avatar });
    return { ...result, returnTo: flow.returnTo };
  }

  private async profile(provider: AuthProvider, accessToken: string, token: Record<string, unknown>) {
    if (provider === 'google') {
      const value = await fetch('https://openidconnect.googleapis.com/v1/userinfo', { headers: { authorization: `Bearer ${accessToken}` } }).then((r) => r.json()) as any;
      return { id: String(value.sub), name: value.name, email: value.email, avatar: value.picture };
    }
    if (provider === 'yandex') {
      const value = await fetch('https://login.yandex.ru/info?format=json', { headers: { authorization: `OAuth ${accessToken}` } }).then((r) => r.json()) as any;
      return { id: String(value.id), name: value.display_name ?? value.real_name, email: value.default_email, avatar: value.default_avatar_id ? `https://avatars.yandex.net/get-yapic/${value.default_avatar_id}/islands-200` : undefined };
    }
    const body = new URLSearchParams({ access_token: accessToken, client_id: this.env('vk', 'CLIENT_ID') });
    const value = await fetch('https://id.vk.ru/oauth2/user_info', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body }).then((r) => r.json()) as any;
    const user = value.user ?? value;
    const id = user.user_id ?? user.id ?? token.user_id;
    if (!id) throw new BadRequestException('VK profile is missing user id');
    return { id: String(id), name: `${user.first_name ?? ''} ${user.last_name ?? ''}`.trim() || undefined, email: user.email, avatar: user.avatar };
  }
}
