import { BadRequestException, Injectable } from '@nestjs/common';
import { randomBytes } from 'crypto';
import { RedisService } from './redis.service';
import { RoomLifecycleNotificationService } from './room-lifecycle-notification.service';
import { EXPECTED_URL_DURATION_LUA } from './cinema-room.duration';
import { QueueTitlePatch, QUEUE_TITLES_CAS_LUA } from './episode-catalog';

export type DeviceType = 'phone' | 'tablet' | 'desktop' | 'tv' | 'projector' | 'car';
export type DeviceState = 'idle' | 'waiter' | 'in_room' | 'offline';
export type SourceType = 'none' | 'url' | 'webrtc_file' | 'webrtc_camera';

export interface RoomPlaybackState {
  positionMs: number;
  paused: boolean;
  anchorStartedAtMs?: number | null;
  anchorPositionMs?: number | null;
  updatedAt: number;
}

export interface RoomSourceState {
  sourceType: SourceType;
  mediaUrl?: string;
  durationMs?: number;
  publisherSocketId?: string;
}

export interface RoomMember {
  deviceId: string;
  socketId: string;
  deviceType: DeviceType;
  userName?: string;
  displayName?: string | null;
  avatarUrl?: string | null;
  shareId?: string;
  userId?: string;
  joinedAt: number;
}

export type RoomMemberRole = 'owner' | 'admin' | 'member';

export interface RoomQueueItem {
  id: string;
  sourceType: SourceType;
  mediaUrl?: string;
  durationMs?: number;
  title?: string;
  addedAt: number;
  addedByUserId?: string;
}

export interface CinemaRoom {
  roomId: string;
  inviteToken?: string;
  persistent?: boolean;
  deleteCode?: string | null;
  createdAt: number;
  updatedAt: number;
  ownerUserId?: string;
  ownerDeviceId?: string;
  ownerShareId?: string;
  ownerDisplayName?: string | null;
  ownerAvatarUrl?: string | null;
  adminUserIds?: string[];
  queue?: RoomQueueItem[];
  currentQueueItemId?: string | null;
  preview?: { dataUrl: string; updatedAt: number; publisherSocketId?: string };
  source: RoomSourceState;
  playback: RoomPlaybackState;
  members: RoomMember[];
  everOccupied?: boolean;
  closingAt?: number | null;
}

export interface DevicePresence {
  deviceId: string;
  deviceType: DeviceType;
  state: DeviceState;
  roomId: string | null;
  socketId: string;
  updatedAt: number;
}

interface WaiterRecord {
  waiterToken: string;
  deviceId: string;
  deviceType: DeviceType;
  socketId: string;
  createdAt: number;
}

@Injectable()
export class CinemaRoomService {
  private readonly roomTtlSec = Number(process.env.ROOM_STATE_TTL_SEC ?? 86400);
  private readonly inviteTtlSec = Number(process.env.INVITE_TTL_SEC ?? 600);
  private readonly waiterTtlSec = Number(process.env.WAITER_TTL_SEC ?? 600);
  private readonly deviceTtlSec = Number(
    process.env.DEVICE_STATE_TTL_SEC ?? 86400,
  );

  constructor(private readonly redisService: RedisService, private readonly lifecycleNotifications: RoomLifecycleNotificationService) {}

  private roomKey(roomId: string) {
    return `cinema:v1:room:${roomId}`;
  }

  private inviteKey(token: string) {
    return `cinema:v1:invite:${token}`;
  }

  private waiterKey(token: string) {
    return `cinema:v1:waiter:${token}`;
  }

  private deviceKey(deviceId: string) {
    return `cinema:v1:device:${deviceId}`;
  }

  private userKey(userId: string) {
    return `cinema:v1:user:${userId}`;
  }

  private roomToken() {
    return randomBytes(6).toString('base64url');
  }

  private assertAllowedMediaUrl(mediaUrl?: string) {
    if (!mediaUrl) return;
    let parsed: URL;
    try { parsed = new URL(mediaUrl); } catch { throw new BadRequestException('Invalid media URL'); }
    if (!['https:', 'http:'].includes(parsed.protocol)) throw new BadRequestException('Unsupported media URL protocol');
    const blockedHosts = (process.env.CONTENT_BLOCKED_HOSTS ?? '').split(',').map((value) => value.trim().toLowerCase()).filter(Boolean);
    const hostname = parsed.hostname.toLowerCase();
    if (blockedHosts.some((blocked) => hostname === blocked || hostname.endsWith(`.${blocked}`))) throw new BadRequestException('Media source is blocked');
    let normalized = mediaUrl.toLowerCase();
    try { normalized = decodeURIComponent(mediaUrl).toLowerCase(); } catch { /* compare the original malformed encoding */ }
    const blockedTerms = (process.env.CONTENT_BLOCKED_TERMS ?? '').split(',').map((value) => value.trim().toLowerCase()).filter(Boolean);
    if (blockedTerms.some((term) => normalized.includes(term))) throw new BadRequestException('Media source is blocked');
  }

  private inviteToken() {
    return randomBytes(24).toString('base64url');
  }

  private parseJson<T>(raw: string | null): T | null {
    if (!raw) return null;
    return JSON.parse(raw) as T;
  }

  private normalizeRoom(room: CinemaRoom) {
    room.adminUserIds ??= [];
    if (!room.queue) {
      room.queue = room.source.sourceType === 'url' && room.source.mediaUrl ? [{
        id: `legacy-${room.roomId}`,
        sourceType: 'url',
        mediaUrl: room.source.mediaUrl,
        durationMs: room.source.durationMs,
        title: room.source.mediaUrl,
        addedAt: room.createdAt,
        addedByUserId: room.ownerUserId,
      }] : [];
    }
    if (room.currentQueueItemId === undefined) room.currentQueueItemId = room.queue[0]?.id ?? null;
    return room;
  }

  private async saveRoomState(room: CinemaRoom) {
    const client = this.redisService.getClient();
    const serialized = JSON.stringify(room);

    if (room.persistent) {
      await Promise.all([
        client.set(this.roomKey(room.roomId), serialized),
        room.inviteToken
          ? client.set(this.inviteKey(room.inviteToken), room.roomId)
          : Promise.resolve(null),
      ]);
      return;
    }

    // Room membership synchronization is also the heartbeat for a temporary
    // room. Refresh its canonical invite alongside the room itself so a tab
    // that has been playing longer than INVITE_TTL_SEC can still reload and
    // rejoin during the reconnect grace instead of orphaning the room.
    await Promise.all([
      client.set(this.roomKey(room.roomId), serialized, {
        EX: this.roomTtlSec,
      }),
      room.inviteToken
        ? client.set(this.inviteKey(room.inviteToken), room.roomId, {
          EX: this.roomTtlSec,
        })
        : Promise.resolve(null),
    ]);
  }

  private async saveInviteMapping(
    inviteToken: string,
    roomId: string,
    persistent = false,
  ) {
    const client = this.redisService.getClient();

    if (persistent) {
      await client.set(this.inviteKey(inviteToken), roomId);
      return;
    }

    await client.set(this.inviteKey(inviteToken), roomId, {
      EX: this.inviteTtlSec,
    });
  }

  async createRoom(params: {
    sourceType: SourceType;
    mediaUrl?: string;
    durationMs?: number;
    publisherSocketId?: string;
    persistent?: boolean;
    deleteCode?: string | null;
    ownerUserId?: string;
    ownerDeviceId?: string;
    ownerShareId?: string;
    ownerDisplayName?: string | null;
    ownerAvatarUrl?: string | null;
  }) {
    this.assertAllowedMediaUrl(params.mediaUrl);
    const now = Date.now();
    const roomId = this.roomToken();
    const inviteToken = this.inviteToken();

    const startsPlaying =
      params.sourceType === 'webrtc_file' || params.sourceType === 'url';
    const room: CinemaRoom = {
      roomId,
      inviteToken,
      persistent: Boolean(params.persistent),
      deleteCode: params.deleteCode?.trim() || null,
      createdAt: now,
      updatedAt: now,
      ownerUserId: params.ownerUserId,
      ownerDeviceId: params.ownerDeviceId,
      ownerShareId: params.ownerShareId,
      ownerDisplayName: params.ownerDisplayName,
      ownerAvatarUrl: params.ownerAvatarUrl,
      adminUserIds: [],
      source: {
        sourceType: params.sourceType,
        mediaUrl: params.mediaUrl,
        durationMs: params.durationMs,
        publisherSocketId: params.publisherSocketId,
      },
      playback: {
        positionMs: 0,
        paused: !startsPlaying,
        anchorStartedAtMs: startsPlaying ? now : null,
        anchorPositionMs: startsPlaying ? 0 : null,
        updatedAt: now,
      },
      members: [],
    };
    if (params.sourceType === 'url' && params.mediaUrl) {
      const item: RoomQueueItem = {
        id: this.roomToken(), sourceType: 'url', mediaUrl: params.mediaUrl,
        durationMs: params.durationMs, title: params.mediaUrl, addedAt: now,
        addedByUserId: params.ownerUserId,
      };
      room.queue = [item];
      room.currentQueueItemId = item.id;
    } else {
      room.queue = [];
      room.currentQueueItemId = null;
    }

    await this.saveRoomState(room);
    await this.saveInviteMapping(inviteToken, roomId, room.persistent);

    return { room, inviteToken };
  }

  async getRoom(roomId: string) {
    const raw = await this.redisService.getClient().get(this.roomKey(roomId));
    const room = this.parseJson<CinemaRoom>(raw);
    return room ? this.normalizeRoom(room) : null;
  }

  async claimOwnerIfMissing(roomId: string, owner: { id: string; shareId: string; displayName: string | null; avatarUrl?: string | null }) {
    const room = await this.getRoom(roomId);
    if (!room || (room.ownerUserId && room.ownerUserId !== owner.id)) return room;
    const changed = !room.ownerUserId
      || room.ownerShareId !== owner.shareId
      || room.ownerDisplayName !== owner.displayName
      || room.ownerAvatarUrl !== (owner.avatarUrl ?? null);
    if (!changed) return room;
    room.ownerUserId = owner.id;
    room.ownerShareId = owner.shareId;
    room.ownerDisplayName = owner.displayName;
    room.ownerAvatarUrl = owner.avatarUrl ?? null;
    room.updatedAt = Date.now();
    await this.saveRoomState(room);
    return room;
  }

  async listRooms() {
    const client = this.redisService.getClient();
    const rooms: CinemaRoom[] = [];
    let cursor = '0';

    do {
      const result = await client.scan(cursor, {
        MATCH: this.roomKey('*'),
        COUNT: 200,
      });
      cursor = result.cursor;

      if (result.keys.length) {
        const rawRooms = await client.mGet(result.keys);
        for (const raw of rawRooms) {
          const room = this.parseJson<CinemaRoom>(raw);
          if (room) {
            rooms.push(this.normalizeRoom(room));
          }
        }
      }
    } while (cursor !== '0');

    rooms.sort((left, right) => right.updatedAt - left.updatedAt);
    return rooms;
  }

  async listRoomsForUserNetwork(userId: string, currentDeviceId?: string) {
    const client = this.redisService.getClient();
    const [following, friends] = await Promise.all([
      client.sMembers(`cinema:v1:user:${userId}:following`),
      client.sMembers(`cinema:v1:user:${userId}:friends`),
    ]);
    // Watch history is a separate surface. A past visit must never make an
    // ended or otherwise unrelated room appear in the live discovery list.
    const visibleOwners = new Set([userId, ...following, ...friends]);
    const friendSet = new Set(friends);
    const followingSet = new Set(following);
    const ownDeviceIds = new Set(await client.hKeys(`cinema:v1:user:${userId}:devices`));
    const rooms = new Map((await this.listRooms()).map((room) => [room.roomId, room]));
    const visibleRooms = await Promise.all([...rooms.values()].map(async (room) => {
      const deviceOwnerRows = room.members.length
        ? await client.mGet(room.members.map((member) => `cinema:v1:device-owner:${member.deviceId}`))
        : [];
      // Room membership is socket-scoped and is pruned by the gateway. Device
      // presence is not suitable for counting: two browser tabs share one
      // deviceId and the last registration overwrites the other socket.
      const onlineMembers = room.members.map((member, index) => ({
        ...member,
        resolvedUserId: member.userId ?? deviceOwnerRows[index] ?? undefined,
      }));
      // Empty temporary rooms remain discoverable during the canonical
      // reconnect grace. This lets every client render "Closing…" instead of
      // dropping the card while the owner reloads. Ordinary abandoned/never
      // occupied empty rooms still stay out of live discovery.
      if (onlineMembers.length === 0 && room.closingAt == null) return null;
      const relatedMember = onlineMembers.find((member) => member.resolvedUserId && visibleOwners.has(member.resolvedUserId));
      const ownDevicePresent = onlineMembers.some((member) => ownDeviceIds.has(member.deviceId));
      const ownedByDevice = Boolean(room.ownerDeviceId && ownDeviceIds.has(room.ownerDeviceId));
      const ownerIsVisible = Boolean(room.ownerUserId && visibleOwners.has(room.ownerUserId));
      if (!ownerIsVisible && !relatedMember && !ownDevicePresent && !ownedByDevice) return null;
      const effectiveOwnerUserId = room.ownerUserId ?? relatedMember?.resolvedUserId;
      const effectiveOwner = effectiveOwnerUserId ? this.parseJson<{ displayName?: string | null }>(await client.get(this.userKey(effectiveOwnerUserId))) : null;
      const friendPresent = Boolean(
        (room.ownerUserId && friendSet.has(room.ownerUserId))
        || onlineMembers.some((member) => member.resolvedUserId && friendSet.has(member.resolvedUserId)),
      );
      const followedPresent = Boolean(
        (room.ownerUserId && followingSet.has(room.ownerUserId))
        || onlineMembers.some((member) => member.resolvedUserId && followingSet.has(member.resolvedUserId)),
      );
      return {
        roomId: room.roomId,
        // Refresh the room's stable discovery invite even when ordinary join
        // links rotate or expire.
        inviteToken: await this.getOrCreateRoomInviteToken(room.roomId),
        ownerShareId: room.ownerShareId,
        ownerDisplayName: room.ownerDisplayName ?? effectiveOwner?.displayName,
        relationship: effectiveOwnerUserId === userId || ownDevicePresent || ownedByDevice
          ? 'mine'
          : friendPresent
            ? 'friend'
            : followedPresent
              ? 'following'
              : 'visited',
        sourceType: room.source.sourceType,
        durationMs: room.source.durationMs ?? 0,
        playback: room.playback,
        onlineMembers: onlineMembers.length,
        currentDevicePresent: Boolean(currentDeviceId && onlineMembers.some((member) => member.deviceId === currentDeviceId)),
        closingAt: room.closingAt ?? null,
        previewUrl: room.preview?.dataUrl ?? null,
        updatedAt: room.updatedAt,
      };
    }));
    return visibleRooms.filter((room): room is NonNullable<typeof room> => room !== null);
  }

  async updatePreview(roomId: string, dataUrl: string, publisherSocketId?: string) {
    const room = await this.getRoom(roomId);
    if (!room) return null;
    room.preview = { dataUrl, updatedAt: Date.now(), publisherSocketId };
    await this.saveRoomState(room);
    return room.preview;
  }

  async saveRoom(room: CinemaRoom) {
    await this.saveRoomState(room);
  }

  async getRoomIdByInvite(inviteToken: string) {
    const mappedRoomId = await this.redisService.getClient().get(this.inviteKey(inviteToken));
    if (mappedRoomId) return mappedRoomId;

    // Repair canonical mappings created before invite heartbeats were tied to
    // room heartbeats. The token is still the proof of access and the room
    // state remains authoritative; rotated one-off invites are not recovered.
    const canonicalRoom = (await this.listRooms()).find((room) => room.inviteToken === inviteToken);
    if (!canonicalRoom) return null;
    if (canonicalRoom.persistent) {
      await this.redisService.getClient().set(this.inviteKey(inviteToken), canonicalRoom.roomId);
    } else {
      await this.redisService.getClient().set(
        this.inviteKey(inviteToken),
        canonicalRoom.roomId,
        { EX: this.roomTtlSec },
      );
    }
    return canonicalRoom.roomId;
  }

  async issueInvite(roomId: string) {
    const room = await this.getRoom(roomId);
    if (!room) return null;
    const inviteToken = this.inviteToken();
    await this.saveInviteMapping(inviteToken, roomId, Boolean(room.persistent));
    return inviteToken;
  }

  async getOrCreateRoomInviteToken(roomId: string) {
    const room = await this.getRoom(roomId);
    if (!room) return null;

    if (room.inviteToken) {
      await this.saveInviteMapping(
        room.inviteToken,
        roomId,
        Boolean(room.persistent),
      );
      return room.inviteToken;
    }

    const inviteToken = this.inviteToken();
    room.inviteToken = inviteToken;
    room.updatedAt = Date.now();
    await this.saveRoom(room);
    await this.saveInviteMapping(inviteToken, roomId, Boolean(room.persistent));
    return inviteToken;
  }

  async addMember(roomId: string, member: Omit<RoomMember, 'joinedAt'>) {
    const room = await this.getRoom(roomId);
    if (!room) return null;

    const now = Date.now();
    const userWasPresent = Boolean(member.userId && room.members.some((existing) => existing.userId === member.userId));
    // Replace by socketId only (same tab re-join). Allow multiple members per deviceId (e.g. two tabs).
    room.members = room.members.filter(
      (existing) => existing.socketId !== member.socketId,
    );
    room.members.push({
      ...member,
      joinedAt: now,
    });
    room.everOccupied = true;
    room.closingAt = null;
    room.updatedAt = now;
    await this.saveRoom(room);
    if (member.userId && !userWasPresent) await this.lifecycleNotifications.memberEntered(room, member.userId);

    return room;
  }

  async removeMemberBySocket(roomId: string, socketId: string) {
    const room = await this.getRoom(roomId);
    if (!room) return null;

    const removedUserId = room.members.find((member) => member.socketId === socketId)?.userId;
    const prevLen = room.members.length;
    room.members = room.members.filter(
      (member) => member.socketId !== socketId,
    );
    if (room.members.length === prevLen) return room;

    room.updatedAt = Date.now();
    await this.saveRoom(room);
    if (removedUserId && !room.members.some((member) => member.userId === removedUserId)) await this.lifecycleNotifications.memberLeft(roomId, removedUserId);
    return room;
  }

  async updateMemberProfileBySocket(
    roomId: string,
    socketId: string,
    profile: Pick<RoomMember, 'userId' | 'shareId' | 'displayName' | 'avatarUrl'>,
  ) {
    const room = await this.getRoom(roomId);
    if (!room) return null;
    const member = room.members.find((item) => item.socketId === socketId);
    if (!member) return room;
    const previousUserId = member.userId;
    const userWasPresent = Boolean(profile.userId && room.members.some((item) => item.socketId !== socketId && item.userId === profile.userId));
    const changed = member.userId !== profile.userId
      || member.shareId !== profile.shareId
      || member.displayName !== profile.displayName
      || member.avatarUrl !== profile.avatarUrl;
    if (!changed) return room;
    Object.assign(member, profile);
    room.updatedAt = Date.now();
    await this.saveRoom(room);
    if (previousUserId && previousUserId !== profile.userId && !room.members.some((item) => item.userId === previousUserId)) await this.lifecycleNotifications.memberLeft(roomId, previousUserId);
    if (profile.userId && previousUserId !== profile.userId && !userWasPresent) await this.lifecycleNotifications.memberEntered(room, profile.userId);
    return room;
  }

  async pruneMembers(roomId: string, activeSocketIds: Set<string>) {
    const room = await this.getRoom(roomId);
    if (!room) return null;
    const previousUserIds = new Set(room.members.flatMap((member) => member.userId ? [member.userId] : []));
    const members = room.members.filter((member) => activeSocketIds.has(member.socketId));
    if (members.length === room.members.length) {
      // Member synchronization doubles as a heartbeat for temporary rooms.
      // A paused but actively occupied room must not expire underneath users.
      await this.saveRoom(room);
      return room;
    }
    room.members = members;
    room.updatedAt = Date.now();
    await this.saveRoom(room);
    const remainingUserIds = new Set(members.flatMap((member) => member.userId ? [member.userId] : []));
    await Promise.all([...previousUserIds].filter((userId) => !remainingUserIds.has(userId)).map((userId) => this.lifecycleNotifications.memberLeft(roomId, userId)));
    return room;
  }

  async removeMemberByDevice(roomId: string, deviceId: string) {
    const room = await this.getRoom(roomId);
    if (!room) return null;

    const removedUserIds = new Set(room.members.filter((member) => member.deviceId === deviceId).flatMap((member) => member.userId ? [member.userId] : []));
    const prevLen = room.members.length;
    room.members = room.members.filter(
      (member) => member.deviceId !== deviceId,
    );
    if (room.members.length === prevLen) return room;

    room.updatedAt = Date.now();
    await this.saveRoom(room);
    await Promise.all([...removedUserIds].filter((userId) => !room.members.some((member) => member.userId === userId)).map((userId) => this.lifecycleNotifications.memberLeft(roomId, userId)));
    return room;
  }

  async setClosingAt(roomId: string, closingAt: number | null) {
    const room = await this.getRoom(roomId);
    if (!room || room.persistent || (room.closingAt ?? null) === closingAt) return room;
    room.closingAt = closingAt;
    await this.saveRoomState(room);
    return room;
  }

  async closeRoom(roomId: string) {
    const room = await this.getRoom(roomId);
    if (!room) return null;
    const client = this.redisService.getClient();
    const keysToDelete = [this.roomKey(roomId)];
    if (room.inviteToken) {
      keysToDelete.push(this.inviteKey(room.inviteToken));
    }
    await client.del(keysToDelete);
    await this.lifecycleNotifications.roomClosed(roomId);
    return room;
  }

  async anonymizeUser(userId: string) {
    const rooms = await this.listRooms();
    for (const room of rooms) {
      let changed = false;
      if (room.ownerUserId === userId) {
        room.ownerUserId = undefined;
        room.ownerShareId = undefined;
        room.ownerDisplayName = null;
        room.ownerAvatarUrl = null;
        changed = true;
      }
      const admins = (room.adminUserIds ?? []).filter((id) => id !== userId);
      if (admins.length !== (room.adminUserIds ?? []).length) { room.adminUserIds = admins; changed = true; }
      for (const member of room.members) {
        if (member.userId !== userId) continue;
        member.userId = undefined;
        member.shareId = undefined;
        member.displayName = null;
        member.avatarUrl = null;
        member.userName = 'Deleted user';
        changed = true;
      }
      for (const item of room.queue ?? []) {
        if (item.addedByUserId === userId) { item.addedByUserId = undefined; changed = true; }
      }
      if (changed) { room.updatedAt = Date.now(); await this.saveRoomState(room); }
    }
  }

  async isMember(roomId: string, deviceId: string) {
    const room = await this.getRoom(roomId);
    if (!room) return false;
    return room.members.some((member) => member.deviceId === deviceId);
  }

  async updateSource(
    roomId: string,
    source: {
      sourceType: SourceType;
      mediaUrl?: string;
      durationMs?: number;
      publisherSocketId?: string;
    },
  ) {
    this.assertAllowedMediaUrl(source.mediaUrl);
    const room = await this.getRoom(roomId);
    if (!room) return null;

    const now = Date.now();
    const startsPlaying =
      source.sourceType === 'webrtc_file' || source.sourceType === 'url';
    room.source = {
      sourceType: source.sourceType,
      mediaUrl: source.mediaUrl,
      durationMs: source.durationMs,
      publisherSocketId: source.publisherSocketId,
    };
    if (source.sourceType === 'url' && source.mediaUrl) {
      const current = room.queue?.find((item) => item.id === room.currentQueueItemId);
      if (current) {
        Object.assign(current, { sourceType: 'url' as const, mediaUrl: source.mediaUrl, durationMs: source.durationMs, title: current.title || source.mediaUrl });
      } else {
        const item: RoomQueueItem = { id: this.roomToken(), sourceType: 'url', mediaUrl: source.mediaUrl, durationMs: source.durationMs, title: source.mediaUrl, addedAt: now };
        room.queue = [...(room.queue ?? []), item];
        room.currentQueueItemId = item.id;
      }
    } else {
      room.currentQueueItemId = null;
    }
    room.playback = {
      positionMs: 0,
      paused: !startsPlaying,
      anchorStartedAtMs: startsPlaying ? now : null,
      anchorPositionMs: startsPlaying ? 0 : null,
      updatedAt: now,
    };
    room.updatedAt = now;
    await this.saveRoom(room);
    return room;
  }

  async updatePlayback(
    roomId: string,
    patch: Partial<
      Pick<
        RoomPlaybackState,
        'positionMs' | 'paused' | 'anchorStartedAtMs' | 'anchorPositionMs'
      >
    >,
  ) {
    const room = await this.getRoom(roomId);
    if (!room) return null;

    room.playback = {
      ...room.playback,
      ...patch,
      updatedAt: Date.now(),
    };
    room.updatedAt = Date.now();
    await this.saveRoom(room);
    return room;
  }

  async updateSourceDuration(roomId: string, durationMs: number, expectedMediaUrl?: string) {
    if (expectedMediaUrl !== undefined) {
      if (!Number.isFinite(durationMs) || durationMs <= 0) return this.getRoom(roomId);
      const client = this.redisService.getClient();
      const key = this.roomKey(roomId);
      let raw = await client.get(key);
      for (let attempt = 0; attempt < 5; attempt++) {
        const room = this.parseJson<CinemaRoom>(raw);
        if (!room) return null;
        if (room.source.sourceType !== 'url' || room.source.mediaUrl !== expectedMediaUrl) return this.normalizeRoom(room);
        room.source.durationMs = Math.round(durationMs);
        const current = room.queue?.find((item) => item.id === room.currentQueueItemId);
        if (current) current.durationMs = Math.round(durationMs);
        room.updatedAt = Date.now();
        // Serialize in JS: Redis cjson re-encoding can change unrelated empty arrays to objects.
        const result = await client.eval(EXPECTED_URL_DURATION_LUA, {
          keys: [key], arguments: [expectedMediaUrl, raw!, JSON.stringify(room)],
        }) as [number, string];
        if (!Array.isArray(result) || result[0] === 0) return null;
        raw = result[1];
        if (result[0] !== 3) {
          const updated = this.parseJson<CinemaRoom>(raw);
          return updated ? this.normalizeRoom(updated) : null;
        }
      }
      return null;
    }
    const room = await this.getRoom(roomId);
    if (!room || !Number.isFinite(durationMs) || durationMs <= 0) return room;
    room.source.durationMs = Math.round(durationMs);
    const current = room.queue?.find((item) => item.id === room.currentQueueItemId);
    if (current) current.durationMs = Math.round(durationMs);
    room.updatedAt = Date.now();
    await this.saveRoom(room);
    return room;
  }

  roleFor(room: CinemaRoom, member: Pick<RoomMember, 'deviceId' | 'userId'>): RoomMemberRole {
    if ((room.ownerUserId && member.userId === room.ownerUserId) || member.deviceId === room.ownerDeviceId) return 'owner';
    if (member.userId && room.adminUserIds?.includes(member.userId)) return 'admin';
    return 'member';
  }

  async setAdmin(roomId: string, userId: string, enabled: boolean) {
    const room = await this.getRoom(roomId);
    if (!room || userId === room.ownerUserId) return room;
    const admins = new Set(room.adminUserIds ?? []);
    if (enabled) admins.add(userId); else admins.delete(userId);
    room.adminUserIds = [...admins];
    room.updatedAt = Date.now();
    await this.saveRoomState(room);
    return room;
  }

  async enrichQueueTitles(roomId: string, patches: QueueTitlePatch[]): Promise<CinemaRoom | null> {
    if (!patches.length) return null;
    const client = this.redisService.getClient();
    const key = this.roomKey(roomId);
    let raw = await client.get(key);
    for (let attempt = 0; attempt < 5; attempt++) {
      const room = this.parseJson<CinemaRoom>(raw);
      if (!room) return null;
      let changed = false;
      for (const patch of patches) {
        const item = room.queue?.find((entry) => entry.id === patch.id);
        if (item?.sourceType !== 'url' || item.mediaUrl !== patch.mediaUrl || item.title !== patch.originalTitle || item.title === patch.title) continue;
        item.title = patch.title;
        changed = true;
      }
      if (!changed) return null;
      const result = await client.eval(QUEUE_TITLES_CAS_LUA, {
        keys: [key], arguments: [raw!, JSON.stringify(room)],
      }) as [number, string];
      if (!Array.isArray(result) || result[0] === 0) return null;
      if (result[0] === 1) return this.parseJson<CinemaRoom>(result[1]);
      raw = result[1];
    }
    return null;
  }

  async addQueueItem(roomId: string, item: Omit<RoomQueueItem, 'id' | 'addedAt'>) {
    this.assertAllowedMediaUrl(item.mediaUrl);
    const room = await this.getRoom(roomId);
    if (!room) return null;
    const created: RoomQueueItem = { ...item, id: this.roomToken(), addedAt: Date.now() };
    room.queue = [...(room.queue ?? []), created];
    if (!room.currentQueueItemId) this.applyQueueItem(room, created);
    room.updatedAt = Date.now();
    await this.saveRoomState(room);
    return room;
  }

  async updateQueueItem(roomId: string, itemId: string, patch: Pick<RoomQueueItem, 'mediaUrl' | 'title'>) {
    this.assertAllowedMediaUrl(patch.mediaUrl);
    const room = await this.getRoom(roomId);
    if (!room) return null;
    const item = room.queue?.find((entry) => entry.id === itemId);
    if (!item) return room;
    const nextMediaUrl = patch.mediaUrl?.trim() ?? '';
    const sourceChanged = item.mediaUrl?.trim() !== nextMediaUrl;
    item.mediaUrl = nextMediaUrl;
    item.title = patch.title || nextMediaUrl;
    // A title edit is queue metadata, not a request to restart playback.
    if (sourceChanged) {
      item.durationMs = undefined;
      if (room.currentQueueItemId === itemId) this.applyQueueItem(room, item);
    }
    room.updatedAt = Date.now();
    await this.saveRoomState(room);
    return room;
  }

  async reorderQueue(roomId: string, itemIds: string[]) {
    const room = await this.getRoom(roomId);
    if (!room) return null;
    const byId = new Map((room.queue ?? []).map((item) => [item.id, item]));
    if (itemIds.length !== byId.size || new Set(itemIds).size !== byId.size || itemIds.some((id) => !byId.has(id))) return room;
    room.queue = itemIds.map((id) => byId.get(id)!);
    room.updatedAt = Date.now();
    await this.saveRoomState(room);
    return room;
  }

  async selectQueueItem(roomId: string, itemId: string) {
    const room = await this.getRoom(roomId);
    if (!room) return null;
    const item = room.queue?.find((entry) => entry.id === itemId);
    if (!item) return room;
    this.applyQueueItem(room, item);
    room.updatedAt = Date.now();
    await this.saveRoomState(room);
    return room;
  }

  async removeQueueItem(roomId: string, itemId: string) {
    const room = await this.getRoom(roomId);
    if (!room) return null;
    const queue = room.queue ?? [];
    const removedIndex = queue.findIndex((item) => item.id === itemId);
    if (removedIndex < 0) return room;
    const removingCurrent = room.currentQueueItemId === itemId;
    room.queue = queue.filter((item) => item.id !== itemId);
    if (removingCurrent) {
      const next = room.queue[Math.min(removedIndex, room.queue.length - 1)];
      if (next) this.applyQueueItem(room, next); else this.applyEmptySource(room);
    }
    room.updatedAt = Date.now();
    await this.saveRoomState(room);
    return room;
  }

  async advanceQueue(roomId: string, expectedItemId?: string) {
    const room = await this.getRoom(roomId);
    if (!room || (expectedItemId && room.currentQueueItemId !== expectedItemId)) return room;
    const queue = room.queue ?? [];
    const currentIndex = queue.findIndex((item) => item.id === room.currentQueueItemId);
    const next = currentIndex >= 0 ? queue[currentIndex + 1] : queue[0];
    if (next) this.applyQueueItem(room, next); else {
      room.playback = { ...room.playback, positionMs: room.source.durationMs ?? room.playback.positionMs, paused: true, anchorStartedAtMs: null, anchorPositionMs: null, updatedAt: Date.now() };
    }
    room.updatedAt = Date.now();
    await this.saveRoomState(room);
    return room;
  }

  private applyQueueItem(room: CinemaRoom, item: RoomQueueItem) {
    const now = Date.now();
    room.currentQueueItemId = item.id;
    room.source = { sourceType: item.sourceType, mediaUrl: item.mediaUrl, durationMs: item.durationMs };
    room.playback = { positionMs: 0, paused: false, anchorStartedAtMs: now, anchorPositionMs: 0, updatedAt: now };
  }

  private applyEmptySource(room: CinemaRoom) {
    const now = Date.now();
    room.currentQueueItemId = null;
    room.source = { sourceType: 'none' };
    room.playback = { positionMs: 0, paused: true, anchorStartedAtMs: null, anchorPositionMs: null, updatedAt: now };
  }

  async registerWaiter(params: {
    deviceId: string;
    deviceType: DeviceType;
    socketId: string;
  }) {
    const waiterToken = this.inviteToken();
    const record: WaiterRecord = {
      waiterToken,
      deviceId: params.deviceId,
      deviceType: params.deviceType,
      socketId: params.socketId,
      createdAt: Date.now(),
    };

    await this.redisService
      .getClient()
      .set(this.waiterKey(waiterToken), JSON.stringify(record), {
        EX: this.waiterTtlSec,
      });

    return record;
  }

  async consumeWaiter(waiterToken: string) {
    const client = this.redisService.getClient();
    const key = this.waiterKey(waiterToken);
    const raw = await client.get(key);
    if (!raw) return null;
    await client.del(key);
    return this.parseJson<WaiterRecord>(raw);
  }

  async upsertDevice(
    deviceId: string,
    patch: Partial<
      Pick<DevicePresence, 'deviceType' | 'state' | 'roomId' | 'socketId'>
    >,
  ) {
    const client = this.redisService.getClient();
    const key = this.deviceKey(deviceId);
    const prevRaw = await client.get(key);
    const prev = this.parseJson<DevicePresence>(prevRaw);
    const now = Date.now();

    const next: DevicePresence = {
      deviceId,
      deviceType: patch.deviceType ?? prev?.deviceType ?? 'phone',
      state: patch.state ?? prev?.state ?? 'idle',
      roomId: patch.roomId ?? prev?.roomId ?? null,
      socketId: patch.socketId ?? prev?.socketId ?? '',
      updatedAt: now,
    };

    await client.set(key, JSON.stringify(next), { EX: this.deviceTtlSec });
    return next;
  }
}
