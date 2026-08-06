import { createClient } from 'redis';

if (process.env.REVIEW_SEED_CONFIRM !== 'YES') throw new Error('Set REVIEW_SEED_CONFIRM=YES to remove review fixtures');
const target = process.env.REVIEW_SEED_TARGET_USER_ID?.trim();
const demo = process.env.REVIEW_SEED_DEMO_USER_ID?.trim();
const room = process.env.REVIEW_SEED_ROOM_ID?.trim();
const invite = process.env.REVIEW_SEED_INVITE_TOKEN?.trim();
if (!target || !demo || !room || !invite) throw new Error('All REVIEW_SEED_* identifiers printed by the seed command are required');
const redis = createClient({ url: process.env.REDIS_URL ?? 'redis://localhost:6379' });
await redis.connect();
try {
  await redis.multi()
    .sRem(`cinema:v1:user:${target}:friends`, demo)
    .sRem(`cinema:v1:user:${target}:followers`, demo)
    .zRem(`cinema:v1:user:${target}:visitors`, demo)
    .zRem(`cinema:v1:user:${target}:visited`, demo)
    .del(`cinema:v1:user:${demo}`, `cinema:v1:user:${demo}:friends`, `cinema:v1:user:${demo}:following`, `cinema:v1:room:${room}`, `cinema:v1:invite:${invite}`)
    .exec();
  console.log(JSON.stringify({ ok: true, targetUserId: target, demoUserId: demo, roomId: room }));
} finally { await redis.quit(); }
