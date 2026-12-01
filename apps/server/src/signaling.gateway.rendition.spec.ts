import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { SignalingGateway } from './signaling.gateway';
import {
  parseTrustedPreparedRenditionConfig,
  TRUSTED_PREPARED_RENDITIONS_ENV,
  TRUSTED_PREPARED_RENDITIONS_ROOT_ENV,
} from './prepared-rendition';

describe('trusted prepared rendition gateway boundary', () => {
  const mediaUrl = 'https://cdn.test/canonical.mp4?sig=KEEP_CANONICAL';
  const sha = createHash('sha256').update(mediaUrl, 'utf8').digest('hex');
  const configJson = JSON.stringify({
    byMediaUrlSha256: {
      [sha]: { packageId: 'pkg_boundary', version: 2 },
    },
  });
  const roomId = 'Ab12_-Cd';
  const expectedPlayback = `/api/prepared-renditions/${roomId}/pkg_boundary/2/index.m3u8`;

  const previousJson = process.env[TRUSTED_PREPARED_RENDITIONS_ENV];
  const previousRoot = process.env[TRUSTED_PREPARED_RENDITIONS_ROOT_ENV];
  let packagesRoot: string;

  afterEach(() => {
    if (packagesRoot) rmSync(packagesRoot, { recursive: true, force: true });
    if (previousJson === undefined) delete process.env[TRUSTED_PREPARED_RENDITIONS_ENV];
    else process.env[TRUSTED_PREPARED_RENDITIONS_ENV] = previousJson;
    if (previousRoot === undefined) delete process.env[TRUSTED_PREPARED_RENDITIONS_ROOT_ENV];
    else process.env[TRUSTED_PREPARED_RENDITIONS_ROOT_ENV] = previousRoot;
  });

  function setup(enabled: boolean, signedIn = true) {
    packagesRoot = mkdtempSync(path.join(tmpdir(), 'watch-prepared-gw-'));
    if (enabled) {
      process.env[TRUSTED_PREPARED_RENDITIONS_ENV] = configJson;
      process.env[TRUSTED_PREPARED_RENDITIONS_ROOT_ENV] = packagesRoot;
    } else {
      delete process.env[TRUSTED_PREPARED_RENDITIONS_ENV];
      delete process.env[TRUSTED_PREPARED_RENDITIONS_ROOT_ENV];
    }

    const liveSocketId = 'live-socket';
    const client = {
      id: liveSocketId,
      emit: jest.fn(),
      join: jest.fn(),
      to: jest.fn(() => ({ emit: jest.fn() })),
      rooms: new Set([roomId]),
    };
    const room: any = {
      roomId,
      persistent: false,
      source: {
        sourceType: 'url',
        mediaUrl,
        durationMs: 3_600_000,
        publisherSocketId: liveSocketId,
      },
      playback: {
        positionMs: 12_000,
        paused: true,
        anchorPositionMs: null,
        anchorStartedAtMs: null,
        updatedAt: 1,
      },
      queue: [{ id: 'item-1', sourceType: 'url', mediaUrl, title: 'Canonical' }],
      currentQueueItemId: 'item-1',
      members: [{ deviceId: 'dev-1', socketId: liveSocketId, deviceType: 'desktop', joinedAt: 1, userId: signedIn ? 'user-1' : undefined }],
      ownerShareId: 'owner-share',
      ownerDisplayName: 'Owner',
    };

    const service = {
      getRoom: jest.fn(async () => structuredClone(room)),
      getRoomIdByInvite: jest.fn(async () => roomId),
      getOrCreateRoomInviteToken: jest.fn(async () => 'invite'),
      issueInvite: jest.fn(async () => 'invite'),
      pruneMembers: jest.fn(),
      roleFor: jest.fn(() => 'owner'),
      upsertDevice: jest.fn(),
      addMember: jest.fn(async (_id: string, member: any) => {
        room.members = [...room.members.filter((m: any) => m.socketId !== member.socketId), {
          ...member,
          joinedAt: Date.now(),
        }];
        return structuredClone(room);
      }),
      updateSource: jest.fn(async (_id: string, patch: any) => {
        room.source = { ...room.source, ...patch };
        return structuredClone(room);
      }),
      updatePlayback: jest.fn(async (_id: string, patch: any) => {
        room.playback = {
          ...room.playback,
          ...patch,
          updatedAt: Date.now(),
        };
        return structuredClone(room);
      }),
    };

    const gateway = new SignalingGateway(
      service as never,
      { resolveSocketAuthorization: jest.fn(async () => null) } as never,
      {
        getUser: jest.fn(async (id: string) => signedIn ? { id } : null),
        recordRoomVisit: jest.fn(),
        recordWatchHistory: jest.fn(),
      } as never,
      { getClient: () => ({ get: jest.fn(), set: jest.fn() }) } as never,
    );
    (gateway as any).sessions = new Map([
      [liveSocketId, { deviceId: 'dev-1', deviceType: 'desktop', roomId, userId: signedIn ? 'user-1' : undefined }],
    ]);
    const roomBroadcast = jest.fn();
    const namespaceEmit = jest.fn();
    const guestBroadcast = jest.fn();
    gateway.server = {
      emit: namespaceEmit,
      to: jest.fn(() => ({ emit: roomBroadcast, except: () => ({ emit: guestBroadcast }) })),
      sockets: {
        sockets: new Map([[liveSocketId, client]]),
        adapter: { rooms: new Map([[roomId, new Set([liveSocketId])]]) },
      },
    } as never;

    return { gateway, client, room, service, roomBroadcast, namespaceEmit, guestBroadcast, roomId, liveSocketId };
  }

  it('defaults disabled: room:joined and media:state_changed keep canonical-only source', async () => {
    const f = setup(false);
    await f.gateway.handleRoomJoinByInvite(f.client as never, {
      deviceId: 'dev-1',
      deviceType: 'desktop',
      inviteToken: 'invite',
    });
    expect(f.client.emit).toHaveBeenCalledWith(
      'room:joined',
      expect.objectContaining({
        room: expect.objectContaining({
          source: expect.objectContaining({
            sourceType: 'url',
            mediaUrl,
            durationMs: 3_600_000,
            publisherSocketId: 'live-socket',
          }),
        }),
      }),
    );
    const joined = f.client.emit.mock.calls.find((call) => call[0] === 'room:joined')?.[1];
    expect(joined.room.source.playbackMediaUrl).toBeUndefined();
    expect(joined.room.source.renditionRevision).toBeUndefined();

    await f.gateway.handleMediaSeek(f.client as never, { roomId: f.roomId, toMs: 0 });
    expect(f.roomBroadcast).toHaveBeenCalledWith(
      'media:state_changed',
      expect.objectContaining({
        source: expect.objectContaining({ mediaUrl }),
      }),
    );
    const changed = f.roomBroadcast.mock.calls.find((call) => call[0] === 'media:state_changed')?.[1];
    expect(changed.source.playbackMediaUrl).toBeUndefined();
    expect(f.room.source).toEqual(expect.objectContaining({ mediaUrl }));
    expect((f.room.source as any).playbackMediaUrl).toBeUndefined();
  });

  it('authorized room:joined and media:state_changed project relative playback URL + revision', async () => {
    const f = setup(true);
    expect(parseTrustedPreparedRenditionConfig(configJson)?.byMediaUrlSha256.get(sha)).toEqual({
      packageId: 'pkg_boundary',
      version: 2,
    });

    await f.gateway.handleRoomJoinByInvite(f.client as never, {
      deviceId: 'dev-1',
      deviceType: 'desktop',
      inviteToken: 'invite',
    });
    const joined = f.client.emit.mock.calls.find((call) => call[0] === 'room:joined')?.[1];
    expect(joined.room.source).toEqual(expect.objectContaining({
      sourceType: 'url',
      mediaUrl,
      durationMs: 3_600_000,
      publisherSocketId: 'live-socket',
      playbackMediaUrl: expectedPlayback,
      renditionRevision: 2,
    }));

    await f.gateway.handleMediaSeek(f.client as never, { roomId: f.roomId, toMs: 0 });
    const changed = f.roomBroadcast.mock.calls.find((call) => call[0] === 'media:state_changed')?.[1];
    expect(changed.source).toEqual(expect.objectContaining({
      mediaUrl,
      playbackMediaUrl: expectedPlayback,
      renditionRevision: 2,
    }));
    expect(f.guestBroadcast).toHaveBeenCalledWith('media:state_changed',
      expect.objectContaining({ source: f.room.source }));


    // Canonical stored room source stays identity-only.
    expect(f.room.source).toEqual({
      sourceType: 'url',
      mediaUrl,
      durationMs: 3_600_000,
      publisherSocketId: 'live-socket',
    });
    expect(f.namespaceEmit).toHaveBeenCalledWith(
      'rooms:changed',
      expect.objectContaining({ roomId: f.roomId }),
    );
    for (const call of f.namespaceEmit.mock.calls) {
      expect(JSON.stringify(call[1])).not.toContain('playbackMediaUrl');
      expect(JSON.stringify(call[1])).not.toContain('renditionRevision');
      expect(JSON.stringify(call[1])).not.toContain(expectedPlayback);
    }
  });

  it('queue/source media:state_changed preserves all raw source fields when projecting', async () => {
    const f = setup(true);
    const before = structuredClone(f.room.source);
    await f.service.updateSource(f.roomId, {
      sourceType: 'url',
      mediaUrl,
      durationMs: 3_600_000,
      publisherSocketId: 'live-socket',
    });
    // Drive emitQueueChanged via media:load path.
    await f.gateway.handleMediaLoad(f.client as never, {
      roomId: f.roomId,
      sourceType: 'url',
      mediaUrl,
      durationMs: 3_600_000,
    });
    const changed = f.roomBroadcast.mock.calls.find((call) => call[0] === 'media:state_changed')?.[1];
    expect(changed.source.sourceType).toBe(before.sourceType);
    expect(changed.source.mediaUrl).toBe(before.mediaUrl);
    expect(changed.source.durationMs).toBe(before.durationMs);
    expect(changed.source.publisherSocketId).toBe('live-socket');
    expect(changed.source.playbackMediaUrl).toBe(expectedPlayback);
    expect(changed.source.renditionRevision).toBe(2);
    expect(f.room.source).toEqual(expect.objectContaining({ mediaUrl }));
    expect((f.room.source as any).playbackMediaUrl).toBeUndefined();
  });

  it('exposes active membership for the same user and bound device', () => {
    const f = setup(true);
    expect(f.gateway.hasActiveAuthorizedMembership(f.roomId, {
      socketId: f.liveSocketId,
      userId: 'user-1',
      deviceId: 'dev-1',
    })).toBe(true);
    expect(f.gateway.hasActiveAuthorizedMembership(f.roomId, {
      socketId: f.liveSocketId,
      userId: 'user-1',
      deviceId: 'other-dev',
    })).toBe(false);
    expect(f.gateway.hasActiveAuthorizedMembership(f.roomId, {
      socketId: f.liveSocketId,
      userId: 'other-user',
    })).toBe(false);
    expect(f.gateway.hasActiveAuthorizedMembership('otherRm1', {
      userId: 'user-1',
      deviceId: 'dev-1',
    })).toBe(false);
  });

  it('omits the descriptor on an anonymous invite join', async () => {
    const f = setup(true, false);
    await f.gateway.handleRoomJoinByInvite(f.client as never, {
      deviceId: 'dev-1', deviceType: 'desktop', inviteToken: 'invite',
    });
    const joined = f.client.emit.mock.calls.find(call => call[0] === 'room:joined')?.[1];
    expect(joined.room.source).toEqual(f.room.source);
  });

});
