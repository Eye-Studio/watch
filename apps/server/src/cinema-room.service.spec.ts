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

  it('shows a room owned by a stranger when a friend is currently inside', async () => {
    const client = {
      sMembers: jest.fn(async (key: string) => key.endsWith(':friends') ? ['friend-user'] : []),
      zRange: jest.fn(async () => []),
      hKeys: jest.fn(async () => []),
      mGet: jest.fn(async (keys: string[]) => keys.map((key) => {
        if (key === 'cinema:v1:device:friend-device') {
          return JSON.stringify({
            deviceId: 'friend-device',
            deviceType: 'phone',
            state: 'in_room',
            roomId: 'room-with-friend',
            socketId: 'friend-socket',
            updatedAt: 1,
          });
        }
        if (key === 'cinema:v1:device-owner:friend-device') return 'friend-user';
        return null;
      })),
      get: jest.fn(async () => null),
    };
    const service = new CinemaRoomService({ getClient: () => client } as never);
    const room = {
      roomId: 'room-with-friend',
      inviteToken: 'invite',
      ownerUserId: 'stranger-owner',
      ownerDisplayName: 'Stranger',
      createdAt: 1,
      updatedAt: 1,
      source: { sourceType: 'none' },
      playback: { positionMs: 0, paused: true, updatedAt: 1 },
      members: [
        { deviceId: 'friend-device', socketId: 'friend-socket', deviceType: 'phone', userId: 'friend-user', joinedAt: 1 },
      ],
    } satisfies CinemaRoom;
    jest.spyOn(service, 'listRooms').mockResolvedValue([room]);
    jest.spyOn(service, 'getOrCreateRoomInviteToken').mockResolvedValue('invite');

    const result = await service.listRoomsForUserNetwork('viewer-user');

    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ roomId: room.roomId, relationship: 'friend' });
  });

  it('attaches an authenticated profile to a member already in the room', async () => {
    const service = new CinemaRoomService({} as never);
    const room = {
      roomId: 'room-1',
      createdAt: 1,
      updatedAt: 1,
      source: { sourceType: 'none' },
      playback: { positionMs: 0, paused: true, updatedAt: 1 },
      members: [
        { deviceId: 'device-1', socketId: 'socket-1', deviceType: 'desktop', userName: 'desktop-abcd', joinedAt: 123 },
      ],
    } satisfies CinemaRoom;
    jest.spyOn(service, 'getRoom').mockResolvedValue(room);
    const save = jest.spyOn(service, 'saveRoom').mockResolvedValue();

    const result = await service.updateMemberProfileBySocket('room-1', 'socket-1', {
      userId: 'user-1',
      shareId: 'andrey',
      displayName: 'Андрей',
      avatarUrl: '/avatar.jpg',
    });

    expect(result?.members[0]).toMatchObject({
      socketId: 'socket-1',
      userId: 'user-1',
      shareId: 'andrey',
      displayName: 'Андрей',
      avatarUrl: '/avatar.jpg',
      joinedAt: 123,
    });
    expect(save).toHaveBeenCalledTimes(1);
  });
});
