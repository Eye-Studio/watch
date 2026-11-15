import {
  WebSocketGateway,
  WebSocketServer,
  SubscribeMessage,
  MessageBody,
  ConnectedSocket,
} from '@nestjs/websockets';
import { Server, Socket } from 'socket.io';
import {
  CinemaRoomService,
  CinemaRoom,
  DeviceType,
  SourceType,
} from './cinema-room.service';
import { AccountsService } from './accounts.service';
import { SessionService } from './session.service';
import { createHmac } from 'node:crypto';
import { execFile } from 'node:child_process';
import { RedisService } from './redis.service';
import { EpisodeCatalog } from './episode-catalog';

interface SignalPayload {
  to: string;
  data: unknown;
}

interface DeviceRegisterPayload {
  deviceId: string;
  deviceType: DeviceType;
  userName?: string;
  authToken?: string;
}

interface RoomCreatePayload {
  deviceId: string;
  deviceType: DeviceType;
  userName?: string;
  sourceType: SourceType;
  mediaUrl?: string;
  durationMs?: number;
  persistent?: boolean;
  deleteCode?: string;
  authToken?: string;
}

interface RoomJoinByInvitePayload {
  deviceId: string;
  deviceType: DeviceType;
  userName?: string;
  inviteToken: string;
  authToken?: string;
}

interface RoomLeavePayload {
  roomId?: string;
}

interface RoomClosePayload {
  roomId?: string;
}

interface WaiterRegisterPayload {
  deviceId: string;
  deviceType: DeviceType;
}

interface WaiterClaimPayload {
  waiterToken: string;
  roomId?: string;
}

interface MediaLoadPayload {
  roomId: string;
  sourceType: SourceType;
  mediaUrl?: string;
  durationMs?: number;
}

interface MediaPlayPayload {
  roomId: string;
  atMs: number;
}

interface MediaPausePayload {
  roomId: string;
  atMs: number;
}

interface MediaSeekPayload {
  roomId: string;
  toMs: number;
}

interface MediaSyncPayload {
  roomId: string;
  positionMs: number;
  paused: boolean;
  durationMs?: number;
  expectedMediaUrl?: string;
}

interface MediaControlRequestPayload {
  roomId: string;
  action: 'play' | 'pause' | 'seek';
  positionMs: number;
}

interface RoomRolePayload { roomId: string; userId: string; admin: boolean }
interface RoomKickPayload { roomId: string; socketId: string }
interface QueueAddPayload { roomId: string; mediaUrl: string; title?: string }
interface QueueUpdatePayload extends QueueAddPayload { itemId: string }
interface QueueItemPayload { roomId: string; itemId: string }
interface QueueReorderPayload { roomId: string; itemIds: string[] }

interface SocketSession {
  deviceId: string;
  deviceType: DeviceType;
  userName?: string;
  roomId?: string;
  userId?: string;
}

@WebSocketGateway({
  cors: {
    origin: '*',
  },
})
export class SignalingGateway {
  @WebSocketServer()
  server: Server;

  constructor(
    private readonly cinemaRooms: CinemaRoomService,
    private readonly sessionsService: SessionService,
    private readonly accounts: AccountsService,
    private readonly redis: RedisService,
  ) {}

  private sessions = new Map<string, SocketSession>();
  private previewCaptures = new Map<string, Promise<void>>();
  private emptyRoomSince = new Map<string, number>();
  private roomCloseRequestedAt = new Map<string, number>();
  private emptyRoomSweepTimer: NodeJS.Timeout | null = null;
  private emptyRoomSweepRunning = false;
  private readonly explicitLeaveGraceMs = 5_000;
  private readonly emptyRoomReconnectGraceMs = Math.max(5_000, Number(process.env.EMPTY_ROOM_RECONNECT_GRACE_MS ?? 120_000));

  afterInit() {
    this.emptyRoomSweepTimer = setInterval(() => { void this.sweepEmptyRooms(); }, 500);
  }

  onModuleDestroy() {
    if (this.emptyRoomSweepTimer) clearInterval(this.emptyRoomSweepTimer);
  }

  private emitRoomsChanged(reason: string, roomId?: string) {
    this.server.emit('rooms:changed', { reason, roomId, at: Date.now() });
  }

  private historyTitle(room: CinemaRoom) {
    const current = room.queue?.find((item) => item.id === room.currentQueueItemId);
    const raw = current?.title?.trim() || current?.mediaUrl || room.source.mediaUrl || 'Просмотр в Watch';
    try {
      const parsed = new URL(raw);
      const filename = parsed.pathname.split('/').filter(Boolean).at(-1);
      return filename ? decodeURIComponent(filename).slice(0, 160) : parsed.hostname;
    } catch {
      return raw.slice(0, 160);
    }
  }

  private async recordRoomHistory(room: CinemaRoom, force = false) {
    const now = Date.now();
    const base = room.playback.anchorPositionMs ?? room.playback.positionMs;
    const positionMs = room.playback.paused || !room.playback.anchorStartedAtMs
      ? room.playback.positionMs
      : base + Math.max(0, now - room.playback.anchorStartedAtMs);
    const userIds = [...new Set(room.members.map((member) => member.userId).filter((id): id is string => Boolean(id)))];
    await Promise.all(userIds.map((userId) => this.accounts.recordWatchHistory(userId, {
      roomId: room.roomId,
      title: this.historyTitle(room),
      sourceType: room.source.sourceType,
      ownerDisplayName: room.ownerDisplayName ?? null,
      durationMs: Math.max(0, room.source.durationMs ?? 0),
      positionMs: Math.max(0, positionMs),
      paused: room.playback.paused,
      watchedAt: now,
    }, force)));
  }

  private async sweepEmptyRooms() {
    if (this.emptyRoomSweepRunning) return;
    this.emptyRoomSweepRunning = true;
    try {
      const rooms = await this.cinemaRooms.listRooms();
      const existingRoomIds = new Set(rooms.map((room) => room.roomId));
      for (const trackedRoomId of this.emptyRoomSince.keys()) {
        if (!existingRoomIds.has(trackedRoomId)) {
          this.emptyRoomSince.delete(trackedRoomId);
          this.roomCloseRequestedAt.delete(trackedRoomId);
        }
      }
      for (const persistedRoom of rooms) {
        const activeRoomSockets = this.server.sockets.adapter.rooms.get(persistedRoom.roomId);
        // After a server restart persisted members can outlive their sockets.
        // Prune only empty adapter rooms; occupied rooms already synchronize
        // membership and pruning every sweep would rewrite Redis twice a second.
        const room = activeRoomSockets?.size
          ? persistedRoom
          : await this.cinemaRooms.pruneMembers(
            persistedRoom.roomId,
            new Set(this.server.sockets.sockets.keys()),
          ) ?? persistedRoom;
        if (room.currentQueueItemId && !room.playback.paused && room.source.sourceType === 'url' && (room.source.durationMs ?? 0) > 0) {
          const base = room.playback.anchorPositionMs ?? room.playback.positionMs;
          const position = base + (room.playback.anchorStartedAtMs ? Math.max(0, Date.now() - room.playback.anchorStartedAtMs) : 0);
          if (position >= (room.source.durationMs ?? 0)) {
            const advanced = await this.cinemaRooms.advanceQueue(room.roomId, room.currentQueueItemId);
            if (advanced) this.emitQueueChanged(advanced, 'auto-advance');
          }
        }
        if (room.persistent) {
          if (room.closingAt != null) await this.cinemaRooms.setClosingAt(room.roomId, null);
          this.emptyRoomSince.delete(room.roomId);
          this.roomCloseRequestedAt.delete(room.roomId);
          continue;
        }
        if (!room.everOccupied && room.members.length === 0) {
          this.emptyRoomSince.delete(room.roomId);
          this.roomCloseRequestedAt.delete(room.roomId);
          continue;
        }
        if (activeRoomSockets?.size) {
          if (room.closingAt != null) {
            await this.cinemaRooms.setClosingAt(room.roomId, null);
            this.emitRoomsChanged('room-close-cancelled', room.roomId);
          }
          this.emptyRoomSince.delete(room.roomId);
          this.roomCloseRequestedAt.delete(room.roomId);
          continue;
        }
        const graceMs = this.roomCloseRequestedAt.has(room.roomId) ? this.explicitLeaveGraceMs : this.emptyRoomReconnectGraceMs;
        const persistedEmptySince = room.closingAt != null ? room.closingAt - graceMs : undefined;
        const emptySince = this.emptyRoomSince.get(room.roomId) ?? this.roomCloseRequestedAt.get(room.roomId) ?? persistedEmptySince ?? Date.now();
        this.emptyRoomSince.set(room.roomId, emptySince);
        const closingAt = emptySince + graceMs;
        if (room.closingAt !== closingAt) {
          await this.cinemaRooms.setClosingAt(room.roomId, closingAt);
          this.emitRoomsChanged('room-closing', room.roomId);
        }
        if (Date.now() - emptySince < graceMs) continue;
        console.info('[RoomLifecycle] close:empty-timeout', { roomId: room.roomId, emptyForMs: Date.now() - emptySince });
        await this.cinemaRooms.closeRoom(room.roomId);
        this.emitRoomsChanged('room-closed', room.roomId);
        this.emptyRoomSince.delete(room.roomId);
        this.roomCloseRequestedAt.delete(room.roomId);
      }
    } finally {
      this.emptyRoomSweepRunning = false;
    }
  }

  private captureRemotePreview(mediaUrl: string, frameTimeMs: number) {
    return new Promise<Buffer>((resolve, reject) => {
      execFile('ffmpeg', [
        '-hide_banner', '-loglevel', 'error',
        '-ss', (frameTimeMs / 1000).toFixed(3),
        '-user_agent', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36',
        '-headers', `Referer: ${this.appLinkBase}/\r\nOrigin: ${new URL(this.appLinkBase).origin}\r\n`,
        '-i', mediaUrl,
        '-frames:v', '1',
        '-vf', 'scale=320:-2',
        '-q:v', '8',
        '-f', 'image2pipe',
        '-vcodec', 'mjpeg',
        'pipe:1',
      ], { encoding: 'buffer', timeout: 12_000, maxBuffer: 150_000 }, (error, stdout) => {
        if (error) reject(error);
        else resolve(stdout);
      });
    });
  }

  private emitRoomMembers(roomId: string, room: CinemaRoom) {
    console.log('[ConferenceServer] members:broadcast', { roomId, peers: room.members.map((member) => member.socketId) });
    this.server.to(roomId).emit('room:members_changed', {
      roomId,
      members: this.publicRoom(room).members,
    });
    void this.enrichEpisodeTitles(room);
  }

  private episodeCatalog?: EpisodeCatalog;
  private catalogRooms?: Set<string>;
  private pendingCatalogRooms?: Map<string, CinemaRoom>;

  private async enrichEpisodeTitles(room: CinemaRoom) {
    this.episodeCatalog ??= new EpisodeCatalog();
    this.catalogRooms ??= new Set<string>();
    this.pendingCatalogRooms ??= new Map<string, CinemaRoom>();
    if (!this.episodeCatalog.enabled) return;
    if (this.catalogRooms.has(room.roomId)) {
      this.pendingCatalogRooms.set(room.roomId, room);
      return;
    }
    if (this.catalogRooms.size >= 32) return;
    this.catalogRooms.add(room.roomId);
    try {
      const patches = await this.episodeCatalog.titles(room.queue ?? []);
      const updated = await this.cinemaRooms.enrichQueueTitles(room.roomId, patches);
      if (!updated) return;
      const state = this.publicRoom(updated);
      this.server.to(updated.roomId).emit('room:queue_changed', {
        roomId: updated.roomId, queue: state.queue, currentQueueItemId: state.currentQueueItemId,
        source: state.source, playback: state.playback, reason: 'titles-enriched',
      });
      this.emitRoomsChanged('queue-titles-enriched', updated.roomId);
    } catch { /* Metadata outages must never affect playback or expose signed URLs. */ }
    finally {
      this.catalogRooms.delete(room.roomId);
      const pending = this.pendingCatalogRooms.get(room.roomId);
      this.pendingCatalogRooms.delete(room.roomId);
      if (pending) void this.enrichEpisodeTitles(pending);
    }
  }

  private emitQueueChanged(room: CinemaRoom, reason: string) {
    const state = this.publicRoom(room);
    this.server.to(room.roomId).emit('room:queue_changed', {
      roomId: room.roomId, queue: state.queue, currentQueueItemId: state.currentQueueItemId,
      source: state.source, playback: state.playback, reason,
    });
    this.server.to(room.roomId).emit('media:state_changed', {
      roomId: room.roomId, source: room.source, playback: room.playback,
      capabilities: this.getPlaybackCapabilities(room.source.sourceType),
    });
    this.emitRoomsChanged(`queue-${reason}`, room.roomId);
    void this.enrichEpisodeTitles(room);
  }

  private appLinkBase =
    process.env.APP_LINK_BASE ??
    (process.env.PROJECT_WATCH_DOMAIN
      ? `https://${process.env.PROJECT_WATCH_DOMAIN}`
      : `http://localhost:${process.env.LOCAL_WEB_PORT ?? '3100'}`);
  private rotateRoomInviteOnJoin =
    (process.env.ROTATE_ROOM_INVITE_ON_JOIN ?? 'true').toLowerCase() !==
    'false';

  private emitError(client: Socket, code: string, message: string) {
    client.emit('error', { code, message });
  }

  private publicRoom(room: {
    roomId: string;
    persistent?: boolean;
    source: unknown;
    playback: unknown;
    members: CinemaRoom['members'];
    ownerUserId?: string;
    ownerShareId?: string;
    ownerDisplayName?: string | null;
    ownerAvatarUrl?: string | null;
    adminUserIds?: string[];
    queue?: CinemaRoom['queue'];
    currentQueueItemId?: string | null;
  }) {
    const activeMembers = room.members.filter((member) =>
      this.server?.sockets?.sockets.has(member.socketId),
    );
    return {
      roomId: room.roomId,
      persistent: Boolean(room.persistent),
      source: room.source,
      playback: room.playback,
      members: activeMembers.map((member) => ({ ...member, role: this.cinemaRooms.roleFor(room as CinemaRoom, member) })),
      queue: room.queue ?? [],
      currentQueueItemId: room.currentQueueItemId ?? null,
      owner: room.ownerShareId ? {
        shareId: room.ownerShareId,
        displayName: room.ownerDisplayName ?? null,
        avatarUrl: room.ownerAvatarUrl
          ?? activeMembers.find((member) => member.userId === room.ownerUserId)?.avatarUrl
          ?? null,
      } : null,
    };
  }

  getAppLinkBase() {
    return this.appLinkBase;
  }

  private async resetPersistentRoomToEmpty(roomId: string, byDeviceId: string) {
    const updatedRoom = await this.cinemaRooms.updateSource(roomId, {
      sourceType: 'none',
      mediaUrl: undefined,
      durationMs: undefined,
      publisherSocketId: undefined,
    });
    if (!updatedRoom) return null;

    this.server.to(roomId).emit('media:state_changed', {
      roomId,
      source: updatedRoom.source,
      playback: updatedRoom.playback,
      capabilities: this.getPlaybackCapabilities(updatedRoom.source.sourceType),
      byDeviceId,
    });

    return updatedRoom;
  }

  async closeRoomForAdmin(roomId: string, byDeviceId = 'admin') {
    const room = await this.cinemaRooms.getRoom(roomId);
    if (!room) return null;

    console.info('[RoomLifecycle] close:explicit', {
      roomId,
      byDeviceId,
      members: room.members.map((member) => member.socketId),
    });
    await this.cinemaRooms.closeRoom(roomId);
    this.emitRoomsChanged('room-closed', roomId);

    for (const member of room.members) {
      const memberSocket = this.server.sockets.sockets.get(member.socketId);
      if (memberSocket) {
        await memberSocket.leave(roomId);
        memberSocket.emit('room:closed', {
          roomId,
          byDeviceId,
        });
      }

      const prevSession = this.sessions.get(member.socketId);
      if (prevSession) {
        this.sessions.set(member.socketId, {
          ...prevSession,
          roomId: undefined,
        });
      }

      await this.cinemaRooms.upsertDevice(member.deviceId, {
        deviceType: member.deviceType,
        state: 'idle',
        roomId: null,
        socketId: member.socketId,
      });
    }

    return room;
  }

  private getPlaybackCapabilities(sourceType: SourceType) {
    if (sourceType === 'webrtc_camera' || sourceType === 'none') {
      return {
        canPause: false,
        canSeek: false,
        transportControls: false,
      };
    }

    return {
      canPause: true,
      canSeek: true,
      transportControls: true,
    };
  }

  private parseRoomSource(
    sourceType: SourceType,
    mediaUrl?: string,
    durationMs?: number,
  ) {
    if (sourceType === 'none') {
      return {
        sourceType,
        mediaUrl: undefined,
        durationMs: undefined,
      };
    }

    if (sourceType === 'url' && !mediaUrl) {
      return null;
    }

    return {
      sourceType,
      mediaUrl,
      durationMs,
    };
  }

  private async createInvitePayload(roomId: string) {
    const inviteToken = this.rotateRoomInviteOnJoin
      ? await this.cinemaRooms.issueInvite(roomId)
      : await this.cinemaRooms.getOrCreateRoomInviteToken(roomId);
    if (!inviteToken) {
      throw new Error(`Failed to resolve invite token for room ${roomId}`);
    }
    return {
      inviteToken,
      inviteLink: `${this.appLinkBase}/join?token=${inviteToken}`,
    };
  }

  async handleDisconnect(client: Socket) {
    const session = this.sessions.get(client.id);
    if (!session) return;

    if (!session.roomId) {
      await this.cinemaRooms.upsertDevice(session.deviceId, {
        deviceType: session.deviceType,
        state: 'offline',
        roomId: null,
        socketId: '',
      });
      this.sessions.delete(client.id);
      return;
    }

    const room = await this.cinemaRooms.getRoom(session.roomId);
    if (!room) {
      await this.cinemaRooms.upsertDevice(session.deviceId, {
        deviceType: session.deviceType,
        state: 'offline',
        roomId: null,
        socketId: '',
      });
      this.sessions.delete(client.id);
      return;
    }

    console.info('[RoomLifecycle] disconnect:preserve', {
      roomId: session.roomId,
      socketId: client.id,
      deviceId: session.deviceId,
      sourceType: room.source.sourceType,
      wasPublisher: room.source.publisherSocketId === client.id,
      persistent: Boolean(room.persistent),
    });
    let updatedRoom = await this.cinemaRooms.removeMemberBySocket(
      session.roomId,
      client.id,
    );
    if (updatedRoom) {
      let roomsChangedReason = 'member-left';
      if (!updatedRoom.persistent && updatedRoom.members.length === 0) {
        const emptySince = Date.now();
        this.emptyRoomSince.set(session.roomId, emptySince);
        updatedRoom = await this.cinemaRooms.setClosingAt(
          session.roomId,
          emptySince + this.emptyRoomReconnectGraceMs,
        ) ?? updatedRoom;
        roomsChangedReason = 'room-closing';
      }
      this.emitRoomMembers(session.roomId, updatedRoom);
      this.server.to(session.roomId).emit('room:user_left', {
        roomId: session.roomId,
        deviceId: session.deviceId,
        socketId: client.id,
      });
      this.emitRoomsChanged(roomsChangedReason, session.roomId);
    }

    await this.cinemaRooms.upsertDevice(session.deviceId, {
      deviceType: session.deviceType,
      state: 'offline',
      roomId: null,
      socketId: '',
    });
    this.sessions.delete(client.id);
  }

  @SubscribeMessage('device:register')
  async handleDeviceRegister(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: DeviceRegisterPayload,
  ) {
    const { deviceId, deviceType, userName } = payload;
    const authorization = typeof payload.authToken === 'string'
      ? payload.authToken
      : typeof client.handshake.auth?.token === 'string'
        ? client.handshake.auth.token
        : this.sessionsService.getSessionIdFromCookie(client.handshake.headers.cookie);
    const authSession = await this.sessionsService.resolveSocketAuthorization(authorization);
    const previousSession = this.sessions.get(client.id);
    this.sessions.set(client.id, { ...previousSession, deviceId, deviceType, userName, userId: authSession?.userId });
    if (authSession?.userId) {
      const owner = await this.accounts.getUser(authSession.userId);
      await this.accounts.saveDevice(authSession.userId, {
        id: deviceId,
        name: userName?.trim() || `${deviceType}-${deviceId.slice(-4)}`,
        type: deviceType === 'tv' ? 'tv' : 'pwa',
        formFactor: deviceType,
      });
      if (owner && previousSession?.roomId) {
        const existingRoom = await this.cinemaRooms.updateMemberProfileBySocket(
          previousSession.roomId,
          client.id,
          {
            userId: owner.id,
            shareId: owner.shareId,
            displayName: owner.displayName,
            avatarUrl: owner.avatarUrl ?? null,
          },
        );
        if (existingRoom) {
          this.emitRoomMembers(previousSession.roomId, existingRoom);
          this.emitRoomsChanged('member-profile-updated', previousSession.roomId);
        }
        if (existingRoom?.ownerUserId) await this.accounts.recordRoomVisit(owner.id, existingRoom.ownerUserId);
        const isRoomCreator = existingRoom?.ownerDeviceId === previousSession.deviceId;
        if (isRoomCreator) {
          const room = await this.cinemaRooms.claimOwnerIfMissing(previousSession.roomId, owner);
          if (room) {
            for (const member of room.members) {
              const memberUserId = this.sessions.get(member.socketId)?.userId;
              if (memberUserId) await this.accounts.recordRoomVisit(memberUserId, owner.id);
            }
            this.server.to(previousSession.roomId).emit('room:owner_changed', { owner: this.publicRoom(room).owner });
          }
        }
      }
    }
    await this.cinemaRooms.upsertDevice(deviceId, {
      deviceType,
      state: previousSession?.roomId ? 'in_room' : 'idle',
      roomId: previousSession?.roomId ?? null,
      socketId: client.id,
    });

    client.emit('device:registered', {
      deviceId,
      deviceType,
      canScanQr: true,
      canRenderQr: true,
      authenticated: Boolean(authSession?.userId),
    });
  }

  @SubscribeMessage('device:revoke')
  async handleDeviceRevoke(@ConnectedSocket() client: Socket, @MessageBody() payload: { deviceId?: string }) {
    const actor = this.sessions.get(client.id);
    if (!actor?.userId || !payload.deviceId) return;
    const ownerId = await this.redis.getClient().get(`cinema:v1:device-owner:${payload.deviceId}`);
    if (ownerId !== actor.userId) return this.emitError(client, 'FORBIDDEN', 'Device does not belong to this account');
    const presenceRaw = await this.redis.getClient().get(`cinema:v1:device:${payload.deviceId}`);
    const presence = presenceRaw ? JSON.parse(presenceRaw) as { socketId?: string } : null;
    const target = presence?.socketId ? this.server.sockets.sockets.get(presence.socketId) : null;
    if (target) target.emit('device:session_revoked', { deviceId: payload.deviceId });
    return { ok: true };
  }

  @SubscribeMessage('room:create')
  async handleRoomCreate(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: RoomCreatePayload,
  ) {
    const {
      deviceId,
      deviceType,
      userName,
      sourceType,
      mediaUrl,
      durationMs,
      persistent,
      deleteCode,
    } = payload;
    const source = this.parseRoomSource(sourceType, mediaUrl, durationMs);
    if (!source) {
      this.emitError(
        client,
        'INVALID_SOURCE',
        'mediaUrl is required for url source',
      );
      return;
    }

    const session = this.sessions.get(client.id);
    const actionAuthorization = await this.sessionsService.resolveSocketAuthorization(payload.authToken);
    const ownerUserId = actionAuthorization?.userId ?? session?.userId;
    const owner = ownerUserId ? await this.accounts.getUser(ownerUserId) : null;
    const { room, inviteToken } = await this.cinemaRooms.createRoom({
      sourceType: source.sourceType,
      mediaUrl: source.mediaUrl,
      durationMs: source.durationMs,
      publisherSocketId: client.id,
      persistent,
      deleteCode,
      ownerUserId: owner?.id,
      ownerDeviceId: deviceId,
      ownerShareId: owner?.shareId,
      ownerDisplayName: owner?.displayName,
      ownerAvatarUrl: owner?.avatarUrl,
    });

    const updatedRoom = await this.cinemaRooms.addMember(room.roomId, {
      deviceId,
      socketId: client.id,
      deviceType,
      userName,
      displayName: owner?.displayName ?? null,
      avatarUrl: owner?.avatarUrl ?? null,
      shareId: owner?.shareId,
      userId: owner?.id,
    });
    if (!updatedRoom) {
      this.emitError(client, 'ROOM_CREATE_FAILED', 'Failed to create room');
      return;
    }

    this.sessions.set(client.id, {
      deviceId,
      deviceType,
      userName,
      roomId: room.roomId,
      userId: owner?.id,
    });
    await this.cinemaRooms.upsertDevice(deviceId, {
      deviceType,
      state: 'in_room',
      roomId: room.roomId,
      socketId: client.id,
    });

    await client.join(room.roomId);

    console.info('[RoomLifecycle] create', {
      roomId: room.roomId,
      socketId: client.id,
      deviceId,
      sourceType,
      persistent: Boolean(persistent),
    });

    const inviteLink = `${this.appLinkBase}/join?token=${inviteToken}`;
    client.emit('room:created', {
      roomId: room.roomId,
      inviteToken,
      inviteLink,
    });

    client.emit('room:joined', {
      room: this.publicRoom(updatedRoom),
      ...(await this.createInvitePayload(room.roomId)),
      capabilities: this.getPlaybackCapabilities(updatedRoom.source.sourceType),
    });
    this.emitRoomMembers(room.roomId, updatedRoom);
    await this.recordRoomHistory(updatedRoom, true);
    this.emitRoomsChanged('room-created', room.roomId);
  }

  @SubscribeMessage('room:join')
  async handleRoomJoinByInvite(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: RoomJoinByInvitePayload,
  ) {
    const { deviceId, deviceType, userName, inviteToken } = payload;
    const roomId = await this.cinemaRooms.getRoomIdByInvite(inviteToken);
    if (!roomId) {
      this.emitError(
        client,
        'INVITE_EXPIRED',
        'Invite token is invalid or expired',
      );
      return;
    }

    await this.cinemaRooms.pruneMembers(
      roomId,
      new Set(this.server.sockets.sockets.keys()),
    );

    const session = this.sessions.get(client.id);
    const actionAuthorization = await this.sessionsService.resolveSocketAuthorization(payload.authToken);
    const memberUserId = actionAuthorization?.userId ?? session?.userId;
    const memberProfile = memberUserId ? await this.accounts.getUser(memberUserId) : null;
    let updatedRoom = await this.cinemaRooms.addMember(roomId, {
      deviceId,
      socketId: client.id,
      deviceType,
      userName,
      displayName: memberProfile?.displayName ?? null,
      avatarUrl: memberProfile?.avatarUrl ?? null,
      shareId: memberProfile?.shareId,
      userId: memberProfile?.id,
    });
    if (!updatedRoom) {
      this.emitError(client, 'ROOM_NOT_FOUND', 'Room not found');
      return;
    }

    // The room owner is immutable. An authenticated guest must never claim an
    // anonymously created room just because the original owner is offline.
    this.sessions.set(client.id, { ...session, deviceId, deviceType, userName, roomId, userId: memberProfile?.id });
    if (memberProfile?.id) await this.accounts.recordRoomVisit(memberProfile.id, updatedRoom.ownerUserId);
    await this.cinemaRooms.upsertDevice(deviceId, {
      deviceType,
      state: 'in_room',
      roomId,
      socketId: client.id,
    });

    await client.join(roomId);
    client.emit('room:joined', {
      room: this.publicRoom(updatedRoom),
      ...(await this.createInvitePayload(roomId)),
      capabilities: this.getPlaybackCapabilities(updatedRoom.source.sourceType),
    });
    this.emitRoomMembers(roomId, updatedRoom);
    await this.recordRoomHistory(updatedRoom, true);

    client.to(roomId).emit('room:user_joined', {
      roomId,
      deviceId,
      socketId: client.id,
      deviceType,
      userName,
      displayName: memberProfile?.displayName ?? null,
      avatarUrl: memberProfile?.avatarUrl ?? null,
      shareId: memberProfile?.shareId,
    });
    this.emitRoomsChanged('member-joined', roomId);
  }

  @SubscribeMessage('room:leave')
  async handleRoomLeave(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: RoomLeavePayload,
  ) {
    const session = this.sessions.get(client.id);
    if (!session) {
      this.emitError(client, 'DEVICE_NOT_REGISTERED', 'Register device first');
      return;
    }

    const roomId = payload.roomId ?? session.roomId;
    if (!roomId) {
      this.emitError(client, 'ROOM_REQUIRED', 'roomId is required');
      return;
    }

    const existingRoom = await this.cinemaRooms.getRoom(roomId);
    if (existingRoom) await this.recordRoomHistory(existingRoom, true);
    const room = await this.cinemaRooms.removeMemberBySocket(roomId, client.id);
    await client.leave(roomId);

    this.sessions.set(client.id, {
      ...session,
      roomId: undefined,
    });
    await this.cinemaRooms.upsertDevice(session.deviceId, {
      deviceType: session.deviceType,
      state: 'idle',
      roomId: null,
      socketId: client.id,
    });
    let roomsChangedReason = 'member-left';
    if (room && !room.persistent && room.members.length === 0) {
      const emptySince = Date.now();
      this.roomCloseRequestedAt.set(roomId, emptySince);
      this.emptyRoomSince.set(roomId, emptySince);
      await this.cinemaRooms.setClosingAt(roomId, emptySince + this.explicitLeaveGraceMs);
      roomsChangedReason = 'room-closing';
    }
    this.emitRoomsChanged(roomsChangedReason, roomId);

    const streamAuthorLeftPersistentRoom = Boolean(
      existingRoom &&
        existingRoom.persistent &&
        (existingRoom.source.sourceType === 'webrtc_file' ||
          existingRoom.source.sourceType === 'webrtc_camera') &&
        existingRoom.source.publisherSocketId === client.id,
    );
    if (streamAuthorLeftPersistentRoom) {
      await this.resetPersistentRoomToEmpty(roomId, session.deviceId);
    }

    client.emit('room:left', { roomId });
    if (room) {
      this.emitRoomMembers(roomId, room);
      client.to(roomId).emit('room:user_left', {
        roomId,
        deviceId: session.deviceId,
        socketId: client.id,
      });
    }
  }

  @SubscribeMessage('room:close')
  async handleRoomCloseRequest(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: RoomClosePayload,
  ) {
    const session = this.sessions.get(client.id);
    const roomId = payload.roomId ?? session?.roomId;
    if (!session || !roomId || session.roomId !== roomId) return;
    const room = await this.cinemaRooms.getRoom(roomId);
    if (!room || room.persistent || !room.members.some((member) => member.socketId === client.id)) return;
    this.roomCloseRequestedAt.set(roomId, Date.now());
    console.info('[RoomLifecycle] close:client-requested', { roomId, socketId: client.id, deviceId: session.deviceId });
  }

  @SubscribeMessage('device:pair_room')
  async handleDevicePairRoom(@ConnectedSocket() client: Socket, @MessageBody() payload: { pairToken?: string }) {
    if (!payload.pairToken) return;
    const scannerSession = this.sessions.get(client.id);
    if (!scannerSession) return this.emitError(client, 'DEVICE_NOT_REGISTERED', 'Register device first');
    const key = `cinema:v1:pair:${payload.pairToken}`;
    const raw = await this.redis.getClient().getDel(key);
    if (!raw) return this.emitError(client, 'PAIRING_EXPIRED', 'Pairing expired');
    const pairing = JSON.parse(raw) as { status?: string; deviceId?: string; scannerDeviceId?: string };
    if (pairing.status !== 'room_pending' || pairing.scannerDeviceId !== scannerSession.deviceId || !pairing.deviceId) return this.emitError(client, 'PAIRING_INVALID', 'Pairing is invalid');
    const presenceRaw = await this.redis.getClient().get(`cinema:v1:device:${pairing.deviceId}`);
    const presence = presenceRaw ? JSON.parse(presenceRaw) as { socketId?: string } : null;
    const targetSocket = presence?.socketId ? this.server.sockets.sockets.get(presence.socketId) : null;
    const targetSession = targetSocket ? this.sessions.get(targetSocket.id) : null;
    if (!targetSocket || !targetSession) return this.emitError(client, 'PAIRING_DEVICE_OFFLINE', 'Scanned device is offline');

    for (const [socket, session] of [[client, scannerSession], [targetSocket, targetSession]] as const) {
      if (session.roomId) {
        await this.cinemaRooms.removeMemberBySocket(session.roomId, socket.id);
        await socket.leave(session.roomId);
      }
    }
    const owner = scannerSession.userId ? await this.accounts.getUser(scannerSession.userId) : null;
    const { room, inviteToken } = await this.cinemaRooms.createRoom({
      sourceType: 'none', ownerUserId: owner?.id, ownerDeviceId: scannerSession.deviceId,
      ownerShareId: owner?.shareId, ownerDisplayName: owner?.displayName, ownerAvatarUrl: owner?.avatarUrl,
    });
    let updated = room;
    for (const [socket, session] of [[client, scannerSession], [targetSocket, targetSession]] as const) {
      const profile = session.userId ? await this.accounts.getUser(session.userId) : null;
      updated = await this.cinemaRooms.addMember(room.roomId, {
        deviceId: session.deviceId, socketId: socket.id, deviceType: session.deviceType,
        userName: session.userName, userId: profile?.id, shareId: profile?.shareId,
        displayName: profile?.displayName ?? null, avatarUrl: profile?.avatarUrl ?? null,
      }) ?? updated;
      this.sessions.set(socket.id, { ...session, roomId: room.roomId });
      await socket.join(room.roomId);
      await this.cinemaRooms.upsertDevice(session.deviceId, { deviceType: session.deviceType, state: 'in_room', roomId: room.roomId, socketId: socket.id });
    }
    const inviteLink = `${this.appLinkBase}/join?token=${inviteToken}`;
    for (const socket of [client, targetSocket]) {
      socket.emit('room:created', { roomId: room.roomId, inviteToken, inviteLink });
      socket.emit('room:joined', { room: this.publicRoom(updated), inviteToken, inviteLink, capabilities: this.getPlaybackCapabilities('none') });
    }
    this.emitRoomMembers(room.roomId, updated);
    this.emitRoomsChanged('device-paired-room', room.roomId);
  }

  @SubscribeMessage('waiter:register')
  async handleWaiterRegister(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: WaiterRegisterPayload,
  ) {
    const { deviceId, deviceType } = payload;
    const record = await this.cinemaRooms.registerWaiter({
      deviceId,
      deviceType,
      socketId: client.id,
    });

    this.sessions.set(client.id, { deviceId, deviceType });
    await this.cinemaRooms.upsertDevice(deviceId, {
      deviceType,
      state: 'waiter',
      roomId: null,
      socketId: client.id,
    });

    const claimLink = `${this.appLinkBase}/claim?waiterToken=${record.waiterToken}`;
    client.emit('waiter:registered', {
      waiterToken: record.waiterToken,
      claimLink,
    });
  }

  @SubscribeMessage('waiter:claim')
  async handleWaiterClaim(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: WaiterClaimPayload,
  ) {
    const claimer = this.sessions.get(client.id);
    if (!claimer) {
      this.emitError(client, 'DEVICE_NOT_REGISTERED', 'Register device first');
      return;
    }

    const roomId = payload.roomId ?? claimer.roomId;
    if (!roomId) {
      this.emitError(client, 'ROOM_REQUIRED', 'roomId is required');
      return;
    }

    const isMember = await this.cinemaRooms.isMember(roomId, claimer.deviceId);
    if (!isMember) {
      this.emitError(
        client,
        'FORBIDDEN',
        'Only room members can claim waiters',
      );
      return;
    }

    const claimedWaiter = await this.cinemaRooms.consumeWaiter(
      payload.waiterToken,
    );
    if (!claimedWaiter) {
      this.emitError(
        client,
        'WAITER_EXPIRED',
        'Waiter token is invalid or expired',
      );
      return;
    }

    const claimedSession = this.sessions.get(claimedWaiter.socketId);
    const claimedProfile = claimedSession?.userId ? await this.accounts.getUser(claimedSession.userId) : null;
    const room = await this.cinemaRooms.addMember(roomId, {
      deviceId: claimedWaiter.deviceId,
      socketId: claimedWaiter.socketId,
      deviceType: claimedWaiter.deviceType,
      displayName: claimedProfile?.displayName ?? null,
      avatarUrl: claimedProfile?.avatarUrl ?? null,
      userId: claimedProfile?.id,
    });
    if (!room) {
      this.emitError(client, 'ROOM_NOT_FOUND', 'Room not found');
      return;
    }

    await this.cinemaRooms.upsertDevice(claimedWaiter.deviceId, {
      deviceType: claimedWaiter.deviceType,
      state: 'in_room',
      roomId,
      socketId: claimedWaiter.socketId,
    });

    const waiterSocket = this.server.sockets.sockets.get(
      claimedWaiter.socketId,
    );
    if (waiterSocket) {
      await waiterSocket.join(roomId);
      const waiterSession = this.sessions.get(claimedWaiter.socketId);
      this.sessions.set(claimedWaiter.socketId, {
        deviceId: claimedWaiter.deviceId,
        deviceType: claimedWaiter.deviceType,
        userName: waiterSession?.userName,
        roomId,
        userId: waiterSession?.userId,
      });
      if (waiterSession?.userId) await this.accounts.recordRoomVisit(waiterSession.userId, room.ownerUserId);

      waiterSocket.emit('waiter:claimed', {
        roomId,
        byDeviceId: claimer.deviceId,
      });
      waiterSocket.emit('room:joined', {
        room: this.publicRoom(room),
        ...(await this.createInvitePayload(roomId)),
        capabilities: this.getPlaybackCapabilities(room.source.sourceType),
      });
    }

    this.server.to(roomId).emit('room:user_joined', {
      roomId,
      deviceId: claimedWaiter.deviceId,
      socketId: claimedWaiter.socketId,
      deviceType: claimedWaiter.deviceType,
      displayName: claimedProfile?.displayName ?? null,
      avatarUrl: claimedProfile?.avatarUrl ?? null,
    });
  }

  @SubscribeMessage('media:load')
  async handleMediaLoad(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: MediaLoadPayload,
  ) {
    const session = this.sessions.get(client.id);
    if (!session) {
      this.emitError(client, 'DEVICE_NOT_REGISTERED', 'Register device first');
      return;
    }

    const existingRoom = await this.cinemaRooms.getRoom(payload.roomId);
    const actor = existingRoom?.members.find((member) => member.socketId === client.id);
    if (!existingRoom || !actor || this.cinemaRooms.roleFor(existingRoom, actor) === 'member') {
      this.emitError(client, 'FORBIDDEN', 'Only room owner or admins can load media');
      return;
    }

    const source = this.parseRoomSource(
      payload.sourceType,
      payload.mediaUrl,
      payload.durationMs,
    );
    if (!source) {
      this.emitError(
        client,
        'INVALID_SOURCE',
        'mediaUrl is required for url source',
      );
      return;
    }

    const room = await this.cinemaRooms.updateSource(payload.roomId, {
      sourceType: source.sourceType,
      mediaUrl: source.mediaUrl,
      durationMs: source.durationMs,
      publisherSocketId: client.id,
    });
    if (!room) {
      this.emitError(client, 'ROOM_NOT_FOUND', 'Room not found');
      return;
    }

    this.emitQueueChanged(room, 'source-changed');
  }

  @SubscribeMessage('room:role_set')
  async handleRoomRoleSet(@ConnectedSocket() client: Socket, @MessageBody() payload: RoomRolePayload) {
    const room = await this.cinemaRooms.getRoom(payload.roomId);
    const actor = room?.members.find((member) => member.socketId === client.id);
    if (!room || !actor || this.cinemaRooms.roleFor(room, actor) !== 'owner') return this.emitError(client, 'FORBIDDEN', 'Only room owner can change admins');
    if (!room.members.some((member) => member.userId === payload.userId)) return this.emitError(client, 'USER_NOT_IN_ROOM', 'User is not in room');
    const updated = await this.cinemaRooms.setAdmin(payload.roomId, payload.userId, payload.admin);
    if (!updated) return;
    this.emitRoomMembers(payload.roomId, updated);
    this.server.to(payload.roomId).emit('room:roles_changed', { roomId: payload.roomId, members: this.publicRoom(updated).members });
  }

  @SubscribeMessage('room:kick')
  async handleRoomKick(@ConnectedSocket() client: Socket, @MessageBody() payload: RoomKickPayload) {
    const room = await this.cinemaRooms.getRoom(payload.roomId);
    const actor = room?.members.find((member) => member.socketId === client.id);
    const target = room?.members.find((member) => member.socketId === payload.socketId);
    if (!room || !actor || !target) return;
    const actorRole = this.cinemaRooms.roleFor(room, actor);
    const targetRole = this.cinemaRooms.roleFor(room, target);
    if (actorRole === 'member' || targetRole === 'owner' || (actorRole === 'admin' && targetRole === 'admin')) return this.emitError(client, 'FORBIDDEN', 'You cannot kick this participant');
    const updated = await this.cinemaRooms.removeMemberBySocket(payload.roomId, target.socketId);
    const targetSocket = this.server.sockets.sockets.get(target.socketId);
    if (targetSocket) {
      await targetSocket.leave(payload.roomId);
      targetSocket.emit('room:kicked', { roomId: payload.roomId });
    }
    const targetSession = this.sessions.get(target.socketId);
    if (targetSession) {
      this.sessions.set(target.socketId, { ...targetSession, roomId: undefined });
      await this.cinemaRooms.upsertDevice(targetSession.deviceId, { deviceType: targetSession.deviceType, state: 'idle', roomId: null, socketId: target.socketId });
    }
    if (updated) this.emitRoomMembers(payload.roomId, updated);
    this.emitRoomsChanged('member-kicked', payload.roomId);
  }

  private async queueActor(client: Socket, roomId: string, requireManager: boolean) {
    const room = await this.cinemaRooms.getRoom(roomId);
    const member = room?.members.find((entry) => entry.socketId === client.id);
    if (!room || !member || (requireManager && this.cinemaRooms.roleFor(room, member) === 'member')) return null;
    return { room, member };
  }

  @SubscribeMessage('room:queue_add')
  async handleQueueAdd(@ConnectedSocket() client: Socket, @MessageBody() payload: QueueAddPayload) {
    const actor = await this.queueActor(client, payload.roomId, true);
    if (!actor || !payload.mediaUrl?.trim()) return this.emitError(client, 'FORBIDDEN', 'Only room owner or admins can edit queue');
    const room = await this.cinemaRooms.addQueueItem(payload.roomId, { sourceType: 'url', mediaUrl: payload.mediaUrl.trim(), title: payload.title?.trim() || payload.mediaUrl.trim(), addedByUserId: actor.member.userId });
    if (room) this.emitQueueChanged(room, 'add');
  }

  @SubscribeMessage('room:queue_update')
  async handleQueueUpdate(@ConnectedSocket() client: Socket, @MessageBody() payload: QueueUpdatePayload) {
    if (!await this.queueActor(client, payload.roomId, true) || !payload.mediaUrl?.trim()) return this.emitError(client, 'FORBIDDEN', 'Only room owner or admins can edit queue');
    const room = await this.cinemaRooms.updateQueueItem(payload.roomId, payload.itemId, { mediaUrl: payload.mediaUrl.trim(), title: payload.title?.trim() || payload.mediaUrl.trim() });
    if (room) this.emitQueueChanged(room, 'update');
  }

  @SubscribeMessage('room:queue_remove')
  async handleQueueRemove(@ConnectedSocket() client: Socket, @MessageBody() payload: QueueItemPayload) {
    if (!await this.queueActor(client, payload.roomId, true)) return this.emitError(client, 'FORBIDDEN', 'Only room owner or admins can edit queue');
    const room = await this.cinemaRooms.removeQueueItem(payload.roomId, payload.itemId);
    if (room) this.emitQueueChanged(room, 'remove');
  }

  @SubscribeMessage('room:queue_reorder')
  async handleQueueReorder(@ConnectedSocket() client: Socket, @MessageBody() payload: QueueReorderPayload) {
    if (!await this.queueActor(client, payload.roomId, true)) return this.emitError(client, 'FORBIDDEN', 'Only room owner or admins can edit queue');
    const room = await this.cinemaRooms.reorderQueue(payload.roomId, payload.itemIds);
    if (room) this.emitQueueChanged(room, 'reorder');
  }

  @SubscribeMessage('room:queue_select')
  async handleQueueSelect(@ConnectedSocket() client: Socket, @MessageBody() payload: QueueItemPayload) {
    if (!await this.queueActor(client, payload.roomId, false)) return this.emitError(client, 'FORBIDDEN', 'Only room members can select video');
    const room = await this.cinemaRooms.selectQueueItem(payload.roomId, payload.itemId);
    if (room) this.emitQueueChanged(room, 'select');
  }

  @SubscribeMessage('room:queue_ended')
  async handleQueueEnded(@ConnectedSocket() client: Socket, @MessageBody() payload: QueueItemPayload) {
    const actor = await this.queueActor(client, payload.roomId, false);
    if (!actor || actor.room.currentQueueItemId !== payload.itemId || actor.room.playback.paused) return;
    const room = await this.cinemaRooms.advanceQueue(payload.roomId, payload.itemId);
    if (room) this.emitQueueChanged(room, 'ended');
  }

  private async handleTransportAction(
    client: Socket,
    action: 'play' | 'pause' | 'seek',
    payload: { roomId: string; atMs?: number; toMs?: number },
  ) {
    const session = this.sessions.get(client.id);
    if (!session) {
      this.emitError(client, 'DEVICE_NOT_REGISTERED', 'Register device first');
      return;
    }

    const room = await this.cinemaRooms.getRoom(payload.roomId);
    if (!room) {
      this.emitError(client, 'ROOM_NOT_FOUND', 'Room not found');
      return;
    }

    const isMember = room.members.some(
      (member) => member.deviceId === session.deviceId,
    );
    if (!isMember) {
      this.emitError(
        client,
        'FORBIDDEN',
        'Only room members can control playback',
      );
      return;
    }

    if (room.source.sourceType === 'webrtc_camera') {
      this.emitError(
        client,
        'CONTROL_NOT_SUPPORTED',
        'Camera streams do not support transport controls',
      );
      return;
    }

    const nextPosition =
      action === 'seek'
        ? (payload.toMs ?? room.playback.positionMs)
        : (payload.atMs ?? room.playback.positionMs);

    if (room.source.sourceType === 'webrtc_file') {
      const publisherSocketId = room.source.publisherSocketId;
      if (!publisherSocketId) {
        this.emitError(
          client,
          'PUBLISHER_NOT_FOUND',
          'Room publisher is unavailable',
        );
        return;
      }

      this.server.to(publisherSocketId).emit('media:control_requested', {
        roomId: payload.roomId,
        action,
        positionMs: nextPosition,
        byDeviceId: session.deviceId,
      });
      return;
    }

    const now = Date.now();
    const updatedRoom = await this.cinemaRooms.updatePlayback(payload.roomId, {
      positionMs: nextPosition,
      paused: action === 'pause',
      anchorStartedAtMs: action === 'pause' ? null : now,
      anchorPositionMs: action === 'pause' ? null : nextPosition,
    });
    if (!updatedRoom) {
      this.emitError(client, 'ROOM_NOT_FOUND', 'Room not found');
      return;
    }

    this.server.to(payload.roomId).emit('media:state_changed', {
      roomId: payload.roomId,
      action,
      source: updatedRoom.source,
      playback: updatedRoom.playback,
      capabilities: this.getPlaybackCapabilities(updatedRoom.source.sourceType),
      byDeviceId: session.deviceId,
    });
    await this.recordRoomHistory(updatedRoom);
    this.emitRoomsChanged(`playback-${action}`, payload.roomId);
  }

  @SubscribeMessage('media:play')
  async handleMediaPlay(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: MediaPlayPayload,
  ) {
    await this.handleTransportAction(client, 'play', {
      roomId: payload.roomId,
      atMs: payload.atMs,
    });
  }

  @SubscribeMessage('media:pause')
  async handleMediaPause(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: MediaPausePayload,
  ) {
    await this.handleTransportAction(client, 'pause', {
      roomId: payload.roomId,
      atMs: payload.atMs,
    });
  }

  @SubscribeMessage('media:seek')
  async handleMediaSeek(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: MediaSeekPayload,
  ) {
    await this.handleTransportAction(client, 'seek', {
      roomId: payload.roomId,
      toMs: payload.toMs,
    });
  }

  @SubscribeMessage('sync:state')
  async handleMediaSync(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: MediaSyncPayload,
  ) {
    const session = this.sessions.get(client.id);
    if (!session) return;

    const room = await this.cinemaRooms.getRoom(payload.roomId);
    if (!room) return;
    const isMember = room.members.some(
      (member) => member.deviceId === session.deviceId,
    );
    if (!isMember) return;
    // URL sync is metadata only; it must not reset playback or publish authority.
    if (payload.expectedMediaUrl !== undefined && (room.source.sourceType !== 'url' || payload.expectedMediaUrl !== room.source.mediaUrl)) return;
    if (room.source.sourceType === 'url') {
      const expectedMediaUrl = payload.expectedMediaUrl === undefined ? room.source.mediaUrl : payload.expectedMediaUrl;
      if (typeof expectedMediaUrl !== 'string' || expectedMediaUrl !== room.source.mediaUrl) return;
      const previousDurationMs = room.source.durationMs;
      const updatedRoom = typeof payload.durationMs === 'number' && Number.isFinite(payload.durationMs) && payload.durationMs > 0
        ? await this.cinemaRooms.updateSourceDuration(payload.roomId, payload.durationMs, expectedMediaUrl)
        : room;
      if (updatedRoom && updatedRoom.source.sourceType === 'url' && updatedRoom.source.mediaUrl === expectedMediaUrl && updatedRoom.source.durationMs !== previousDurationMs) {
        this.emitRoomsChanged('source-duration', payload.roomId);
      }
      return;
    }
    if (
      room.source.sourceType === 'webrtc_file' &&
      room.source.publisherSocketId &&
      room.source.publisherSocketId !== client.id
    ) {
      return;
    }

    if (typeof payload.durationMs === 'number' && payload.durationMs > 0) {
      await this.cinemaRooms.updateSourceDuration(payload.roomId, payload.durationMs);
    }

    const updatedRoom = await this.cinemaRooms.updatePlayback(payload.roomId, {
      positionMs: payload.positionMs,
      paused: payload.paused,
      anchorStartedAtMs: payload.paused ? null : Date.now(),
      anchorPositionMs: payload.paused ? null : payload.positionMs,
    });
    if (!updatedRoom) return;

    client.to(payload.roomId).emit('media:state_changed', {
      roomId: payload.roomId,
      action: 'sync',
      source: updatedRoom.source,
      playback: updatedRoom.playback,
      capabilities: this.getPlaybackCapabilities(updatedRoom.source.sourceType),
      byDeviceId: session.deviceId,
    });
    await this.recordRoomHistory(updatedRoom);
    this.emitRoomsChanged('playback-sync', payload.roomId);
  }

  @SubscribeMessage('media:control_request')
  async handleMediaControlRequest(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: MediaControlRequestPayload,
  ) {
    await this.handleTransportAction(client, payload.action, {
      roomId: payload.roomId,
      atMs: payload.positionMs,
      toMs: payload.positionMs,
    });
  }

  @SubscribeMessage('signal')
  handleSignal(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: SignalPayload,
  ) {
    const { to, data } = payload;
    this.server.to(to).emit('signal', {
      from: client.id,
      data,
    });
  }

  @SubscribeMessage('participant:signal')
  handleParticipantSignal(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: SignalPayload,
  ) {
    const sender = this.sessions.get(client.id);
    const target = this.sessions.get(payload.to);
    if (!sender?.roomId || sender.roomId !== target?.roomId) return;
    this.server.to(payload.to).emit('participant:signal', {
      from: client.id,
      data: payload.data,
    });
  }

  @SubscribeMessage('participant:turn-credentials')
  handleParticipantTurnCredentials(@ConnectedSocket() client: Socket) {
    const session = this.sessions.get(client.id);
    const secret = process.env.TURN_AUTH_SECRET;
    const host = process.env.TURN_PUBLIC_HOST;
    if (!session?.roomId || !secret || !host) return null;
    const ttlSec = 24 * 60 * 60;
    const username = `${Math.floor(Date.now() / 1000) + ttlSec}:${client.id}`;
    const credential = createHmac('sha1', secret).update(username).digest('base64');
    const port = Number(process.env.TURN_PORT ?? 3480);
    return {
      urls: [
        `turn:${host}:${port}?transport=udp`,
        `turn:${host}:${port}?transport=tcp`,
      ],
      username,
      credential,
      ttlSec,
    };
  }

  @SubscribeMessage('room:reaction')
  handleRoomReaction(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: { reaction?: string },
  ) {
    const session = this.sessions.get(client.id);
    if (!session?.roomId) return;
    const allowed = new Set(['👍', '🔥', '❤️', '😂', '💩']);
    if (!payload?.reaction || !allowed.has(payload.reaction)) return;
    this.server.to(session.roomId).emit('room:reaction', {
      reaction: payload.reaction,
      from: client.id,
      at: Date.now(),
    });
  }

  @SubscribeMessage('room:preview')
  async handleRoomPreview(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: { dataUrl?: string; frameTimeMs?: number },
  ) {
    const session = this.sessions.get(client.id);
    const dataUrl = payload?.dataUrl;
    const frameTimeMs = Number.isFinite(payload?.frameTimeMs) ? Math.max(0, Math.round(payload.frameTimeMs!)) : null;
    if (!session?.roomId || !dataUrl) return;
    if (!/^data:image\/jpeg;base64,[a-zA-Z0-9+/=]+$/.test(dataUrl) || dataUrl.length > 100_000) {
      console.warn('[RoomPreview] rejected', { roomId: session.roomId, socketId: client.id, reason: 'invalid-image', frameTimeMs, bytes: dataUrl.length });
      client.emit('room:preview_result', { accepted: false, reason: 'invalid-image', frameTimeMs });
      return;
    }
    const room = await this.cinemaRooms.getRoom(session.roomId);
    if (!room) return;
    const senderIsMember = room.members.some((member) => member.socketId === client.id);
    if (!senderIsMember) {
      client.emit('room:preview_result', { accepted: false, reason: 'not-room-member', publisherSocketId: room.preview?.publisherSocketId ?? null });
      return;
    }
    const currentPublisherId = room.preview?.publisherSocketId;
    const currentPublisherAlive = Boolean(currentPublisherId && this.server.sockets.sockets.has(currentPublisherId));
    const leaseActive = currentPublisherAlive && Date.now() - (room.preview?.updatedAt ?? 0) < 7_000;
    if (leaseActive && currentPublisherId !== client.id) {
      console.info('[RoomPreview] rejected', { roomId: session.roomId, socketId: client.id, reason: 'publisher-lease', publisherSocketId: currentPublisherId, frameTimeMs });
      client.emit('room:preview_result', { accepted: false, reason: 'publisher-lease', publisherSocketId: currentPublisherId, frameTimeMs });
      return;
    }
    const preview = await this.cinemaRooms.updatePreview(session.roomId, dataUrl, client.id);
    console.info('[RoomPreview] accepted', { roomId: session.roomId, socketId: client.id, previousPublisherSocketId: currentPublisherId ?? null, frameTimeMs, bytes: dataUrl.length, updatedAt: preview?.updatedAt ?? null });
    client.emit('room:preview_result', { accepted: true, publisherSocketId: client.id, frameTimeMs, updatedAt: preview?.updatedAt });
    if (preview) this.emitRoomsChanged('preview-updated', session.roomId);
  }

  @SubscribeMessage('room:preview_capture_request')
  async handleRoomPreviewCaptureRequest(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: { frameTimeMs?: number },
  ) {
    const session = this.sessions.get(client.id);
    const frameTimeMs = Number.isFinite(payload?.frameTimeMs) ? Math.max(0, Math.round(payload.frameTimeMs!)) : null;
    if (!session?.roomId || frameTimeMs == null || this.previewCaptures.has(session.roomId)) return;
    const room = await this.cinemaRooms.getRoom(session.roomId);
    const mediaUrl = room?.source.sourceType === 'url' ? room.source.mediaUrl : null;
    if (!room || !mediaUrl) return;
    if (!room.members.some((member) => member.socketId === client.id)) return;
    if (room.preview?.updatedAt && Date.now() - room.preview.updatedAt < 4_500) return;
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(mediaUrl);
      if (!['http:', 'https:'].includes(parsedUrl.protocol)) return;
    } catch {
      return;
    }
    const capture = (async () => {
      console.info('[RoomPreview] server-capture:start', { roomId: session.roomId, socketId: client.id, frameTimeMs, host: parsedUrl.host });
      try {
        const jpeg = await this.captureRemotePreview(mediaUrl, frameTimeMs);
        const dataUrl = `data:image/jpeg;base64,${jpeg.toString('base64')}`;
        if (!jpeg.length || dataUrl.length > 100_000) throw new Error(`invalid JPEG size: ${jpeg.length}`);
        const preview = await this.cinemaRooms.updatePreview(session.roomId!, dataUrl, `server:${client.id}`);
        console.info('[RoomPreview] server-capture:accepted', { roomId: session.roomId, socketId: client.id, frameTimeMs, bytes: jpeg.length, updatedAt: preview?.updatedAt ?? null });
        client.emit('room:preview_result', { accepted: true, publisherSocketId: 'server', frameTimeMs, updatedAt: preview?.updatedAt, source: 'server-capture' });
        if (preview) this.emitRoomsChanged('preview-updated', session.roomId);
      } catch (error) {
        console.warn('[RoomPreview] server-capture:failed', { roomId: session.roomId, socketId: client.id, frameTimeMs, error: error instanceof Error ? error.message : String(error) });
        client.emit('room:preview_result', { accepted: false, reason: 'server-capture-failed', frameTimeMs });
      }
    })().finally(() => this.previewCaptures.delete(session.roomId!));
    this.previewCaptures.set(session.roomId, capture);
    await capture;
  }

  @SubscribeMessage('room:members_request')
  async handleRoomMembersRequest(@ConnectedSocket() client: Socket) {
    const session = this.sessions.get(client.id);
    if (!session?.roomId) return;
    const room = await this.cinemaRooms.pruneMembers(
      session.roomId,
      new Set(this.server.sockets.sockets.keys()),
    );
    if (!room) return;
    console.log('[ConferenceServer] members:requested', { roomId: session.roomId, by: client.id, peers: room.members.map((member) => member.socketId) });
    client.emit('room:members_changed', {
      roomId: session.roomId,
      members: this.publicRoom(room).members,
    });
  }
}
