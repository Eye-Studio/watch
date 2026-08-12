import { BadRequestException, Body, Controller, Delete, Get, Param, Post, Query, Req, UnauthorizedException } from '@nestjs/common';
import type { Request } from 'express';
import { AccountsService } from './accounts.service';
import { CinemaRoomService } from './cinema-room.service';
import { SessionService } from './session.service';

@Controller('api')
export class SocialController {
  constructor(private readonly accounts: AccountsService, private readonly sessions: SessionService, private readonly rooms: CinemaRoomService) {}
  private async uid(req: Request) { const id = await this.sessions.getUserId(req); if (!id) throw new UnauthorizedException(); return id; }
  @Get('profiles/:shareId')
  async profile(@Param('shareId') shareId: string) { return { user: await this.accounts.getByShareId(shareId) }; }
  @Post('profiles/:shareId/follow')
  async follow(@Param('shareId') shareId: string, @Req() req: Request) { return { user: await this.accounts.follow(await this.uid(req), shareId) }; }
  @Delete('profiles/:shareId/follow')
  async unfollow(@Param('shareId') shareId: string, @Req() req: Request) { await this.accounts.unfollow(await this.uid(req), shareId); return { ok: true }; }
  @Post('profiles/:shareId/friend-request')
  async request(@Param('shareId') shareId: string, @Req() req: Request) { return this.accounts.requestFriend(await this.uid(req), shareId); }
  @Delete('profiles/:shareId/friend-request')
  async rejectByProfile(@Param('shareId') shareId: string, @Req() req: Request) { return { ok: true, ...(await this.accounts.cancelOrRejectFriendByShareId(await this.uid(req), shareId)) }; }
  @Delete('profiles/:shareId/friend')
  async removeFriend(@Param('shareId') shareId: string, @Req() req: Request) { await this.accounts.removeFriend(await this.uid(req), shareId); return { ok: true }; }
  @Get('profiles/:shareId/relationship')
  async relationship(@Param('shareId') shareId: string, @Req() req: Request) { return this.accounts.relationship(await this.uid(req), shareId); }
  @Post('friend-requests/:senderId/accept')
  async accept(@Param('senderId') senderId: string, @Req() req: Request) { await this.accounts.acceptFriend(await this.uid(req), senderId); return { ok: true }; }
  @Delete('friend-requests/:senderId')
  async reject(@Param('senderId') senderId: string, @Req() req: Request) { await this.accounts.rejectFriend(await this.uid(req), senderId); return { ok: true }; }
  @Get('social/unread')
  async unread(@Req() req: Request) { return this.accounts.socialUnread(await this.uid(req)); }
  @Post('social/read')
  async read(@Req() req: Request) { await this.accounts.markSocialRead(await this.uid(req)); return { ok: true }; }
  @Get('social')
  async social(@Req() req: Request, @Query('deviceId') deviceId?: string) {
    const userId = await this.uid(req);
    const social = await this.accounts.social(userId);
    const history = await Promise.all(social.history.map(async (entry) => {
      const room = await this.rooms.getRoom(entry.roomId);
      return {
        ...entry,
        active: Boolean(room),
        inviteToken: room ? await this.rooms.getOrCreateRoomInviteToken(room.roomId) : null,
        previewUrl: room?.preview?.dataUrl ?? null,
        onlineMembers: room?.members.length ?? 0,
      };
    }));
    return { ...social, history, rooms: await this.rooms.listRoomsForUserNetwork(userId, deviceId?.trim() || undefined) };
  }
  @Post('profiles/:shareId/block')
  async block(@Param('shareId') shareId: string, @Req() req: Request) { return { user: await this.accounts.block(await this.uid(req), shareId) }; }
  @Delete('profiles/:shareId/block')
  async unblock(@Param('shareId') shareId: string, @Req() req: Request) { await this.accounts.unblock(await this.uid(req), shareId); return { ok: true }; }
  @Get('blocked')
  async blocked(@Req() req: Request) { return { users: await this.accounts.listBlocked(await this.uid(req)) }; }
  @Post('profiles/:shareId/report')
  async report(@Param('shareId') shareId: string, @Body() body: { reason?: string; details?: string }, @Req() req: Request) {
    if (!body.reason) throw new BadRequestException('reason is required');
    return this.accounts.report(await this.uid(req), shareId, body.reason, body.details);
  }
  @Post('rooms/:roomId/report')
  async reportRoom(@Param('roomId') roomId: string, @Body() body: { reason?: string; details?: string }, @Req() req: Request) {
    if (!body.reason) throw new BadRequestException('reason is required');
    if (!await this.rooms.getRoom(roomId)) throw new BadRequestException('Room not found');
    return this.accounts.reportRoom(await this.uid(req), roomId, body.reason, body.details);
  }
}
