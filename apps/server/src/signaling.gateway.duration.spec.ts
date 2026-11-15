import { SignalingGateway } from './signaling.gateway';

describe('URL duration discovery notifications', () => {
  function fixture(paused = false) {
    const room: any = {
      roomId: 'duration-room',
      source: { sourceType: 'url', mediaUrl: 'https://example.test/movie.mp4', durationMs: 0, publisherSocketId: 'duration-socket' },
      playback: { positionMs: 123_456, paused, anchorPositionMs: paused ? null : 123_456, anchorStartedAtMs: paused ? null : 1_000, updatedAt: 2_000 },
      members: [{ socketId: 'duration-socket', deviceId: 'duration-device', deviceType: 'tv' }],
      queue: [], currentQueueItemId: null,
    };
    const service = {
      getRoom: jest.fn(async () => structuredClone(room)),
      updateSourceDuration: jest.fn(async (_roomId: string, durationMs: number) => {
        room.source.durationMs = Math.round(durationMs);
        return structuredClone(room);
      }),
      updatePlayback: jest.fn(), applyTransportPlayback: jest.fn(),
    };
    const gateway = new SignalingGateway(service as never, {} as never, {} as never, {} as never);
    (gateway as any).sessions = new Map([['duration-socket', { deviceId: 'duration-device', deviceType: 'tv', roomId: room.roomId }]]);
    // Journal policy is orthogonal to duration publication; no Redis writes in this fixture.
    if ('playbackJournal' in gateway) (gateway as any).playbackJournal = { shouldJournalUrlAdvisory: () => ({ journal: false }) };
    const broadcast = jest.fn();
    const clientBroadcast = jest.fn();
    const client = { id: 'duration-socket', emit: jest.fn(), to: jest.fn(() => ({ emit: clientBroadcast })) };
    gateway.server = { emit: broadcast, to: jest.fn(() => ({ emit: clientBroadcast })), sockets: { sockets: new Map([[client.id, client]]) } } as never;
    const sync = (durationMs?: number, expectedMediaUrl?: string) => gateway.handleMediaSync(client as never, {
      roomId: room.roomId, positionMs: 0, paused: !paused, durationMs, expectedMediaUrl,
    });
    return { room, service, gateway, client, broadcast, clientBroadcast, sync };
  }

  it.each([false, true])('notifies discovery after a real duration change without changing the clock (paused=%s)', async (paused) => {
    const f = fixture(paused);
    const playback = structuredClone(f.room.playback);
    await f.sync(3_600_000);
    expect(f.room.source.durationMs).toBe(3_600_000);
    expect(f.service.updateSourceDuration).toHaveBeenCalledWith(f.room.roomId, 3_600_000, f.room.source.mediaUrl);
    expect(f.broadcast).toHaveBeenCalledTimes(1);
    expect(f.broadcast).toHaveBeenCalledWith('rooms:changed', expect.objectContaining({ reason: 'source-duration', roomId: f.room.roomId }));
    expect(f.room.playback).toEqual(playback);
    expect(f.service.updatePlayback).not.toHaveBeenCalled();
    expect(f.service.applyTransportPlayback).not.toHaveBeenCalled();
    expect(f.clientBroadcast).not.toHaveBeenCalled();
    // Periodic identical sync must not continually refresh every dashboard.
    await f.sync(3_600_000);
    expect(f.broadcast).toHaveBeenCalledTimes(1);
    expect(f.room.playback).toEqual(playback);
  });

  it('does not notify discovery for missing or zero duration', async () => {
    const f = fixture();
    await f.sync();
    await f.sync(0);
    expect(f.service.updateSourceDuration).not.toHaveBeenCalled();
    expect(f.broadcast).not.toHaveBeenCalled();
    expect(f.clientBroadcast).not.toHaveBeenCalled();
    expect(f.service.updatePlayback).not.toHaveBeenCalled();
  });

  it('does not notify discovery if duration persistence failed', async () => {
    const f = fixture();
    f.service.updateSourceDuration.mockResolvedValueOnce(null as never);
    await f.sync(3_600_000);
    expect(f.broadcast).not.toHaveBeenCalled();
    expect(f.clientBroadcast).not.toHaveBeenCalled();
    expect(f.service.updatePlayback).not.toHaveBeenCalled();
  });

  it('rejects a decoder advisory explicitly belonging to the previous URL', async () => {
    const f = fixture();
    const playback = structuredClone(f.room.playback);
    await f.sync(3_600_000, 'https://example.test/previous.mp4');
    expect(f.service.updateSourceDuration).not.toHaveBeenCalled();
    expect(f.broadcast).not.toHaveBeenCalled();
    expect(f.room.playback).toEqual(playback);
  });

  it('does not publish duration when the atomic update returns a different source', async () => {
    const f = fixture();
    f.service.updateSourceDuration.mockImplementationOnce(async () => {
      f.room.source = { ...f.room.source, mediaUrl: 'https://example.test/next.mp4', durationMs: 90_000 };
      return structuredClone(f.room);
    });
    const playback = structuredClone(f.room.playback);
    await f.sync(3_600_000);
    expect(f.broadcast).not.toHaveBeenCalled();
    expect(f.clientBroadcast).not.toHaveBeenCalled();
    expect(f.room.source.durationMs).toBe(90_000);
    expect(f.room.playback).toEqual(playback);
  });

  it('does not treat a delayed URL advisory as authoritative file playback after a source-kind change', async () => {
    const f = fixture();
    const oldUrl = f.room.source.mediaUrl;
    f.room.source = { sourceType: 'webrtc_file', publisherSocketId: f.client.id };
    const playback = structuredClone(f.room.playback);
    await f.sync(3_600_000, oldUrl);
    expect(f.service.updateSourceDuration).not.toHaveBeenCalled();
    expect(f.service.updatePlayback).not.toHaveBeenCalled();
    expect(f.broadcast).not.toHaveBeenCalled();
    expect(f.clientBroadcast).not.toHaveBeenCalled();
    expect(f.room.playback).toEqual(playback);
  });
});
