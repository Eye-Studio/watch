import { Injectable } from '@nestjs/common';
import { RedisService } from './redis.service';

export interface RoomVideoState {
  roomId: string;
  ownerSocketId: string;   // текущий раздающий
  fileName: string;
  mime: string;
  durationSec: number;     // длительность видео в секундах
  currentTimeSec: number;  // на какой секунде “стоит” сейчас
  isPlaying: boolean;
  updatedAt: number;       // timestamp (ms)
}

@Injectable()
export class RoomStateService {
  private readonly roomStateTtlSec = Number(process.env.ROOM_STATE_TTL_SEC ?? 86400);

  constructor(private readonly redisService: RedisService) {}

  private roomKey(roomId: string) {
    return `room:${roomId}:state`;
  }

  async getRoom(roomId: string): Promise<RoomVideoState | null> {
    const rawState = await this.redisService.getClient().get(this.roomKey(roomId));
    if (!rawState) return null;

    return JSON.parse(rawState) as RoomVideoState;
  }

  async setRoom(state: RoomVideoState) {
    await this.redisService
      .getClient()
      .set(this.roomKey(state.roomId), JSON.stringify(state), { EX: this.roomStateTtlSec });
  }

  async updateRoom(roomId: string, patch: Partial<Omit<RoomVideoState, 'roomId'>>) {
    const prev = await this.getRoom(roomId);
    if (!prev) return;

    const nextState: RoomVideoState = {
      ...prev,
      ...patch,
      updatedAt: Date.now(),
    };

    await this.setRoom(nextState);
  }

  async clearOwner(socketId: string, roomId: string) {
    const state = await this.getRoom(roomId);
    if (!state) return;
    if (state.ownerSocketId !== socketId) return;

    await this.redisService.getClient().del(this.roomKey(roomId));
  }
}