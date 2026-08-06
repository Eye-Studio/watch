import { createClient } from 'redis';
import { randomBytes, randomUUID } from 'node:crypto';

if (process.env.REVIEW_SEED_CONFIRM !== 'YES') throw new Error('Set REVIEW_SEED_CONFIRM=YES to seed review fixtures');
const targetUserId = process.env.REVIEW_SEED_TARGET_USER_ID?.trim();
const mediaUrl = process.env.REVIEW_SEED_MEDIA_URL?.trim();
if (!targetUserId || !mediaUrl) throw new Error('REVIEW_SEED_TARGET_USER_ID and REVIEW_SEED_MEDIA_URL are required');
const redis = createClient({ url: process.env.REDIS_URL ?? 'redis://localhost:6379' });
await redis.connect();
try {
  const targetRaw = await redis.get(`cinema:v1:user:${targetUserId}`);
  if (!targetRaw) throw new Error('Target user does not exist; sign in through a real provider first');
  const demoUserId = randomUUID();
  const demoShareId = randomBytes(12).toString('base64url');
  const now = Date.now();
  const demo = { id: demoUserId, shareId: demoShareId, displayName: 'Watch Review Friend', email: null, avatarUrl: null, createdAt: now };
  const roomId = randomBytes(6).toString('base64url');
  const inviteToken = randomBytes(24).toString('base64url');
  const queueItemId = randomBytes(6).toString('base64url');
  const room = {
    roomId, inviteToken, persistent: false, createdAt: now, updatedAt: now,
    ownerUserId: demoUserId, ownerShareId: demoShareId, ownerDisplayName: demo.displayName,
    adminUserIds: [], queue: [{ id: queueItemId, sourceType: 'url', mediaUrl, title: 'Licensed review sample', addedAt: now, addedByUserId: demoUserId }],
    currentQueueItemId: queueItemId, source: { sourceType: 'url', mediaUrl },
    playback: { positionMs: 0, paused: true, anchorStartedAtMs: null, anchorPositionMs: null, updatedAt: now },
    members: [], everOccupied: false,
  };
  await redis.multi()
    .set(`cinema:v1:user:${demoUserId}`, JSON.stringify(demo), { EX: 48 * 60 * 60 })
    .set(`cinema:v1:share:${demoShareId}`, demoUserId, { EX: 48 * 60 * 60 })
    .sAdd(`cinema:v1:user:${targetUserId}:friends`, demoUserId)
    .sAdd(`cinema:v1:user:${demoUserId}:friends`, targetUserId)
    .sAdd(`cinema:v1:user:${targetUserId}:followers`, demoUserId)
    .sAdd(`cinema:v1:user:${demoUserId}:following`, targetUserId)
    .zAdd(`cinema:v1:user:${targetUserId}:visitors`, [{ score: now, value: demoUserId }])
    .zAdd(`cinema:v1:user:${targetUserId}:visited`, [{ score: now, value: demoUserId }])
    .set(`cinema:v1:room:${roomId}`, JSON.stringify(room), { EX: 48 * 60 * 60 })
    .set(`cinema:v1:invite:${inviteToken}`, roomId, { EX: 48 * 60 * 60 })
    .exec();
  console.log(JSON.stringify({ targetUserId, demoUserId, roomId, inviteToken, expiresInHours: 48, cleanup: `REVIEW_SEED_CONFIRM=YES REVIEW_SEED_TARGET_USER_ID=${targetUserId} REVIEW_SEED_DEMO_USER_ID=${demoUserId} REVIEW_SEED_ROOM_ID=${roomId} REVIEW_SEED_INVITE_TOKEN=${inviteToken} node scripts/cleanup-review-data.mjs` }));
} finally {
  await redis.quit();
}
