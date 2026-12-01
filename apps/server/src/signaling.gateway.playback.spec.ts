import { SignalingGateway } from './signaling.gateway';

describe('playback transport pause preservation', () => {
  function setup(overrides: {
    paused?: boolean;
    positionMs?: number;
  } = {}) {
    const positionMs = overrides.positionMs ?? 50_000;
    const paused = overrides.paused ?? true;
    const roomId = 'room-play';
    const liveSocketId = 'live-socket';
    const client = {
      id: liveSocketId,
      emit: jest.fn(),
      to: jest.fn(() => ({ emit: jest.fn() })),
    };
    const room: any = {
      roomId,
      persistent: false,
      source: {
        sourceType: 'url',
        mediaUrl: 'https://cdn.test/movie.mp4',
        durationMs: 3_600_000,
      },
      playback: {
        positionMs,
        paused,
        anchorPositionMs: paused ? null : positionMs,
        anchorStartedAtMs: paused ? null : Date.now() - 1_000,
        updatedAt: 1,
      },
      queue: [{ id: 'item-1', sourceType: 'url', mediaUrl: 'https://cdn.test/movie.mp4' }],
      currentQueueItemId: 'item-1',
      members: [{ deviceId: 'shared-device', socketId: liveSocketId, deviceType: 'desktop', joinedAt: 1 }],
    };

    const service = {
      getRoom: jest.fn(async () => structuredClone(room)),
      updatePlayback: jest.fn(async (_id: string, patch: Record<string, unknown>) => {
        room.playback = { ...room.playback, ...patch, updatedAt: Date.now() };
        return structuredClone(room);
      }),
      updateSourceDuration: jest.fn(async () => structuredClone(room)),
    };

    const roomBroadcast = jest.fn();
    const gateway = new SignalingGateway(
      service as never,
      { resolveSocketAuthorization: jest.fn(async () => null) } as never,
      { recordWatchHistory: jest.fn() } as never,
      { getClient: () => ({ get: jest.fn(), set: jest.fn() }) } as never,
    );
    (gateway as any).sessions = new Map([
      [liveSocketId, { deviceId: 'shared-device', deviceType: 'desktop', roomId }],
    ]);
    gateway.server = {
      emit: jest.fn(),
      to: jest.fn(() => ({ emit: roomBroadcast })),
      sockets: { sockets: new Map([[liveSocketId, client]]) },
    } as never;

    return { gateway, client, room, service, roomBroadcast, roomId };
  }

  it('paused seek remains paused (seed-paused-at / warm-load gate)', async () => {
    // Mirrors full-prepared-v2-browser.mjs seed-paused-at: pause, then seek to
    // 578s while paused; room must stay paused so warm load can fill ahead.
    const f = setup({ positionMs: 3_785, paused: true });

    await f.gateway.handleMediaSeek(f.client as never, {
      roomId: f.roomId,
      toMs: 578_036,
    });

    expect(f.service.updatePlayback).toHaveBeenCalledWith(
      f.roomId,
      expect.objectContaining({
        positionMs: 578_036,
        paused: true,
        anchorStartedAtMs: null,
        anchorPositionMs: null,
      }),
    );
    expect(f.room.playback).toEqual(
      expect.objectContaining({
        positionMs: 578_036,
        paused: true,
        anchorStartedAtMs: null,
        anchorPositionMs: null,
      }),
    );
    expect(f.roomBroadcast).toHaveBeenCalledWith(
      'media:state_changed',
      expect.objectContaining({
        action: 'seek',
        playback: expect.objectContaining({ positionMs: 578_036, paused: true }),
      }),
    );
  });

  it('playing seek stays playing with a fresh live anchor', async () => {
    const f = setup({ positionMs: 50_000, paused: false });

    await f.gateway.handleMediaSeek(f.client as never, {
      roomId: f.roomId,
      toMs: 12_000,
    });

    expect(f.service.updatePlayback).toHaveBeenCalledWith(
      f.roomId,
      expect.objectContaining({
        positionMs: 12_000,
        paused: false,
        anchorPositionMs: 12_000,
      }),
    );
    expect(f.room.playback.paused).toBe(false);
    expect(f.room.playback.anchorPositionMs).toBe(12_000);
    expect(typeof f.room.playback.anchorStartedAtMs).toBe('number');
  });

  it('URL sync:state at position 0 while paused seek target leaves anchors/paused untouched', async () => {
    const f = setup({ positionMs: 578_036, paused: true });
    const before = structuredClone(f.room.playback);

    await f.gateway.handleMediaSync(f.client as never, {
      roomId: f.roomId,
      positionMs: 0,
      paused: false,
      durationMs: 3_600_000,
    });

    expect(f.service.updatePlayback).not.toHaveBeenCalled();
    expect(f.service.updateSourceDuration).toHaveBeenCalledWith(f.roomId, 3_600_000);
    expect(f.roomBroadcast).not.toHaveBeenCalled();
    expect(f.room.playback.positionMs).toBe(before.positionMs);
    expect(f.room.playback.paused).toBe(true);
    expect(f.room.playback.anchorPositionMs).toBe(before.anchorPositionMs);
  });
});
