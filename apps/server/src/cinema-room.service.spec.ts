import { CinemaRoom, CinemaRoomService } from './cinema-room.service';

describe('CinemaRoomService member pruning', () => {
  it('removes socket ids that are no longer connected', async () => {
    const service = new CinemaRoomService({} as never);
    const room = {
      roomId: 'room-1',
      createdAt: 1,
      updatedAt: 1,
      source: { sourceType: 'none' },
      playback: { positionMs: 0, paused: true, updatedAt: 1 },
      members: [
        { deviceId: 'live-device', socketId: 'live-socket', deviceType: 'phone', joinedAt: 1 },
        { deviceId: 'stale-device', socketId: 'stale-socket', deviceType: 'phone', joinedAt: 1 },
      ],
    } satisfies CinemaRoom;
    jest.spyOn(service, 'getRoom').mockResolvedValue(room);
    const save = jest.spyOn(service, 'saveRoom').mockResolvedValue();

    const result = await service.pruneMembers(room.roomId, new Set(['live-socket']));

    expect(result?.members.map((member) => member.socketId)).toEqual(['live-socket']);
    expect(save).toHaveBeenCalledTimes(1);
  });
});
