import { Module } from '@nestjs/common';
import { SignalingGateway } from './signaling.gateway';
import { RoomStateService } from './room-state.service';
import { RoomStateController } from './room-state.controller';
import { RedisService } from './redis.service';
import { CinemaRoomService } from './cinema-room.service';
import { QrController } from './qr.controller';
import { AdminController } from './admin.controller';
import { AccountsService } from './accounts.service';
import { AuthController } from './auth.controller';
import { OAuthService } from './oauth.service';
import { SessionService } from './session.service';
import { SocialController } from './social.controller';
import { AppleIdentityService } from './apple-identity.service';

@Module({
  imports: [],
  controllers: [RoomStateController, QrController, AdminController, AuthController, SocialController],
  providers: [
    SignalingGateway,
    RoomStateService,
    RedisService,
    CinemaRoomService,
    AccountsService,
    OAuthService,
    SessionService,
    AppleIdentityService,
  ],
})
export class AppModule {}
