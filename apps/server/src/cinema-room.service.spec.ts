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

  it('keeps watch history out of the live room discovery list', async () => {
    const client = {
      sMembers: jest.fn(async () => []),
      hKeys: jest.fn(async () => []),
      mGet: jest.fn(async (keys: string[]) => keys.map(() => 'stranger-user')),
      get: jest.fn(async () => null),
    };
    const service = new CinemaRoomService({ getClient: () => client } as never, lifecycle as never);
    const room = {
      roomId: 'previously-visited-room',
      ownerUserId: 'stranger-user',
      createdAt: 1,
      updatedAt: 1,
      source: { sourceType: 'url', mediaUrl: 'https://example.test/movie.mp4' },
      playback: { positionMs: 0, paused: false, updatedAt: 1 },
      members: [{ deviceId: 'stranger-device', socketId: 'stranger-socket', deviceType: 'desktop', userId: 'stranger-user', joinedAt: 1 }],
    } satisfies CinemaRoom;
    jest.spyOn(service, 'listRooms').mockResolvedValue([room]);

    await expect(service.listRoomsForUserNetwork('viewer-user')).resolves.toEqual([]);
  });

  it('omits empty rooms and counts each live socket even when tabs share a device id', async () => {
    const client = {
      sMembers: jest.fn(async () => []),
      hKeys: jest.fn(async () => ['shared-device']),
      mGet: jest.fn(async (keys: string[]) => keys.map(() => 'viewer-user')),
      get: jest.fn(async () => null),
    };
    const service = new CinemaRoomService({ getClient: () => client } as never, lifecycle as never);
    const base = {
      ownerUserId: 'viewer-user',
      createdAt: 1,
      updatedAt: 1,
      source: { sourceType: 'url' as const, mediaUrl: 'https://example.test/movie.mp4' },
      playback: { positionMs: 0, paused: false, updatedAt: 1 },
    };
    jest.spyOn(service, 'listRooms').mockResolvedValue([
      { ...base, roomId: 'empty-room', members: [] },
      {
        ...base,
        roomId: 'live-room',
        members: [
          { deviceId: 'shared-device', socketId: 'tab-one', deviceType: 'desktop', userId: 'viewer-user', joinedAt: 1 },
          { deviceId: 'shared-device', socketId: 'tab-two', deviceType: 'desktop', userId: 'viewer-user', joinedAt: 2 },
        ],
      },
    ]);
    jest.spyOn(service, 'getOrCreateRoomInviteToken').mockResolvedValue('invite');

    const result = await service.listRoomsForUserNetwork('viewer-user');

    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ roomId: 'live-room', onlineMembers: 2 });
  });

  it('keeps an empty owned room visible only during its reconnect grace', async () => {
    const client = {
      sMembers: jest.fn(async () => []),
      hKeys: jest.fn(async () => ['owner-device']),
      mGet: jest.fn(async () => []),
      get: jest.fn(async () => null),
    };
    const service = new CinemaRoomService({ getClient: () => client } as never, lifecycle as never);
    const base = {
      ownerUserId: 'viewer-user',
      ownerDeviceId: 'owner-device',
      createdAt: 1,
      updatedAt: 1,
      everOccupied: true,
      source: { sourceType: 'url' as const, mediaUrl: 'https://example.test/movie.mp4' },
      playback: { positionMs: 0, paused: false, updatedAt: 1 },
      members: [],
    };
    jest.spyOn(service, 'listRooms').mockResolvedValue([
      { ...base, roomId: 'closing-room', closingAt: Date.now() + 120_000 },
      { ...base, roomId: 'ordinary-empty-room' },
    ]);
    jest.spyOn(service, 'getOrCreateRoomInviteToken').mockResolvedValue('invite');

    const result = await service.listRoomsForUserNetwork('viewer-user', 'owner-device');

    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      roomId: 'closing-room',
      onlineMembers: 0,
      closingAt: expect.any(Number),
    });
  });

  it('keeps the last participant preview until a replacement arrives', async () => {
    const service = new CinemaRoomService({} as never, lifecycle as never);
    const room = {
      roomId: 'room-preview',
      createdAt: 1,
      updatedAt: 1,
      preview: { dataUrl: 'data:image/jpeg;base64,old', updatedAt: 1 },
      source: { sourceType: 'url', mediaUrl: 'https://example.test/old.mp4' },
      playback: { positionMs: 1_000, paused: false, updatedAt: 1 },
      members: [],
    } satisfies CinemaRoom;
    jest.spyOn(service, 'getRoom').mockResolvedValue(room);
    const save = jest.spyOn(service, 'saveRoom').mockResolvedValue();

    const result = await service.updateSource(room.roomId, {
      sourceType: 'url',
      mediaUrl: 'https://example.test/new.mp4',
    });

    expect(result?.preview).toEqual({ dataUrl: 'data:image/jpeg;base64,old', updatedAt: 1 });
    expect(save).toHaveBeenCalledTimes(1);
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

  it('refreshes the canonical invite while an occupied temporary room heartbeats', async () => {
    const store = new Map<string, string>();
    const client = {
      get: jest.fn(async (key: string) => store.get(key) ?? null),
      set: jest.fn(async (key: string, value: string) => { store.set(key, value); return 'OK'; }),
    };
    const service = new CinemaRoomService({ getClient: () => client } as never, lifecycle as never);
    const room = {
      roomId: 'long-running-room',
      inviteToken: 'reload-token',
      createdAt: 1,
      updatedAt: 1,
      source: { sourceType: 'url', mediaUrl: 'https://example.test/movie.mp4' },
      playback: { positionMs: 1_000, paused: false, updatedAt: 1 },
      members: [
        { deviceId: 'viewer-device', socketId: 'viewer-socket', deviceType: 'desktop', joinedAt: 1 },
      ],
    } satisfies CinemaRoom;
    store.set('cinema:v1:room:long-running-room', JSON.stringify(room));

    await service.pruneMembers(room.roomId, new Set(['viewer-socket']));

    expect(client.set).toHaveBeenCalledWith(
      'cinema:v1:invite:reload-token',
      room.roomId,
      { EX: 86_400 },
    );
    await expect(service.getRoomIdByInvite('reload-token')).resolves.toBe(room.roomId);
  });

  it('recovers an expired canonical invite mapping while the room still exists', async () => {
    const client = {
      get: jest.fn(async () => null),
      set: jest.fn(async () => 'OK'),
    };
    const service = new CinemaRoomService({ getClient: () => client } as never, lifecycle as never);
    jest.spyOn(service, 'listRooms').mockResolvedValue([{
      roomId: 'recoverable-room',
      inviteToken: 'expired-mapping-token',
      createdAt: 1,
      updatedAt: 1,
      source: { sourceType: 'url', mediaUrl: 'https://example.test/movie.mp4' },
      playback: { positionMs: 1_000, paused: false, updatedAt: 1 },
      members: [],
    }]);

    await expect(service.getRoomIdByInvite('expired-mapping-token')).resolves.toBe('recoverable-room');
    expect(client.set).toHaveBeenCalledWith(
      'cinema:v1:invite:expired-mapping-token',
      'recoverable-room',
      { EX: 86_400 },
    );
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
