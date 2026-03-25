import { Module } from '@nestjs/common';
import { SignalingGateway } from './signaling.gateway';
import { RoomStateService } from './room-state.service';
import { RoomStateController } from './room-state.controller';
import { RedisService } from './redis.service';
import { CinemaRoomService } from './cinema-room.service';
import { QrController } from './qr.controller';
import { AdminController } from './admin.controller';

@Module({
  imports: [],
  controllers: [RoomStateController, QrController, AdminController],
  providers: [
    SignalingGateway,
    RoomStateService,
    RedisService,
    CinemaRoomService,
  ],
})
export class AppModule {}
