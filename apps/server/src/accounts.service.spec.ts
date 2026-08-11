import { AccountsService } from './accounts.service';

describe('AccountsService notification cancellation', () => {
  const createService = (memberships: Record<string, string[]> = {}) => {
    const sets = new Map(Object.entries(memberships).map(([key, values]) => [key, new Set(values)]));
    const lists = new Map<string, string[]>();
    const sIsMember = jest.fn(async (key: string, value: string) => sets.get(key)?.has(value) ?? false);
    const sRem = jest.fn(async (key: string, value: string) => { sets.get(key)?.delete(value); });
    const lRange = jest.fn(async (key: string) => lists.get(key) ?? []);
    const lRem = jest.fn(async (key: string, _count: number, value: string) => {
      lists.set(key, (lists.get(key) ?? []).filter((row) => row !== value));
    });
    const multi = () => {
      const operations: Array<() => Promise<unknown>> = [];
      const tx = {
        sRem: (key: string, value: string) => { operations.push(() => sRem(key, value)); return tx; },
        exec: async () => Promise.all(operations.map((operation) => operation())),
      };
      return tx;
    };
    const client = { sIsMember, sRem, lRange, lRem, multi };
    const push = { sendToUser: jest.fn().mockResolvedValue(undefined) };
    const rooms = { relationshipRemoved: jest.fn().mockResolvedValue(undefined) };
    const service = new AccountsService({ getClient: () => client } as never, push as never, rooms as never);
    jest.spyOn(service, 'getByShareId').mockResolvedValue({ id: 'target', shareId: 'target-share', displayName: null, email: null, avatarUrl: null, createdAt: 1 });
    return { service, push, rooms, sets, lists };
  };

  it('withdraws an outgoing request, removes unread state and cancels the same logical notification', async () => {
    const { service, push, sets, lists } = createService({
      'cinema:v1:user:sender:friend-outgoing': ['target'],
      'cinema:v1:user:target:friend-incoming': ['sender'],
      'cinema:v1:user:target:unread-friend-requests': ['sender'],
    });
    const row = JSON.stringify({ id: 'social:friend_request:sender', notificationId: 'social:friend_request:sender', type: 'friend_request', actorId: 'sender' });
    lists.set('cinema:v1:user:target:notifications-unread', [row]);

    await expect(service.cancelOrRejectFriendByShareId('sender', 'target-share')).resolves.toEqual({ status: 'withdrawn' });

    expect(sets.get('cinema:v1:user:target:unread-friend-requests')?.has('sender')).toBe(false);
    expect(lists.get('cinema:v1:user:target:notifications-unread')).toEqual([]);
    expect(push.sendToUser).toHaveBeenCalledWith('target', {
      type: 'friend_request', action: 'cancel', notificationId: 'social:friend_request:sender',
    });
  });

  it('unfollow removes the unread follower marker and cancels room-presence notifications', async () => {
    const { service, push, rooms, sets, lists } = createService({
      'cinema:v1:user:sender:following': ['target'],
      'cinema:v1:user:target:followers': ['sender'],
      'cinema:v1:user:target:unread-followers': ['sender'],
    });
    lists.set('cinema:v1:user:target:notifications-unread', [JSON.stringify({ notificationId: 'social:followed:sender', type: 'followed', actorId: 'sender' })]);

    await service.unfollow('sender', 'target-share');

    expect(sets.get('cinema:v1:user:target:unread-followers')?.has('sender')).toBe(false);
    expect(push.sendToUser).toHaveBeenCalledWith('target', { type: 'followed', action: 'cancel', notificationId: 'social:followed:sender' });
    expect(rooms.relationshipRemoved).toHaveBeenCalledWith('sender', 'target');
  });
});
