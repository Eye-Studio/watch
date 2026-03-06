import { Controller, Get, Param, NotFoundException } from '@nestjs/common';
import { RoomStateService } from './room-state.service';

@Controller('rooms')
export class RoomStateController {
  constructor(private readonly roomState: RoomStateService) {}

  @Get(':roomId/state')
  async getState(@Param('roomId') roomId: string) {
    const state = await this.roomState.getRoom(roomId);
    if (!state) {
      throw new NotFoundException('Room state not found');
    }
    return state;
  }
}