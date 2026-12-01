import {
  Controller,
  Get,
  NotFoundException,
  Param,
  Req,
  Res,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { CinemaRoomService } from './cinema-room.service';
import {
  loadTrustedPreparedRenditionConfigFromEnv,
  lookupTrustedPreparedRendition,
  type TrustedPreparedRenditionConfig,
} from './prepared-rendition';
import {
  resolvePreparedRenditionFile,
  streamPreparedRenditionFile,
  validatePreparedRenditionPathParams,
} from './prepared-rendition.serve';
import { SessionService } from './session.service';
import { SignalingGateway } from './signaling.gateway';

@Controller('api/prepared-renditions')
export class PreparedRenditionController {
  private readonly config: TrustedPreparedRenditionConfig | null =
    loadTrustedPreparedRenditionConfigFromEnv();

  constructor(
    private readonly sessions: SessionService,
    private readonly rooms: CinemaRoomService,
    private readonly signaling: SignalingGateway,
  ) {}

  @Get(':roomId/:packageId/:version/:file')
  async getFile(
    @Param('roomId') roomIdRaw: string,
    @Param('packageId') packageIdRaw: string,
    @Param('version') versionRaw: string,
    @Param('file') fileRaw: string,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    if (!this.config) {
      throw new NotFoundException();
    }

    const params = validatePreparedRenditionPathParams({
      roomId: roomIdRaw,
      packageId: packageIdRaw,
      version: versionRaw,
      file: fileRaw,
    });
    if (!params.ok) {
      throw new NotFoundException();
    }

    const session = await this.sessions.resolve(this.sessions.getSessionId(req));
    if (!session?.userId) {
      throw new UnauthorizedException();
    }

    const room = await this.rooms.getRoom(params.roomId);
    if (!room) {
      throw new NotFoundException();
    }

    if (room.source.sourceType !== 'url' || !room.source.mediaUrl) {
      throw new NotFoundException();
    }

    const mapped = lookupTrustedPreparedRendition(this.config, room.source.mediaUrl);
    if (
      !mapped
      || mapped.packageId !== params.packageId
      || mapped.version !== params.version
    ) {
      throw new NotFoundException();
    }

    const activeMember = room.members.some(member => member.userId === session.userId
      && (!session.deviceId || member.deviceId === session.deviceId)
      && this.signaling.hasActiveAuthorizedMembership(params.roomId, member));
    if (!activeMember) throw new NotFoundException();

    const resolved = await resolvePreparedRenditionFile(
      this.config,
      params.packageId,
      params.version,
      params.file,
    );
    if (!resolved) {
      throw new NotFoundException();
    }

    await streamPreparedRenditionFile(req, res, resolved);
  }
}
