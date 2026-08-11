import { CinemaRoom, CinemaRoomService } from './cinema-room.service';

describe('CinemaRoomService member pruning', () => {
  const lifecycle = { memberEntered: jest.fn(), memberLeft: jest.fn(), roomClosed: jest.fn() };
  it('removes socket ids that are no longer connected', async () => {
    const service = new CinemaRoomService({} as never, lifecycle as never);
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
    const service = new CinemaRoomService({ getClient: () => client } as never, lifecycle as never);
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
    const service = new CinemaRoomService({} as never, lifecycle as never);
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

  it('cancels a pending room close when any member reconnects', async () => {
    const service = new CinemaRoomService({} as never, lifecycle as never);
    const room = {
      roomId: 'room-reconnect',
      createdAt: 1,
      updatedAt: 1,
      closingAt: 50_000,
      everOccupied: true,
      source: { sourceType: 'none' },
      playback: { positionMs: 0, paused: true, updatedAt: 1 },
      members: [],
    } satisfies CinemaRoom;
    jest.spyOn(service, 'getRoom').mockResolvedValue(room);
    const save = jest.spyOn(service, 'saveRoom').mockResolvedValue();

    const result = await service.addMember(room.roomId, {
      deviceId: 'returning-device', socketId: 'returning-socket', deviceType: 'desktop',
    });

    expect(result?.closingAt).toBeNull();
    expect(result?.members).toHaveLength(1);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('keeps the owner role stable and advances the server-owned queue', async () => {
    const store = new Map<string, string>();
    const client = {
      get: jest.fn(async (key: string) => store.get(key) ?? null),
      set: jest.fn(async (key: string, value: string) => { store.set(key, value); return 'OK'; }),
    };
    const service = new CinemaRoomService({ getClient: () => client } as never, lifecycle as never);
    const room = {
      roomId: 'room-queue',
      ownerUserId: 'owner-user',
      ownerDeviceId: 'owner-device',
      createdAt: 1,
      updatedAt: 1,
      source: { sourceType: 'none' },
      playback: { positionMs: 0, paused: true, updatedAt: 1 },
      members: [
        { deviceId: 'guest-device', socketId: 'guest-socket', deviceType: 'desktop', userId: 'guest-user', joinedAt: 1 },
      ],
      queue: [],
      currentQueueItemId: null,
      adminUserIds: [],
    } satisfies CinemaRoom;
    store.set('cinema:v1:room:room-queue', JSON.stringify(room));

    expect(service.roleFor(room, room.members[0])).toBe('member');
    await service.setAdmin(room.roomId, 'guest-user', true);
    const promoted = await service.getRoom(room.roomId);
    expect(service.roleFor(promoted!, promoted!.members[0])).toBe('admin');
    await service.addQueueItem(room.roomId, { sourceType: 'url', mediaUrl: 'https://video/one.mp4' });
    const withSecond = await service.addQueueItem(room.roomId, { sourceType: 'url', mediaUrl: 'https://video/two.mp4' });
    expect(withSecond?.source.mediaUrl).toBe('https://video/one.mp4');
    const advanced = await service.advanceQueue(room.roomId, withSecond?.currentQueueItemId ?? undefined);
    expect(advanced?.source.mediaUrl).toBe('https://video/two.mp4');
    expect(advanced?.playback.positionMs).toBe(0);
    expect(advanced?.playback.paused).toBe(false);
  });
});
