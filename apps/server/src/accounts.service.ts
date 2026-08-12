import { BadRequestException, Injectable, NotFoundException, OnModuleInit } from '@nestjs/common';
import { randomBytes, randomUUID } from 'crypto';
import { RedisService } from './redis.service';
import { UserDevice, UserProfile } from './auth.types';
import { PushNotificationService } from './push-notification.service';
import { RoomLifecycleNotificationService } from './room-lifecycle-notification.service';

export interface WatchHistoryEntry {
  roomId: string;
  title: string;
  sourceType: string;
  ownerDisplayName?: string | null;
  durationMs: number;
  positionMs: number;
  paused: boolean;
  watchedAt: number;
}

@Injectable()
export class AccountsService implements OnModuleInit {
  constructor(private readonly redis: RedisService, private readonly push: PushNotificationService, private readonly roomNotifications: RoomLifecycleNotificationService) {}
  private userKey(id: string) { return `cinema:v1:user:${id}`; }
  private deviceKey(userId: string) { return `cinema:v1:user:${userId}:devices`; }
  private notificationsKey(userId: string) { return `cinema:v1:user:${userId}:notifications-unread`; }
  private blockedKey(userId: string) { return `cinema:v1:user:${userId}:blocked`; }
  private watchHistoryKey(userId: string) { return `cinema:v1:user:${userId}:watch-history`; }
  private watchHistoryEntriesKey(userId: string) { return `cinema:v1:user:${userId}:watch-history-entries`; }
  private socialNotificationId(type: 'followed' | 'friend_request' | 'friend_accepted' | 'friend_rejected', actorId: string) { return `social:${type}:${actorId}`; }

  private async assertInteractionAllowed(userId: string, targetId: string) {
    const client = this.redis.getClient();
    const [blockedByUser, blockedByTarget] = await Promise.all([
      client.sIsMember(this.blockedKey(userId), targetId),
      client.sIsMember(this.blockedKey(targetId), userId),
    ]);
    if (blockedByUser || blockedByTarget) throw new BadRequestException('Interaction is blocked');
  }

  async onModuleInit() {
    const client = this.redis.getClient();
    let cursor = '0';
    do {
      const result = await client.scan(cursor, { MATCH: 'cinema:v1:user:*:devices', COUNT: 200 });
      cursor = result.cursor;
      for (const key of result.keys) {
        const userId = key.slice('cinema:v1:user:'.length, -':devices'.length);
        const deviceIds = await client.hKeys(key);
        if (!deviceIds.length) continue;
        const transaction = client.multi();
        for (const deviceId of deviceIds) transaction.set(`cinema:v1:device-owner:${deviceId}`, userId, { NX: true });
        await transaction.exec();
      }
    } while (cursor !== '0');
  }

  private async notify(userId: string, type: 'followed' | 'friend_request' | 'friend_accepted' | 'friend_rejected', actorId: string) {
    const client = this.redis.getClient();
    const notificationId = this.socialNotificationId(type, actorId);
    const actor = await this.getUser(actorId);
    const actorName = actor?.displayName?.trim() || 'Пользователь Watch';
    const body = ({
      followed: `${actorName} подписался на вас`,
      friend_request: `${actorName} отправил вам заявку в друзья`,
      friend_accepted: `${actorName} принял вашу заявку в друзья`,
      friend_rejected: `${actorName} отклонил вашу заявку в друзья`,
    })[type];
    const key = this.notificationsKey(userId);
    const rows = await client.lRange(key, 0, 99);
    const stale = rows.filter((raw) => { try { return (JSON.parse(raw) as { notificationId?: string }).notificationId === notificationId; } catch { return false; } });
    if (stale.length) await Promise.all(stale.map((raw) => client.lRem(key, 0, raw)));
    await client.lPush(key, JSON.stringify({ id: notificationId, notificationId, type, actorId, createdAt: Date.now() }));
    await client.lTrim(this.notificationsKey(userId), 0, 99);
    void this.push.sendToUser(userId, { type, action: 'show', notificationId, title: 'Watch', body }).catch(() => console.warn('[Push] social notification delivery failed', { type }));
  }

  private async cancelNotification(userId: string, type: 'followed' | 'friend_request' | 'friend_accepted' | 'friend_rejected', actorId: string) {
    const client = this.redis.getClient(); const key = this.notificationsKey(userId);
    const rows = await client.lRange(key, 0, 99);
    const notificationId = this.socialNotificationId(type, actorId);
    const matching = rows.filter((raw) => { try { const event = JSON.parse(raw) as { notificationId?: string; type?: string; actorId?: string }; return event.notificationId === notificationId || (event.type === type && event.actorId === actorId); } catch { return false; } });
    if (matching.length) await Promise.all(matching.map((raw) => client.lRem(key, 0, raw)));
    void this.push.sendToUser(userId, { type, action: 'cancel', notificationId }).catch(() => console.warn('[Push] social notification cancellation failed', { type }));
  }

  async findOrCreate(provider: string, providerUserId: string, profile: Partial<UserProfile>) {
    const client = this.redis.getClient();
    const accountKey = `cinema:v1:oauth:${provider}:${providerUserId}`;
    let userId = await client.get(accountKey);
    let isNewUser = false;
    if (!userId) {
      userId = randomUUID();
      const user: UserProfile = {
        id: userId,
        shareId: randomBytes(12).toString('base64url'),
        displayName: profile.displayName ?? null,
        email: profile.email ?? null,
        avatarUrl: profile.avatarUrl ?? null,
        createdAt: Date.now(),
      };
      await client.set(this.userKey(userId), JSON.stringify(user));
      await client.set(`cinema:v1:share:${user.shareId}`, userId);
      await client.set(accountKey, userId);
      isNewUser = true;
    }
    const user = await this.getUser(userId);
    if (!user) throw new Error('Failed to persist OAuth user');
    const updated = { ...user };
    if (!updated.displayName && profile.displayName) updated.displayName = profile.displayName;
    if (!updated.email && profile.email) updated.email = profile.email;
    if (!updated.avatarUrl && profile.avatarUrl) updated.avatarUrl = profile.avatarUrl;
    await client.set(this.userKey(userId), JSON.stringify(updated));
    return { user: updated, isNewUser };
  }

  async getUser(id: string) {
    const raw = await this.redis.getClient().get(this.userKey(id));
    return raw ? JSON.parse(raw) as UserProfile : null;
  }

  async getByShareId(shareId: string) {
    const id = await this.redis.getClient().get(`cinema:v1:share:${shareId}`);
    return id ? this.getUser(id) : null;
  }

  async saveDevice(userId: string, input: Omit<UserDevice, 'createdAt' | 'lastSeenAt'>) {
    const client = this.redis.getClient();
    const existing = await client.hGet(this.deviceKey(userId), input.id);
    const old = existing ? JSON.parse(existing) as UserDevice : null;
    const preserveClassifiedBrowserType = Boolean(old?.formFactor && !input.formFactor);
    const device: UserDevice = {
      ...old,
      ...input,
      type: preserveClassifiedBrowserType ? old!.type : input.type,
      createdAt: old?.createdAt ?? Date.now(),
      lastSeenAt: Date.now(),
    };
    await client.hSet(this.deviceKey(userId), input.id, JSON.stringify(device));
    await client.set(`cinema:v1:device-owner:${input.id}`, userId);
    return device;
  }

  async listDevices(userId: string) {
    const entries = Object.values(await this.redis.getClient().hGetAll(this.deviceKey(userId)));
    return entries.map((raw) => JSON.parse(raw) as UserDevice).sort((a, b) => b.lastSeenAt - a.lastSeenAt);
  }

  async removeDevice(userId: string, deviceId: string) {
    const client = this.redis.getClient();
    await client.hDel(this.deviceKey(userId), deviceId);
    if (await client.get(`cinema:v1:device-owner:${deviceId}`) === userId) await client.del(`cinema:v1:device-owner:${deviceId}`);
    await this.push.removeDevice(deviceId);
  }

  async follow(userId: string, shareId: string) {
    const target = await this.getByShareId(shareId);
    if (!target) throw new NotFoundException('User not found');
    if (target.id === userId) throw new BadRequestException('Cannot follow yourself');
    await this.assertInteractionAllowed(userId, target.id);
    const client = this.redis.getClient();
    if (await client.sIsMember(`cinema:v1:user:${userId}:following`, target.id)) return target;
    await client.multi()
      .sAdd(`cinema:v1:user:${userId}:following`, target.id)
      .sAdd(`cinema:v1:user:${target.id}:followers`, userId)
      .sAdd(`cinema:v1:user:${target.id}:unread-followers`, userId)
      .exec();
    await this.notify(target.id, 'followed', userId);
    return target;
  }

  async unfollow(userId: string, shareId: string) {
    const target = await this.getByShareId(shareId);
    if (target) {
      await this.redis.getClient().multi()
        .sRem(`cinema:v1:user:${userId}:following`, target.id)
        .sRem(`cinema:v1:user:${target.id}:followers`, userId)
        .sRem(`cinema:v1:user:${target.id}:unread-followers`, userId)
        .exec();
      await this.cancelNotification(target.id, 'followed', userId);
      await this.roomNotifications.relationshipRemoved(userId, target.id);
    }
  }

  async recordRoomVisit(visitorUserId: string, ownerUserId?: string) {
    if (!ownerUserId || ownerUserId === visitorUserId) return;
    const now = Date.now();
    const client = this.redis.getClient();
    const visitSessionKey = `cinema:v1:visit-session:${visitorUserId}:${ownerUserId}`;
    const [newSession, readGrace] = await Promise.all([
      client.set(visitSessionKey, String(now), { EX: 30 * 60, NX: true }),
      client.exists(`cinema:v1:user:${ownerUserId}:social-read-grace`),
    ]);
    const transaction = client.multi()
      .zAdd(`cinema:v1:user:${visitorUserId}:visited`, [{ score: now, value: ownerUserId }])
      .zAdd(`cinema:v1:user:${ownerUserId}:visitors`, [{ score: now, value: visitorUserId }]);
    if (newSession === 'OK' && !readGrace) transaction.sAdd(`cinema:v1:user:${ownerUserId}:unread-visitors`, visitorUserId);
    await transaction.exec();
  }

  async recordWatchHistory(userId: string, entry: WatchHistoryEntry, force = false) {
    const client = this.redis.getClient();
    const throttleKey = `cinema:v1:watch-history-write:${userId}:${entry.roomId}`;
    if (!force && await client.set(throttleKey, '1', { EX: 30, NX: true }) !== 'OK') return;
    const serialized = JSON.stringify(entry);
    await client.multi()
      .zAdd(this.watchHistoryKey(userId), [{ score: entry.watchedAt, value: entry.roomId }])
      .hSet(this.watchHistoryEntriesKey(userId), entry.roomId, serialized)
      .zRemRangeByRank(this.watchHistoryKey(userId), 0, -101)
      .exec();
    const retainedRoomIds = new Set(await client.zRange(this.watchHistoryKey(userId), 0, -1));
    const storedRoomIds = await client.hKeys(this.watchHistoryEntriesKey(userId));
    const stale = storedRoomIds.filter((roomId) => !retainedRoomIds.has(roomId));
    if (stale.length) await client.hDel(this.watchHistoryEntriesKey(userId), stale);
  }

  async watchHistory(userId: string) {
    const client = this.redis.getClient();
    const roomIds = await client.zRange(this.watchHistoryKey(userId), 0, 49, { REV: true });
    if (!roomIds.length) return [];
    const rows = await client.hmGet(this.watchHistoryEntriesKey(userId), roomIds);
    return rows.flatMap((raw) => {
      if (!raw) return [];
      try { return [JSON.parse(raw) as WatchHistoryEntry]; } catch { return []; }
    });
  }

  async relationship(userId: string, shareId: string) {
    const target = await this.getByShareId(shareId);
    if (!target) throw new NotFoundException('User not found');
    const client = this.redis.getClient();
    const [following, friend, incoming, outgoing] = await Promise.all([
      client.sIsMember(`cinema:v1:user:${userId}:following`, target.id),
      client.sIsMember(`cinema:v1:user:${userId}:friends`, target.id),
      client.sIsMember(`cinema:v1:user:${userId}:friend-incoming`, target.id),
      client.sIsMember(`cinema:v1:user:${userId}:friend-outgoing`, target.id),
    ]);
    return {
      self: target.id === userId,
      following: Boolean(following),
      friend: Boolean(friend),
      incoming: Boolean(incoming),
      outgoing: Boolean(outgoing),
    };
  }

  async requestFriend(userId: string, shareId: string) {
    const target = await this.getByShareId(shareId);
    if (!target) throw new NotFoundException('User not found');
    if (target.id === userId) throw new BadRequestException('Cannot friend yourself');
    await this.assertInteractionAllowed(userId, target.id);
    if (await this.redis.getClient().sIsMember(`cinema:v1:user:${userId}:friends`, target.id)) return { status: 'friends' };
    if (await this.redis.getClient().sIsMember(`cinema:v1:user:${userId}:friend-outgoing`, target.id)) return { status: 'outgoing_pending' };
    if (await this.redis.getClient().sIsMember(`cinema:v1:user:${userId}:friend-incoming`, target.id)) {
      await this.acceptFriend(userId, target.id);
      return { status: 'friends' };
    }
    await this.redis.getClient().multi()
      .sAdd(`cinema:v1:user:${userId}:friend-outgoing`, target.id)
      .sAdd(`cinema:v1:user:${target.id}:friend-incoming`, userId)
      .sAdd(`cinema:v1:user:${target.id}:unread-friend-requests`, userId)
      .exec();
    await this.notify(target.id, 'friend_request', userId);
    return { status: 'outgoing_pending' };
  }

  async acceptFriend(userId: string, senderId: string) {
    const incoming = `cinema:v1:user:${userId}:friend-incoming`;
    if (!await this.redis.getClient().sIsMember(incoming, senderId)) throw new NotFoundException('Friend request not found');
    const tx = this.redis.getClient().multi();
    tx.sRem(incoming, senderId).sRem(`cinema:v1:user:${senderId}:friend-outgoing`, userId);
    tx.sRem(`cinema:v1:user:${userId}:unread-friend-requests`, senderId);
    tx.sAdd(`cinema:v1:user:${userId}:friends`, senderId).sAdd(`cinema:v1:user:${senderId}:friends`, userId);
    await tx.exec();
    await this.cancelNotification(userId, 'friend_request', senderId);
    await this.notify(senderId, 'friend_accepted', userId);
  }

  async rejectFriend(userId: string, senderId: string) {
    const incomingKey = `cinema:v1:user:${userId}:friend-incoming`;
    const existed = await this.redis.getClient().sIsMember(incomingKey, senderId);
    await this.redis.getClient().multi()
      .sRem(incomingKey, senderId)
      .sRem(`cinema:v1:user:${senderId}:friend-outgoing`, userId)
      .sRem(`cinema:v1:user:${userId}:unread-friend-requests`, senderId)
      .exec();
    if (existed) await this.cancelNotification(userId, 'friend_request', senderId);
    if (existed) await this.notify(senderId, 'friend_rejected', userId);
  }

  async cancelOrRejectFriendByShareId(userId: string, shareId: string) {
    const target = await this.getByShareId(shareId);
    if (!target) throw new NotFoundException('User not found');
    const client = this.redis.getClient();
    if (await client.sIsMember(`cinema:v1:user:${userId}:friend-incoming`, target.id)) {
      await this.rejectFriend(userId, target.id);
      return { status: 'rejected' };
    }
    if (await client.sIsMember(`cinema:v1:user:${userId}:friend-outgoing`, target.id)) {
      await client.multi()
        .sRem(`cinema:v1:user:${userId}:friend-outgoing`, target.id)
        .sRem(`cinema:v1:user:${target.id}:friend-incoming`, userId)
        .sRem(`cinema:v1:user:${target.id}:unread-friend-requests`, userId)
        .exec();
      await this.cancelNotification(target.id, 'friend_request', userId);
      return { status: 'withdrawn' };
    }
    return { status: 'not_found' };
  }

  async removeFriend(userId: string, shareId: string) {
    const target = await this.getByShareId(shareId);
    if (!target) throw new NotFoundException('User not found');
    await this.redis.getClient().multi()
      .sRem(`cinema:v1:user:${userId}:friends`, target.id)
      .sRem(`cinema:v1:user:${target.id}:friends`, userId)
      .exec();
    await Promise.all([
      this.roomNotifications.relationshipRemoved(userId, target.id),
      this.roomNotifications.relationshipRemoved(target.id, userId),
    ]);
  }

  async socialUnread(userId: string) {
    const total = await this.redis.getClient().lLen(this.notificationsKey(userId));
    return { total };
  }

  async markSocialRead(userId: string) {
    const client = this.redis.getClient();
    await client.del([
      `cinema:v1:user:${userId}:unread-followers`,
      `cinema:v1:user:${userId}:unread-friend-requests`,
      `cinema:v1:user:${userId}:unread-visitors`,
      this.notificationsKey(userId),
    ]);
    await client.set(`cinema:v1:user:${userId}:social-viewed`, String(Date.now()));
    await client.set(`cinema:v1:user:${userId}:social-read-grace`, '1', { EX: 2 * 60 });
  }

  async social(userId: string) {
    const client = this.redis.getClient();
    const [followingIds, followerIds, friendIds, incomingIds, outgoingIds, visitedIds, visitorIds, notificationRows, history] = await Promise.all([
      client.sMembers(`cinema:v1:user:${userId}:following`),
      client.sMembers(`cinema:v1:user:${userId}:followers`),
      client.sMembers(`cinema:v1:user:${userId}:friends`),
      client.sMembers(`cinema:v1:user:${userId}:friend-incoming`), client.sMembers(`cinema:v1:user:${userId}:friend-outgoing`),
      client.zRange(`cinema:v1:user:${userId}:visited`, 0, 99, { REV: true }),
      client.zRange(`cinema:v1:user:${userId}:visitors`, 0, 99, { REV: true }),
      client.lRange(this.notificationsKey(userId), 0, 99),
      this.watchHistory(userId),
    ]);
    const load = (ids: string[]) => Promise.all(ids.map((id) => this.getUser(id))).then((users) => users.filter((user): user is UserProfile => Boolean(user)));
    const notifications = await Promise.all(notificationRows.map(async (raw) => {
      try {
        const event = JSON.parse(raw) as { id: string; type: string; actorId: string; createdAt: number };
        const actor = await this.getUser(event.actorId);
        return actor ? { id: event.id, type: event.type, createdAt: event.createdAt, actor } : null;
      } catch { return null; }
    }));
    const blockedIds = new Set(await client.sMembers(this.blockedKey(userId)));
    const withoutBlocked = <T extends { id: string }>(users: T[]) => users.filter((user) => !blockedIds.has(user.id));
    return {
      following: withoutBlocked(await load(followingIds)), followers: withoutBlocked(await load(followerIds)), friends: withoutBlocked(await load(friendIds)),
      incoming: await load(incomingIds), outgoing: await load(outgoingIds),
      visited: withoutBlocked(await load(visitedIds)), visitors: withoutBlocked(await load(visitorIds)),
      notifications: notifications.filter(Boolean),
      history,
    };
  }

  async block(userId: string, shareId: string) {
    const target = await this.getByShareId(shareId);
    if (!target) throw new NotFoundException('User not found');
    if (target.id === userId) throw new BadRequestException('Cannot block yourself');
    const client = this.redis.getClient();
    await client.multi()
      .sAdd(this.blockedKey(userId), target.id)
      .sRem(`cinema:v1:user:${userId}:following`, target.id)
      .sRem(`cinema:v1:user:${target.id}:followers`, userId)
      .sRem(`cinema:v1:user:${target.id}:following`, userId)
      .sRem(`cinema:v1:user:${userId}:followers`, target.id)
      .sRem(`cinema:v1:user:${userId}:friends`, target.id)
      .sRem(`cinema:v1:user:${target.id}:friends`, userId)
      .sRem(`cinema:v1:user:${userId}:friend-incoming`, target.id)
      .sRem(`cinema:v1:user:${userId}:friend-outgoing`, target.id)
      .sRem(`cinema:v1:user:${target.id}:friend-incoming`, userId)
      .sRem(`cinema:v1:user:${target.id}:friend-outgoing`, userId)
      .zRem(`cinema:v1:user:${userId}:visited`, target.id)
      .zRem(`cinema:v1:user:${userId}:visitors`, target.id)
      .zRem(`cinema:v1:user:${target.id}:visited`, userId)
      .zRem(`cinema:v1:user:${target.id}:visitors`, userId)
      .exec();
    await Promise.all([
      this.roomNotifications.relationshipRemoved(userId, target.id),
      this.roomNotifications.relationshipRemoved(target.id, userId),
      this.cancelNotification(userId, 'friend_request', target.id),
      this.cancelNotification(target.id, 'friend_request', userId),
      this.cancelNotification(userId, 'followed', target.id),
      this.cancelNotification(target.id, 'followed', userId),
    ]);
    return target;
  }

  async unblock(userId: string, shareId: string) {
    const target = await this.getByShareId(shareId);
    if (!target) throw new NotFoundException('User not found');
    await this.redis.getClient().sRem(this.blockedKey(userId), target.id);
  }

  async listBlocked(userId: string) {
    const users = await Promise.all((await this.redis.getClient().sMembers(this.blockedKey(userId))).map((id) => this.getUser(id)));
    return users.filter(Boolean);
  }

  async report(userId: string, shareId: string, reason: string, details?: string) {
    const target = await this.getByShareId(shareId);
    if (!target) throw new NotFoundException('User not found');
    if (target.id === userId) throw new BadRequestException('Cannot report yourself');
    const normalizedReason = reason.trim();
    if (!normalizedReason || normalizedReason.length > 80) throw new BadRequestException('Invalid report reason');
    const normalizedDetails = details?.trim().slice(0, 2000) || null;
    const report = { id: randomUUID(), reporterUserId: userId, reportedUserId: target.id, reason: normalizedReason, details: normalizedDetails, createdAt: Date.now(), status: 'open' };
    const client = this.redis.getClient();
    await client.rPush('cinema:v1:moderation:reports', JSON.stringify(report));
    await client.lTrim('cinema:v1:moderation:reports', -10_000, -1);
    return { id: report.id, status: report.status };
  }

  async reportRoom(userId: string, roomId: string, reason: string, details?: string) {
    const normalizedReason = reason.trim();
    if (!normalizedReason || normalizedReason.length > 80) throw new BadRequestException('Invalid report reason');
    const report = { id: randomUUID(), reporterUserId: userId, reportedRoomId: roomId, reason: normalizedReason, details: details?.trim().slice(0, 2000) || null, createdAt: Date.now(), status: 'open' };
    const client = this.redis.getClient();
    await client.rPush('cinema:v1:moderation:reports', JSON.stringify(report));
    await client.lTrim('cinema:v1:moderation:reports', -10_000, -1);
    return { id: report.id, status: report.status };
  }

  async listReports() {
    const client = this.redis.getClient();
    const [rows, resolved] = await Promise.all([
      client.lRange('cinema:v1:moderation:reports', 0, -1),
      client.sMembers('cinema:v1:moderation:reports:resolved'),
    ]);
    const resolvedIds = new Set(resolved);
    return rows.flatMap((raw) => {
      try { const report = JSON.parse(raw) as { id: string }; return [{ ...report, status: resolvedIds.has(report.id) ? 'resolved' : 'open' }]; }
      catch { return []; }
    }).sort((a, b) => Number((b as { createdAt?: number }).createdAt ?? 0) - Number((a as { createdAt?: number }).createdAt ?? 0));
  }

  async resolveReport(reportId: string) {
    await this.redis.getClient().sAdd('cinema:v1:moderation:reports:resolved', reportId);
  }

  async deleteAccount(userId: string) {
    const client = this.redis.getClient();
    const user = await this.getUser(userId);
    if (!user) return;
    const [following, followers, friends, incoming, outgoing, visited, visitors, devices] = await Promise.all([
      client.sMembers(`cinema:v1:user:${userId}:following`), client.sMembers(`cinema:v1:user:${userId}:followers`),
      client.sMembers(`cinema:v1:user:${userId}:friends`), client.sMembers(`cinema:v1:user:${userId}:friend-incoming`),
      client.sMembers(`cinema:v1:user:${userId}:friend-outgoing`), client.zRange(`cinema:v1:user:${userId}:visited`, 0, -1),
      client.zRange(`cinema:v1:user:${userId}:visitors`, 0, -1), client.hKeys(this.deviceKey(userId)),
    ]);
    const tx = client.multi();
    for (const id of following) tx.sRem(`cinema:v1:user:${id}:followers`, userId);
    for (const id of followers) tx.sRem(`cinema:v1:user:${id}:following`, userId);
    for (const id of friends) tx.sRem(`cinema:v1:user:${id}:friends`, userId);
    for (const id of incoming) tx.sRem(`cinema:v1:user:${id}:friend-outgoing`, userId);
    for (const id of outgoing) tx.sRem(`cinema:v1:user:${id}:friend-incoming`, userId);
    for (const id of visited) tx.zRem(`cinema:v1:user:${id}:visitors`, userId);
    for (const id of visitors) tx.zRem(`cinema:v1:user:${id}:visited`, userId);
    for (const deviceId of devices) tx.del(`cinema:v1:device-owner:${deviceId}`).del(`cinema:v1:push-device:${deviceId}`);
    await tx.exec();

    let cursor = '0';
    do {
      const result = await client.scan(cursor, { MATCH: 'cinema:v1:oauth:*', COUNT: 200 });
      cursor = result.cursor;
      if (result.keys.length) {
        const values = await client.mGet(result.keys);
        const owned = result.keys.filter((_, index) => values[index] === userId);
        if (owned.length) await client.del(owned);
      }
    } while (cursor !== '0');

    const keys: string[] = [];
    cursor = '0';
    do {
      const result = await client.scan(cursor, { MATCH: `cinema:v1:user:${userId}*`, COUNT: 200 });
      cursor = result.cursor;
      keys.push(...result.keys);
    } while (cursor !== '0');
    keys.push(this.userKey(userId), `cinema:v1:share:${user.shareId}`);
    if (keys.length) await client.del([...new Set(keys)]);
  }
}
