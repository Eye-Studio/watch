import {
  Controller,
  Get,
  NotFoundException,
  Param,
  Post,
  Req,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request } from 'express';
import { CinemaRoomService } from './cinema-room.service';
import { SignalingGateway } from './signaling.gateway';
import { AccountsService } from './accounts.service';

@Controller('api/admin')
export class AdminController {
  constructor(
    private readonly cinemaRooms: CinemaRoomService,
    private readonly signalingGateway: SignalingGateway,
    private readonly accounts: AccountsService,
  ) {}

  private assertAuthorized(request: Request) {
    const expectedUser = process.env.ADMIN_LOGIN;
    const expectedPassword = process.env.ADMIN_PASSWORD;
    if (!expectedUser || !expectedPassword) {
      throw new UnauthorizedException('Admin authentication is not configured');
    }
    const header = request.headers.authorization ?? '';
    if (!header.startsWith('Basic ')) {
      throw new UnauthorizedException('Authentication required');
    }

    const encoded = header.slice('Basic '.length).trim();
    const decoded = Buffer.from(encoded, 'base64').toString('utf8');
    const separatorIndex = decoded.indexOf(':');
    const user = separatorIndex >= 0 ? decoded.slice(0, separatorIndex) : '';
    const password = separatorIndex >= 0 ? decoded.slice(separatorIndex + 1) : '';

    if (user !== expectedUser || password !== expectedPassword) {
      throw new UnauthorizedException('Invalid credentials');
    }
  }

  @Get('rooms')
  async listRooms(@Req() request: Request) {
    this.assertAuthorized(request);

    const appLinkBase = this.signalingGateway.getAppLinkBase();
    const rooms = await this.cinemaRooms.listRooms();
    return Promise.all(
      rooms.map(async (room) => {
        const inviteToken =
          room.inviteToken ??
          (await this.cinemaRooms.getOrCreateRoomInviteToken(room.roomId));
        const inviteLink = inviteToken
          ? `${appLinkBase}/join?token=${inviteToken}`
          : null;

        return {
          roomId: room.roomId,
          inviteLink,
          persistent: Boolean(room.persistent),
          sourceType: room.source.sourceType,
          mediaUrl: room.source.mediaUrl ?? null,
          storedMembers: room.members.length,
          onlineMembers: room.members.filter(({ socketId }) =>
            this.signalingGateway.server.sockets.sockets.has(socketId),
          ).length,
          playbackPaused: room.playback.paused,
          createdAt: room.createdAt,
          updatedAt: room.updatedAt,
        };
      }),
    );
  }

  @Post('rooms/:roomId/kill')
  async killRoom(@Req() request: Request, @Param('roomId') roomId: string) {
    this.assertAuthorized(request);

    const room = await this.signalingGateway.closeRoomForAdmin(roomId);
    if (!room) {
      throw new NotFoundException('Room not found');
    }

    return { ok: true, roomId };
  }

  @Get('reports')
  async reports(@Req() request: Request) {
    this.assertAuthorized(request);
    return { reports: await this.accounts.listReports() };
  }

  @Post('reports/:reportId/resolve')
  async resolveReport(@Req() request: Request, @Param('reportId') reportId: string) {
    this.assertAuthorized(request);
    await this.accounts.resolveReport(reportId);
    return { ok: true };
  }
}
