import { BadRequestException, Body, Controller, Delete, Param, Put, Req, UnauthorizedException } from '@nestjs/common';
import type { Request } from 'express';
import { PushEnvironment, PushNotificationService, PushProvider } from './push-notification.service';
import { SessionService } from './session.service';

@Controller('api/devices')
export class PushController {
  constructor(private readonly sessions: SessionService, private readonly push: PushNotificationService) {}
  private async userId(req: Request) { const value = await this.sessions.getUserId(req); if (!value) throw new UnauthorizedException(); return value; }

  @Put(':deviceId/push-token')
  async register(@Param('deviceId') deviceId: string, @Body() body: { provider?: PushProvider; token?: string; environment?: PushEnvironment }, @Req() req: Request) {
    if (!body.provider || !['apns', 'fcm'].includes(body.provider) || !body.token) throw new BadRequestException('provider and token are required');
    await this.push.register(await this.userId(req), deviceId, body.provider, body.token, body.environment);
    return { ok: true };
  }

  @Delete(':deviceId/push-token')
  async unregister(@Param('deviceId') deviceId: string, @Req() req: Request) {
    await this.push.unregister(await this.userId(req), deviceId);
    return { ok: true };
  }
}
