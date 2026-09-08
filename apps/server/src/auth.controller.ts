import { BadRequestException, Body, Controller, Delete, Get, Param, Post, Query, Req, Res, UnauthorizedException } from '@nestjs/common';
import { randomBytes } from 'crypto';
import type { Request, Response } from 'express';
import { AccountsService } from './accounts.service';
import { AppleIdentityService } from './apple-identity.service';
import { CinemaRoomService } from './cinema-room.service';
import { OAuthService } from './oauth.service';
import { RedisService } from './redis.service';
import { SessionService } from './session.service';
import { ReviewerAuthService } from './reviewer-auth.service';

@Controller()
export class AuthController {
  constructor(private readonly oauth: OAuthService, private readonly sessions: SessionService, private readonly accounts: AccountsService, private readonly redis: RedisService, private readonly rooms: CinemaRoomService, private readonly appleIdentity: AppleIdentityService, private readonly reviewerAuth: ReviewerAuthService) {}
  private readonly pairingPendingTtlSec = Math.max(600, Number(process.env.DEVICE_PAIRING_PENDING_TTL_SEC ?? 900));
  private readonly pairingApprovedTtlSec = Math.max(600, Number(process.env.DEVICE_PAIRING_APPROVED_TTL_SEC ?? 900));
  private async userId(req: Request) { const id = await this.sessions.getUserId(req); if (!id) throw new UnauthorizedException(); return id; }
  private frontendUrl() { return new URL(process.env.FRONTEND_URL ?? 'http://localhost:3100'); }
  private frontendRedirect(returnTo: string) {
    const frontend = this.frontendUrl();
    const basePath = frontend.pathname.replace(/\/$/, '');
    const target = basePath && !returnTo.startsWith(`${basePath}/`) && returnTo !== basePath ? `${basePath}${returnTo}` : returnTo;
    return new URL(target, frontend.origin).toString();
  }

  @Get('api/client-region')
  async clientRegion(@Req() req: Request) {
    const headerCountry = String(req.headers['cf-ipcountry'] ?? req.headers['x-country-code'] ?? '').trim().toUpperCase();
    if (/^[A-Z]{2}$/.test(headerCountry)) return { countryCode: headerCountry, foreign: headerCountry !== 'RU' };
    return { countryCode: null, foreign: false };
  }

  @Get('auth/:provider')
  async auth(@Param('provider') name: string, @Query() query: Record<string, string>, @Res() res: Response) {
    if (!this.oauth.isProvider(name)) throw new BadRequestException('Unknown provider');
    if (query.error) return res.status(400).send(`OAuth error: ${query.error}`);
    if (!query.code) return res.redirect(await this.oauth.start(name, query.returnTo));
    if (!query.state) throw new BadRequestException('Invalid OAuth callback');
    const result = await this.oauth.callback(name, query.code, query.state, query.device_id);
    const frontendOrigin = this.frontendUrl().origin;
    const httpsMobileCallback = `${frontendOrigin}/mobile/oauth`;
    if (result.returnTo === 'watch://oauth' || result.returnTo === httpsMobileCallback) {
      const mobileCode = randomBytes(32).toString('base64url');
      await this.redis.getClient().set(`cinema:v1:mobile-auth:${mobileCode}`, result.user.id, { EX: 120 });
      const callback = new URL(result.returnTo);
      callback.searchParams.set('ok', 'true');
      callback.searchParams.set('code', mobileCode);
      return res.redirect(callback.toString());
    }
    this.sessions.setCookie(res, await this.sessions.create(result.user.id));
    if (result.returnTo?.startsWith('/') && !result.returnTo.startsWith('//')) {
      return res.redirect(this.frontendRedirect(result.returnTo));
    }
    const payload = JSON.stringify({ ok: true, provider: name, userId: result.user.id });
    const origin = this.frontendUrl().origin;
    res.type('html');
    return res.send(`<!doctype html><html><head><meta charset="utf-8"><title>Watch</title></head><body><script>try{window.opener&&window.opener.postMessage(${payload},${JSON.stringify(origin)})}catch{}setTimeout(()=>window.close(),150)</script></body></html>`);
  }
  @Get('api/me')
  async me(@Req() req: Request) {
    const id = await this.userId(req);
    const [user, devices] = await Promise.all([this.accounts.getUser(id), this.accounts.listDevices(id)]);
    const devicesWithPresence = await Promise.all(devices.map(async (device) => {
      const raw = await this.redis.getClient().get(`cinema:v1:device:${device.id}`);
      const presence = raw ? JSON.parse(raw) as { state?: string; socketId?: string } : null;
      return { ...device, online: Boolean(presence?.socketId) && presence?.state !== 'offline' };
    }));
    return { user, devices: devicesWithPresence };
  }
  @Post('api/socket-ticket')
  async socketTicket(@Req() req: Request) {
    return { ticket: await this.sessions.createSocketTicket(await this.userId(req)) };
  }
  @Post('api/mobile-session')
  async mobileSession(@Body() body: {
    code?: string; deviceId?: string; name?: string;
    type?: 'ios' | 'android' | 'tv';
    platform?: 'ios' | 'android';
    client?: 'app';
    formFactor?: 'phone' | 'tablet' | 'tv' | 'projector' | 'car';
  }) {
    if (!body.code || !body.deviceId) throw new BadRequestException('code and deviceId are required');
    const key = `cinema:v1:mobile-auth:${body.code}`;
    const userId = await this.redis.getClient().getDel(key);
    if (!userId) throw new BadRequestException('Mobile authorization expired');
    const platform = body.platform === 'ios' || body.type === 'ios' ? 'ios' : 'android';
    const type = body.type ?? (platform === 'ios' ? 'ios' : 'android');
    await this.accounts.saveDevice(userId, {
      id: body.deviceId,
      name: body.name?.trim() || `${platform === 'ios' ? 'iPhone' : 'Android'} · ${body.deviceId.slice(-4)}`,
      type,
      platform,
      client: body.client ?? 'app',
      formFactor: body.formFactor ?? (type === 'tv' ? 'tv' : 'phone'),
    });
    return { accessToken: await this.sessions.create(userId, body.deviceId) };
  }
  @Post('api/mobile-session/apple')
  async appleNative(@Body() body: {
    identityToken?: string; authorizationCode?: string; nonce?: string; deviceId?: string; name?: string;
    givenName?: string; familyName?: string; email?: string; formFactor?: 'phone' | 'tablet';
  }) {
    if (!body.identityToken || !body.authorizationCode || !body.nonce || !body.deviceId) throw new BadRequestException('identityToken, authorizationCode, nonce and deviceId are required');
    this.appleIdentity.assertTokenExchangeConfigured();
    const identity = await this.appleIdentity.verify(body.identityToken, body.nonce);
    const displayName = [body.givenName?.trim(), body.familyName?.trim()].filter(Boolean).join(' ') || null;
    const { user } = await this.accounts.findOrCreate('apple', identity.subject, {
      displayName,
      email: identity.email ?? body.email?.trim() ?? null,
    });
    await this.appleIdentity.exchangeAuthorizationCode(user.id, body.authorizationCode);
    await this.accounts.saveDevice(user.id, {
      id: body.deviceId,
      name: body.name?.trim() || `iPhone · ${body.deviceId.slice(-4)}`,
      type: 'ios', platform: 'ios', client: 'app', formFactor: body.formFactor ?? 'phone',
    });
    return { accessToken: await this.sessions.create(user.id, body.deviceId), user };
  }
  @Post('api/mobile-session/reviewer')
  async reviewerSession(@Body() body: {
    login?: string; password?: string; deviceId?: string; name?: string;
    type?: 'ios' | 'android' | 'tv'; platform?: 'ios' | 'android'; client?: 'app'; formFactor?: 'phone' | 'tablet' | 'tv';
  }, @Req() req: Request) {
    return this.reviewerAuth.login(body.login, body.password, body, req.ip || req.socket?.remoteAddress || 'unknown');
  }
  @Post('api/devices/current')
  async registerCurrentDevice(@Body() body: {
    deviceId?: string; name?: string; type?: 'pwa' | 'ios' | 'android' | 'tv' | 'unknown';
    platform?: 'ios' | 'android' | 'macos' | 'windows' | 'linux' | 'unknown';
    client?: 'app' | 'pwa' | 'chrome' | 'yandex' | 'safari' | 'firefox' | 'edge' | 'browser';
    formFactor?: 'phone' | 'tablet' | 'desktop' | 'tv' | 'projector' | 'car';
  }, @Req() req: Request) {
    if (!body.deviceId) throw new BadRequestException('deviceId is required');
    const userId = await this.userId(req);
    const device = await this.accounts.saveDevice(userId, {
      id: body.deviceId,
      name: body.name?.trim() || `browser-${body.deviceId.slice(-4)}`,
      type: body.type ?? 'unknown',
      platform: body.platform,
      client: body.client,
      formFactor: body.formFactor,
    });
    await this.sessions.bindDevice(req, body.deviceId);
    return { device };
  }
  @Post('api/logout')
  async logout(@Req() req: Request, @Res() res: Response) {
    const session = await this.sessions.resolve(this.sessions.getSessionId(req));
    await this.sessions.destroy(req);
    if (session?.deviceId) await this.accounts.removeDevice(session.userId, session.deviceId);
    this.sessions.clearCookie(res);
    return res.json({ ok: true });
  }
  @Delete('api/account')
  async deleteAccount(@Body() body: { confirmation?: string }, @Req() req: Request, @Res() res: Response) {
    if (body.confirmation !== 'DELETE') throw new BadRequestException('confirmation must be DELETE');
    const userId = await this.userId(req);
    try { await this.appleIdentity.revokeUser(userId); } catch { console.error('Apple token revocation failed during account deletion'); }
    await this.redis.getClient().del(`cinema:v1:apple-refresh:${userId}`);
    await this.rooms.anonymizeUser(userId);
    await this.accounts.deleteAccount(userId);
    await this.sessions.revokeUser(userId);
    this.sessions.clearCookie(res);
    return res.json({ ok: true });
  }

  @Post('api/device-pairings')
  async beginPairing(@Body() body: { deviceId?: string; name?: string; type?: string; platform?: string; client?: string; formFactor?: string }, @Req() req: Request) {
    if (!body.deviceId) throw new BadRequestException('deviceId is required');
    const token = randomBytes(32).toString('base64url');
    const code = String(Math.floor(100000 + Math.random() * 900000));
    const userId = await this.sessions.getUserId(req);
    await this.redis.getClient().set(`cinema:v1:pair:${token}`, JSON.stringify({ ...body, code, status: 'pending', userId }), { EX: this.pairingPendingTtlSec });
    return { token, code, approvalUrl: `${process.env.FRONTEND_URL ?? 'http://localhost:3100'}/join?pairToken=${token}`, expiresIn: this.pairingPendingTtlSec };
  }

  @Post('api/device-pairings/:token/scan')
  async scanPairing(@Param('token') token: string, @Body() body: { deviceId?: string; name?: string; type?: string; platform?: string; client?: string; formFactor?: string }, @Req() req: Request, @Res() res: Response) {
    if (!body.deviceId) throw new BadRequestException('deviceId is required');
    const client = this.redis.getClient();
    const lock = await client.set(`cinema:v1:pair-scan:${token}`, body.deviceId, { NX: true, EX: 30 });
    if (lock !== 'OK') throw new BadRequestException('QR code is already being processed');
    const key = `cinema:v1:pair:${token}`;
    const raw = await client.get(key);
    if (!raw) throw new BadRequestException('Pairing expired');
    const pairing = JSON.parse(raw) as Record<string, unknown> & { deviceId: string; userId?: string; status?: string };
    if (pairing.deviceId === body.deviceId) throw new BadRequestException('Cannot scan this device itself');
    const scannerUserId = await this.sessions.getUserId(req);
    const targetUserId = typeof pairing.userId === 'string' ? pairing.userId : null;
    if (Boolean(scannerUserId) !== Boolean(targetUserId)) {
      const userId = scannerUserId ?? targetUserId!;
      const receivingDevice = scannerUserId ? pairing : body;
      await this.accounts.saveDevice(userId, {
        id: String(receivingDevice.deviceId), name: String(receivingDevice.name || receivingDevice.deviceId), type: String(receivingDevice.type || 'unknown') as never,
        platform: receivingDevice.platform as never, client: receivingDevice.client as never, formFactor: receivingDevice.formFactor as never,
      });
      if (scannerUserId) {
        // Prepare the target session before publishing the approved state. The target
        // may retry this GET when a response is lost, so the access token must stay
        // stable instead of being created after destructively consuming the pairing.
        const accessToken = await this.sessions.create(userId, pairing.deviceId);
        await client.set(key, JSON.stringify({ ...pairing, status: 'approved', userId, accessToken }), { EX: this.pairingApprovedTtlSec });
        return res.json({ action: 'authorize-target' });
      }
      this.sessions.setCookie(res, await this.sessions.create(userId, body.deviceId));
      await client.del(key);
      return res.json({ action: 'authorized-scanner' });
    }
    await client.set(key, JSON.stringify({ ...pairing, status: 'room_pending', scannerDeviceId: body.deviceId, scannerUserId }), { EX: this.pairingApprovedTtlSec });
    return res.json({ action: 'create-room', pairToken: token });
  }
  @Post('api/device-pairings/:token/approve')
  async approvePairing(@Param('token') token: string, @Req() req: Request) {
    const userId = await this.userId(req); const key = `cinema:v1:pair:${token}`; const raw = await this.redis.getClient().get(key);
    if (!raw) throw new BadRequestException('Pairing expired');
    const pairing = JSON.parse(raw); pairing.status = 'approved'; pairing.userId = userId;
    await this.accounts.saveDevice(userId, {
      id: pairing.deviceId, name: pairing.name || pairing.deviceId, type: pairing.type || 'unknown',
      platform: pairing.platform, client: pairing.client, formFactor: pairing.formFactor,
    });
    pairing.accessToken = await this.sessions.create(userId, pairing.deviceId);
    await this.redis.getClient().set(key, JSON.stringify(pairing), { EX: this.pairingApprovedTtlSec }); return { ok: true };
  }
  @Get('api/device-pairings/:token')
  async pairingStatus(@Param('token') token: string, @Res() res: Response) {
    const key = `cinema:v1:pair:${token}`; const raw = await this.redis.getClient().get(key); if (!raw) throw new BadRequestException('Pairing expired');
    const pairing = JSON.parse(raw); if (pairing.status !== 'approved') return res.json({ status: pairing.status ?? 'pending' });
    // Do not delete an approved pairing on its first read. HTTP delivery is not an
    // acknowledgement: Android TV must be able to repeat the poll after a dropped
    // response and receive the exact same session token.
    const accessToken = pairing.accessToken ?? await this.sessions.create(pairing.userId, pairing.deviceId);
    if (!pairing.accessToken) await this.redis.getClient().set(key, JSON.stringify({ ...pairing, accessToken }), { EX: this.pairingApprovedTtlSec });
    this.sessions.setCookie(res, accessToken);
    return res.json({ status: 'approved', accessToken });
  }
  @Delete('api/devices/:deviceId')
  async removeDevice(@Param('deviceId') deviceId: string, @Req() req: Request) { const userId = await this.userId(req); await this.accounts.removeDevice(userId, deviceId); await this.sessions.revokeDevice(userId, deviceId); return { ok: true }; }
}
