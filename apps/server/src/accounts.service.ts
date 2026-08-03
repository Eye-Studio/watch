import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { randomBytes, randomUUID } from 'crypto';
import { RedisService } from './redis.service';
import { UserDevice, UserProfile } from './auth.types';

@Injectable()
export class AccountsService {
  constructor(private readonly redis: RedisService) {}
  private userKey(id: string) { return `cinema:v1:user:${id}`; }
  private deviceKey(userId: string) { return `cinema:v1:user:${userId}:devices`; }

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
    return device;
  }

  async listDevices(userId: string) {
    const entries = Object.values(await this.redis.getClient().hGetAll(this.deviceKey(userId)));
    return entries.map((raw) => JSON.parse(raw) as UserDevice).sort((a, b) => b.lastSeenAt - a.lastSeenAt);
  }

  async removeDevice(userId: string, deviceId: string) {
    await this.redis.getClient().hDel(this.deviceKey(userId), deviceId);
  }

  async follow(userId: string, shareId: string) {
    const target = await this.getByShareId(shareId);
    if (!target) throw new NotFoundException('User not found');
    if (target.id === userId) throw new BadRequestException('Cannot follow yourself');
    const client = this.redis.getClient();
    await client.multi()
      .sAdd(`cinema:v1:user:${userId}:following`, target.id)
      .sAdd(`cinema:v1:user:${target.id}:followers`, userId)
      .sAdd(`cinema:v1:user:${target.id}:unread-followers`, userId)
      .exec();
    return target;
  }

  async unfollow(userId: string, shareId: string) {
    const target = await this.getByShareId(shareId);
    if (target) await this.redis.getClient().multi()
      .sRem(`cinema:v1:user:${userId}:following`, target.id)
      .sRem(`cinema:v1:user:${target.id}:followers`, userId)
      .exec();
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
    return { self: target.id === userId, following, friend, incoming, outgoing };
  }

  async requestFriend(userId: string, shareId: string) {
    const target = await this.getByShareId(shareId);
    if (!target) throw new NotFoundException('User not found');
    if (target.id === userId) throw new BadRequestException('Cannot friend yourself');
    if (await this.redis.getClient().sIsMember(`cinema:v1:user:${userId}:friends`, target.id)) return { status: 'friends' };
    if (await this.redis.getClient().sIsMember(`cinema:v1:user:${userId}:friend-incoming`, target.id)) {
      await this.acceptFriend(userId, target.id);
      return { status: 'friends' };
    }
    await this.redis.getClient().multi()
      .sAdd(`cinema:v1:user:${userId}:friend-outgoing`, target.id)
      .sAdd(`cinema:v1:user:${target.id}:friend-incoming`, userId)
      .sAdd(`cinema:v1:user:${target.id}:unread-friend-requests`, userId)
      .exec();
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
  }

  async rejectFriend(userId: string, senderId: string) {
    await this.redis.getClient().multi()
      .sRem(`cinema:v1:user:${userId}:friend-incoming`, senderId)
      .sRem(`cinema:v1:user:${senderId}:friend-outgoing`, userId)
      .sRem(`cinema:v1:user:${userId}:unread-friend-requests`, senderId)
      .exec();
  }

  async rejectFriendByShareId(userId: string, shareId: string) {
    const target = await this.getByShareId(shareId);
    if (!target) throw new NotFoundException('User not found');
    await this.rejectFriend(userId, target.id);
  }

  async removeFriend(userId: string, shareId: string) {
    const target = await this.getByShareId(shareId);
    if (!target) throw new NotFoundException('User not found');
    await this.redis.getClient().multi()
      .sRem(`cinema:v1:user:${userId}:friends`, target.id)
      .sRem(`cinema:v1:user:${target.id}:friends`, userId)
      .exec();
  }

  async socialUnread(userId: string) {
    const client = this.redis.getClient();
    const hasViewedSocial = Boolean(await client.get(`cinema:v1:user:${userId}:social-viewed`));
    const [followers, friendRequests, visitors] = await Promise.all([
      client.sCard(`cinema:v1:user:${userId}:${hasViewedSocial ? 'unread-followers' : 'followers'}`),
      client.sCard(`cinema:v1:user:${userId}:${hasViewedSocial ? 'unread-friend-requests' : 'friend-incoming'}`),
      client.sCard(`cinema:v1:user:${userId}:${hasViewedSocial ? 'unread-visitors' : 'visitors'}`),
    ]);
    return { followers, friendRequests, visitors, total: followers + friendRequests + visitors };
  }

  async markSocialRead(userId: string) {
    const client = this.redis.getClient();
    await client.del([
      `cinema:v1:user:${userId}:unread-followers`,
      `cinema:v1:user:${userId}:unread-friend-requests`,
      `cinema:v1:user:${userId}:unread-visitors`,
    ]);
    await client.set(`cinema:v1:user:${userId}:social-viewed`, String(Date.now()));
    await client.set(`cinema:v1:user:${userId}:social-read-grace`, '1', { EX: 2 * 60 });
  }

  async social(userId: string) {
    const client = this.redis.getClient();
    const [followingIds, followerIds, friendIds, incomingIds, outgoingIds, visitedIds, visitorIds] = await Promise.all([
      client.sMembers(`cinema:v1:user:${userId}:following`),
      client.sMembers(`cinema:v1:user:${userId}:followers`),
      client.sMembers(`cinema:v1:user:${userId}:friends`),
      client.sMembers(`cinema:v1:user:${userId}:friend-incoming`), client.sMembers(`cinema:v1:user:${userId}:friend-outgoing`),
      client.zRange(`cinema:v1:user:${userId}:visited`, 0, 99, { REV: true }),
      client.zRange(`cinema:v1:user:${userId}:visitors`, 0, 99, { REV: true }),
    ]);
    const load = (ids: string[]) => Promise.all(ids.map((id) => this.getUser(id))).then((v) => v.filter(Boolean));
    return {
      following: await load(followingIds), followers: await load(followerIds), friends: await load(friendIds),
      incoming: await load(incomingIds), outgoing: await load(outgoingIds),
      visited: await load(visitedIds), visitors: await load(visitorIds),
    };
  }
}
