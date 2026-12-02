import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import request from 'supertest';
import { CinemaRoomService } from './cinema-room.service';
import { PreparedRenditionController } from './prepared-rendition.controller';
import { RedisService } from './redis.service';
import { SessionService } from './session.service';
import { SignalingGateway } from './signaling.gateway';

const roomId = 'aBcD12_-';
const mediaUrl = 'https://cdn.example/source.mp4';
const packageId = 'local-fixture';
const base = `/api/prepared-renditions/${roomId}/${packageId}/1`;
const jsonEnv = 'WATCH_TRUSTED_PREPARED_RENDITIONS_JSON';
const rootEnv = 'WATCH_TRUSTED_PREPARED_RENDITIONS_ROOT';
const generatedBytes = Buffer.from('abcdefghij');
const fixtureMember = { socketId: 'joined-socket', userId: 'member', deviceId: 'bounded-device' };

describe('prepared rendition private HTTP route', () => {
  const former = [process.env[jsonEnv], process.env[rootEnv]];
  const state = new Map<string, string>();
  const room = { source: { sourceType: 'url', mediaUrl }, members: [fixtureMember] };
  const active = jest.fn(() => true);
  let app: INestApplication;
  let tempRoot: string;
  let packagePath: string;
  let credential: string;

  async function start() {
    const module = await Test.createTestingModule({
      controllers: [PreparedRenditionController],
      providers: [
        SessionService,
        { provide: RedisService, useValue: { getClient: () => ({
          get: async (key: string) => state.get(key) ?? null,
          set: async (key: string, value: string) => { state.set(key, value); },
          sAdd: async () => {},
        }) } },
        { provide: CinemaRoomService, useValue: { getRoom: async (id: string) => id === roomId ? room : null } },
        { provide: SignalingGateway, useValue: { hasActiveAuthorizedMembership: active } },
      ],
    }).compile();
    app = module.createNestApplication();
    await app.listen(0, '127.0.0.1');
    credential = await app.get(SessionService).create('member', 'bounded-device');
  }

  beforeEach(async () => {
    state.clear();
    active.mockReset().mockReturnValue(true);
    room.source.mediaUrl = mediaUrl;
    tempRoot = await mkdtemp(path.join(tmpdir(), 'watch-rendition-serve-'));
    packagePath = path.join(tempRoot, packageId, '1');
    await mkdir(packagePath, { recursive: true });
    await Promise.all([
      writeFile(path.join(packagePath, 'manifest.json'), JSON.stringify({
        segment_count: 1, profile: 'watch-h264-1280k-aac96-fmp4-2s',
      })),
      writeFile(path.join(packagePath, 'index.m3u8'), '#EXTM3U\n'),
      writeFile(path.join(packagePath, 'seg_00000.m4s'), generatedBytes),
    ]);
    process.env[jsonEnv] = JSON.stringify({
      byMediaUrlSha256: { [createHash('sha256').update(mediaUrl).digest('hex')]: { packageId, version: 1 } },
    });
    process.env[rootEnv] = tempRoot;
  });

  afterEach(async () => {
    await app?.close();
    await rm(tempRoot, { recursive: true, force: true });
    for (const [index, key] of [jsonEnv, rootEnv].entries()) {
      const previous = former[index];
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    }
  });

  it('authorizes cookie and bearer, verifies exact bytes and stable content ETag', async () => {
    await start();
    const http = request(app.getHttpServer());
    const first = await http.get(`${base}/seg_00000.m4s`)
      .set('Cookie', `watch_sid=${credential}`).set('Range', 'bytes=0-3')
      .expect(206).expect('Content-Range', 'bytes 0-3/10').expect('Content-Length', '4')
      .expect('Cache-Control', 'private, no-store');
    expect(first.body).toEqual(generatedBytes.subarray(0, 4));
    const etag = `"${createHash('sha256').update(generatedBytes).digest('hex')}"`;
    expect(first.headers.etag).toBe(etag);
    const second = await http.get(`${base}/seg_00000.m4s`)
      .set('Authorization', `Bearer ${credential}`).set('Range', 'bytes=4-9').set('If-Range', etag)
      .expect(206).expect('ETag', etag);
    expect(second.body).toEqual(generatedBytes.subarray(4));
    expect(active).toHaveBeenCalledWith(roomId, fixtureMember);
    await http.get(`${base}/seg_00000.m4s`)
      .set('Authorization', `Bearer ${credential}`).set('Range', 'bytes=0-3').set('If-Range', '"changed"')
      .expect(200).expect('Content-Length', '10');
    await http.get(`${base}/seg_00000.m4s`)
      .set('Authorization', `Bearer ${credential}`).set('Range', 'bytes=10-11')
      .expect(416).expect('Content-Range', 'bytes */10');
  });

  it('denies guest, revoked or stale membership, unrelated packages, and internal files', async () => {
    await start();
    const http = request(app.getHttpServer());
    const auth = `Bearer ${credential}`;
    await http.get(`${base}/index.m3u8`).expect(401);
    active.mockReturnValue(false);
    await http.get(`${base}/index.m3u8`).set('Authorization', auth).expect(404);
    active.mockReturnValue(true);
    const wrongDevice = await app.get(SessionService).create('member', 'different-device');
    await http.get(`${base}/index.m3u8`).set('Authorization', `Bearer ${wrongDevice}`).expect(404);
    await http.get(`${base}/manifest.json`).set('Authorization', auth).expect(404);
    await symlink(path.join(packagePath, 'manifest.json'), path.join(packagePath, 'init.mp4'));
    await http.get(`${base}/init.mp4`).set('Authorization', auth).expect(404);
    room.source.mediaUrl = 'https://cdn.example/replaced.mp4';
    await http.get(`${base}/index.m3u8`).set('Authorization', auth).expect(404);
    room.source.mediaUrl = mediaUrl;
    state.clear();
    await http.get(`${base}/index.m3u8`).set('Authorization', auth).expect(401);
  });

  it('does not reuse a cached validator for different bytes of the same length', async () => {
    await start();
    const http = request(app.getHttpServer());
    const target = `${base}/seg_00000.m4s`;
    const auth = `Bearer ${credential}`;
    const first = await http.get(target).set('Authorization', auth).expect(200);
    await writeFile(path.join(packagePath, 'seg_00000.m4s'), '1234567890');
    const second = await http.get(target).set('Authorization', auth)
      .set('If-Range', first.headers.etag).set('Range', 'bytes=0-3').expect(200);
    expect(second.headers.etag).not.toBe(first.headers.etag);
    expect(second.body).toEqual(Buffer.from('1234567890'));
  });

  it.each([
    ['watch-h264-960k-aac96-fmp4-2s', 206],
    ['watch-h264-720k-aac96-fmp4-2s', 206],
    ['unregistered-local-encode', 404],
  ])('only serves approved profile %s', async (profile, status) => {
    await writeFile(path.join(packagePath, 'manifest.json'), JSON.stringify({
      segment_count: 1, profile,
    }));
    await start();
    const http = request(app.getHttpServer());
    const target = `${base}/seg_00000.m4s`;
    await http.get(target).set('Range', 'bytes=0-3').expect(401);
    await http.get(target).set('Authorization', `Bearer ${credential}`)
      .set('Range', 'bytes=0-3').expect(status);
  });

  it('keeps the route closed when the feature is disabled', async () => {
    delete process.env[jsonEnv];
    delete process.env[rootEnv];
    await start();
    await request(app.getHttpServer()).get(`${base}/index.m3u8`)
      .set('Authorization', `Bearer ${credential}`).expect(404);
  });
});
