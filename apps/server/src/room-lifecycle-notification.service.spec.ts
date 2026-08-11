import { RoomLifecycleNotificationService } from './room-lifecycle-notification.service';
import type { CinemaRoom } from './cinema-room.service';

describe('RoomLifecycleNotificationService', () => {
  it('shows and cancels one stable room notification for the follower/friend union', async () => {
    const sets = new Map<string, Set<string>>([
      ['cinema:v1:user:actor:followers', new Set(['follower', 'both'])],
      ['cinema:v1:user:actor:friends', new Set(['friend', 'both'])],
    ]);
    const sMembers = jest.fn(async (key: string) => [...(sets.get(key) ?? [])]);
    const sAdd = jest.fn(async (key: string, values: string | string[]) => {
      const set = sets.get(key) ?? new Set<string>();
      for (const value of Array.isArray(values) ? values : [values]) set.add(value);
      sets.set(key, set);
    });
    const sRem = jest.fn(async (key: string, value: string) => { sets.get(key)?.delete(value); });
    const del = jest.fn(async (key: string) => { sets.delete(key); });
    const multi = () => {
      const operations: Array<() => Promise<unknown>> = [];
      const tx = {
        sAdd: (key: string, values: string | string[]) => { operations.push(() => sAdd(key, values)); return tx; },
        exec: async () => Promise.all(operations.map((operation) => operation())),
      };
      return tx;
    };
    const push = { sendToUser: jest.fn().mockResolvedValue(undefined) };
    const service = new RoomLifecycleNotificationService({ getClient: () => ({ sMembers, sAdd, sRem, del, multi }) } as never, push as never);
    const room = {
      roomId: 'room-1', inviteToken: 'invite-1', createdAt: 1, updatedAt: 1,
      source: { sourceType: 'none' }, playback: { positionMs: 0, paused: true, updatedAt: 1 },
      members: [{ deviceId: 'device', socketId: 'socket', deviceType: 'phone', userId: 'actor', displayName: 'Katya', joinedAt: 1 }],
    } satisfies CinemaRoom;

    await service.memberEntered(room, 'actor');

    expect(push.sendToUser).toHaveBeenCalledTimes(3);
    expect(push.sendToUser).toHaveBeenCalledWith('both', expect.objectContaining({
      action: 'show', notificationId: 'room:room-1:actor', type: 'room_presence',
      deepLink: 'https://watch.net.ru/join?token=invite-1',
    }));

    push.sendToUser.mockClear();
    await service.memberLeft('room-1', 'actor');
    expect(push.sendToUser).toHaveBeenCalledTimes(3);
    expect(push.sendToUser).toHaveBeenCalledWith('follower', {
      action: 'cancel', notificationId: 'room:room-1:actor', type: 'room_presence',
    });
    expect(sets.has('cinema:v1:room-notification:room-1:actor:recipients')).toBe(false);
  });
});
