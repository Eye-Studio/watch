import { Injectable } from '@nestjs/common';
import { RedisService } from './redis.service';
import { PushNotificationService } from './push-notification.service';
import type { CinemaRoom } from './cinema-room.service';

@Injectable()
export class RoomLifecycleNotificationService {
  constructor(private readonly redis: RedisService, private readonly push: PushNotificationService) {}

  private notificationId(roomId: string, actorUserId: string) { return `room:${roomId}:${actorUserId}`; }
  private recipientKey(roomId: string, actorUserId: string) { return `cinema:v1:room-notification:${roomId}:${actorUserId}:recipients`; }
  private actorRoomsKey(actorUserId: string) { return `cinema:v1:room-notifications:actor:${actorUserId}`; }
  private roomActorsKey(roomId: string) { return `cinema:v1:room-notifications:room:${roomId}`; }

  async memberEntered(room: CinemaRoom, actorUserId?: string) {
    if (!actorUserId) return;
    const client = this.redis.getClient();
    const [followers, friends] = await Promise.all([
      client.sMembers(`cinema:v1:user:${actorUserId}:followers`),
      client.sMembers(`cinema:v1:user:${actorUserId}:friends`),
    ]);
    const recipients = [...new Set([...followers, ...friends])].filter((id) => id !== actorUserId);
    if (!recipients.length) return;
    const actor = room.members.find((member) => member.userId === actorUserId);
    const notificationId = this.notificationId(room.roomId, actorUserId);
    const inviteToken = room.inviteToken;
    const transaction = client.multi()
      .sAdd(this.recipientKey(room.roomId, actorUserId), recipients)
      .sAdd(this.actorRoomsKey(actorUserId), room.roomId)
      .sAdd(this.roomActorsKey(room.roomId), actorUserId);
    await transaction.exec();
    await Promise.all(recipients.map((recipientUserId) => this.push.sendToUser(recipientUserId, {
      type: 'room_presence', action: 'show', notificationId,
      title: 'Watch', body: actor?.displayName ? `${actor.displayName} is watching now` : 'A friend is watching now',
      deepLink: inviteToken ? `${(process.env.APP_LINK_BASE ?? process.env.FRONTEND_URL ?? 'https://watch.net.ru').replace(/\/$/, '')}/join?token=${encodeURIComponent(inviteToken)}` : undefined,
    })));
  }

  async memberLeft(roomId: string, actorUserId?: string) {
    if (!actorUserId) return;
    await this.cancelPresence(roomId, actorUserId);
  }

  async roomClosed(roomId: string) {
    const actors = await this.redis.getClient().sMembers(this.roomActorsKey(roomId));
    await Promise.all(actors.map((actorUserId) => this.cancelPresence(roomId, actorUserId)));
    await this.redis.getClient().del(this.roomActorsKey(roomId));
  }

  async relationshipRemoved(recipientUserId: string, actorUserId: string) {
    const client = this.redis.getClient();
    const [stillFollowing, stillFriends] = await Promise.all([
      client.sIsMember(`cinema:v1:user:${recipientUserId}:following`, actorUserId),
      client.sIsMember(`cinema:v1:user:${recipientUserId}:friends`, actorUserId),
    ]);
    if (stillFollowing || stillFriends) return;
    const roomIds = await client.sMembers(this.actorRoomsKey(actorUserId));
    await Promise.all(roomIds.map(async (roomId) => {
      const key = this.recipientKey(roomId, actorUserId);
      if (!await client.sIsMember(key, recipientUserId)) return;
      await this.push.sendToUser(recipientUserId, { type: 'room_presence', action: 'cancel', notificationId: this.notificationId(roomId, actorUserId) });
      await client.sRem(key, recipientUserId);
    }));
  }

  private async cancelPresence(roomId: string, actorUserId: string) {
    const client = this.redis.getClient(); const key = this.recipientKey(roomId, actorUserId);
    const recipients = await client.sMembers(key); const notificationId = this.notificationId(roomId, actorUserId);
    await Promise.all(recipients.map((recipientUserId) => this.push.sendToUser(recipientUserId, { type: 'room_presence', action: 'cancel', notificationId })));
    await client.del(key);
    await client.sRem(this.actorRoomsKey(actorUserId), roomId);
    await client.sRem(this.roomActorsKey(roomId), actorUserId);
  }
}
