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
import { PushController } from './push.controller';
import { PushNotificationService } from './push-notification.service';
import { AppLinksController } from './app-links.controller';
import { RoomLifecycleNotificationService } from './room-lifecycle-notification.service';
import { FeedbackController } from './feedback.controller';
import { FeedbackService } from './feedback.service';
import { ReviewerAuthService } from './reviewer-auth.service';
import { PreparedRenditionController } from './prepared-rendition.controller';

@Module({
  imports: [],
  controllers: [RoomStateController, QrController, AdminController, AuthController, SocialController, PushController, AppLinksController, FeedbackController, PreparedRenditionController],
  providers: [
    SignalingGateway,
    RoomStateService,
    RedisService,
    CinemaRoomService,
    AccountsService,
    OAuthService,
    SessionService,
    AppleIdentityService,
    PushNotificationService,
    RoomLifecycleNotificationService,
    FeedbackService,
    ReviewerAuthService,
  ],
})
export class AppModule {}
