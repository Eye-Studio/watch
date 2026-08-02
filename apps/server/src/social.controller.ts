import { Body, Controller, Delete, Get, Param, Post, Req, UnauthorizedException } from '@nestjs/common';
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
  @Get('profiles/:shareId/relationship')
  async relationship(@Param('shareId') shareId: string, @Req() req: Request) { return this.accounts.relationship(await this.uid(req), shareId); }
  @Post('friend-requests/:senderId/accept')
  async accept(@Param('senderId') senderId: string, @Req() req: Request) { await this.accounts.acceptFriend(await this.uid(req), senderId); return { ok: true }; }
  @Get('social')
  async social(@Req() req: Request) { const userId = await this.uid(req); return { ...(await this.accounts.social(userId)), rooms: await this.rooms.listRoomsForUserNetwork(userId) }; }
}
