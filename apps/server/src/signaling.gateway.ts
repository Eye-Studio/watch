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
  DeviceType,
  SourceType,
} from './cinema-room.service';

interface SignalPayload {
  to: string;
  data: unknown;
}

interface DeviceRegisterPayload {
  deviceId: string;
  deviceType: DeviceType;
  userName?: string;
}

interface RoomCreatePayload {
  deviceId: string;
  deviceType: DeviceType;
  userName?: string;
  sourceType: SourceType;
  mediaUrl?: string;
}

interface RoomJoinByInvitePayload {
  deviceId: string;
  deviceType: DeviceType;
  userName?: string;
  inviteToken: string;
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
}

interface SocketSession {
  deviceId: string;
  deviceType: DeviceType;
  userName?: string;
  roomId?: string;
}

@WebSocketGateway({
  cors: {
    origin: '*',
  },
})
export class SignalingGateway {
  @WebSocketServer()
  server: Server;

  constructor(private readonly cinemaRooms: CinemaRoomService) {}

  private sessions = new Map<string, SocketSession>();

  private appLinkBase =
    process.env.APP_LINK_BASE ?? 'https://watch.example.com';

  private emitError(client: Socket, code: string, message: string) {
    client.emit('error', { code, message });
  }

  private getPlaybackCapabilities(sourceType: SourceType) {
    if (sourceType === 'webrtc_camera') {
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

  private parseRoomSource(sourceType: SourceType, mediaUrl?: string) {
    if (sourceType === 'url' && !mediaUrl) {
      return null;
    }

    return {
      sourceType,
      mediaUrl,
    };
  }

  async handleDisconnect(client: Socket) {
    const session = this.sessions.get(client.id);
    if (!session) return;

    await this.cinemaRooms.upsertDevice(session.deviceId, {
      deviceType: session.deviceType,
      state: 'offline',
      roomId: null,
      socketId: '',
    });

    if (session.roomId) {
      const room = await this.cinemaRooms.removeMemberBySocket(
        session.roomId,
        client.id,
      );
      if (room) {
        this.server.to(session.roomId).emit('room:user_left', {
          roomId: session.roomId,
          deviceId: session.deviceId,
          socketId: client.id,
        });
      }
    }

    this.sessions.delete(client.id);
  }

  @SubscribeMessage('device:register')
  async handleDeviceRegister(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: DeviceRegisterPayload,
  ) {
    const { deviceId, deviceType, userName } = payload;

    this.sessions.set(client.id, { deviceId, deviceType, userName });
    await this.cinemaRooms.upsertDevice(deviceId, {
      deviceType,
      state: 'idle',
      roomId: null,
      socketId: client.id,
    });

    client.emit('device:registered', {
      deviceId,
      deviceType,
      canScanQr: true,
      canRenderQr: true,
    });
  }

  @SubscribeMessage('room:create')
  async handleRoomCreate(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: RoomCreatePayload,
  ) {
    const { deviceId, deviceType, userName, sourceType, mediaUrl } = payload;
    const source = this.parseRoomSource(sourceType, mediaUrl);
    if (!source) {
      this.emitError(
        client,
        'INVALID_SOURCE',
        'mediaUrl is required for url source',
      );
      return;
    }

    const { room, inviteToken } = await this.cinemaRooms.createRoom({
      sourceType: source.sourceType,
      mediaUrl: source.mediaUrl,
      publisherSocketId: client.id,
    });

    const updatedRoom = await this.cinemaRooms.addMember(room.roomId, {
      deviceId,
      socketId: client.id,
      deviceType,
      userName,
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
    });
    await this.cinemaRooms.upsertDevice(deviceId, {
      deviceType,
      state: 'in_room',
      roomId: room.roomId,
      socketId: client.id,
    });

    await client.join(room.roomId);

    const inviteLink = `${this.appLinkBase}/join?token=${inviteToken}`;
    client.emit('room:created', {
      roomId: room.roomId,
      inviteToken,
      inviteLink,
    });

    client.emit('room:joined', {
      room: updatedRoom,
      capabilities: this.getPlaybackCapabilities(updatedRoom.source.sourceType),
    });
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

    const updatedRoom = await this.cinemaRooms.addMember(roomId, {
      deviceId,
      socketId: client.id,
      deviceType,
      userName,
    });
    if (!updatedRoom) {
      this.emitError(client, 'ROOM_NOT_FOUND', 'Room not found');
      return;
    }

    this.sessions.set(client.id, { deviceId, deviceType, userName, roomId });
    await this.cinemaRooms.upsertDevice(deviceId, {
      deviceType,
      state: 'in_room',
      roomId,
      socketId: client.id,
    });

    await client.join(roomId);
    client.emit('room:joined', {
      room: updatedRoom,
      capabilities: this.getPlaybackCapabilities(updatedRoom.source.sourceType),
    });

    client.to(roomId).emit('room:user_joined', {
      roomId,
      deviceId,
      socketId: client.id,
      deviceType,
      userName,
    });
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

    const room = await this.cinemaRooms.addMember(roomId, {
      deviceId: claimedWaiter.deviceId,
      socketId: claimedWaiter.socketId,
      deviceType: claimedWaiter.deviceType,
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
      });

      waiterSocket.emit('waiter:claimed', {
        roomId,
        byDeviceId: claimer.deviceId,
      });
      waiterSocket.emit('room:joined', {
        room,
        capabilities: this.getPlaybackCapabilities(room.source.sourceType),
      });
    }

    this.server.to(roomId).emit('room:user_joined', {
      roomId,
      deviceId: claimedWaiter.deviceId,
      socketId: claimedWaiter.socketId,
      deviceType: claimedWaiter.deviceType,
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

    const isMember = await this.cinemaRooms.isMember(
      payload.roomId,
      session.deviceId,
    );
    if (!isMember) {
      this.emitError(client, 'FORBIDDEN', 'Only room members can load media');
      return;
    }

    const source = this.parseRoomSource(payload.sourceType, payload.mediaUrl);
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
      publisherSocketId: client.id,
    });
    if (!room) {
      this.emitError(client, 'ROOM_NOT_FOUND', 'Room not found');
      return;
    }

    this.server.to(payload.roomId).emit('media:state_changed', {
      roomId: payload.roomId,
      source: room.source,
      playback: room.playback,
      capabilities: this.getPlaybackCapabilities(room.source.sourceType),
      byDeviceId: session.deviceId,
    });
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
    const updatedRoom = await this.cinemaRooms.updatePlayback(payload.roomId, {
      positionMs: nextPosition,
      paused: action === 'pause',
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

    const isMember = await this.cinemaRooms.isMember(
      payload.roomId,
      session.deviceId,
    );
    if (!isMember) return;

    const room = await this.cinemaRooms.updatePlayback(payload.roomId, {
      positionMs: payload.positionMs,
      paused: payload.paused,
    });
    if (!room) return;

    client.to(payload.roomId).emit('media:state_changed', {
      roomId: payload.roomId,
      action: 'sync',
      source: room.source,
      playback: room.playback,
      capabilities: this.getPlaybackCapabilities(room.source.sourceType),
      byDeviceId: session.deviceId,
    });
  }

  @SubscribeMessage('signal')
  handleSignal(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: SignalPayload,
  ) {
    const { to, data } = payload;

    // тупо пересылаем сообщение адресату
    this.server.to(to).emit('signal', {
      from: client.id,
      data,
    });
  }
}
