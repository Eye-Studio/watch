import assert from 'node:assert/strict';
import { test } from 'vitest';
import { groupParticipants, participantIdentityKey } from '../src/conference/participantGroups.ts';
import type { RoomMember } from '../src/types/watch.ts';

const member = (socketId: string, deviceId: string, userId?: string): RoomMember => ({ socketId, deviceId, userId, deviceType: 'phone' });

test('authenticated devices collapse into one logical participant', () => {
  const groups = groupParticipants([member('a', 'phone', 'u1'), member('b', 'tablet', 'u1')], ['b'], 'a');
  assert.equal(groups.length, 1);
  assert.deepEqual(groups[0].devices.map((device) => device.socketId), ['a', 'b']);
});

test('anonymous sockets group by stable device id', () => {
  assert.equal(participantIdentityKey(member('a', 'same')), participantIdentityKey(member('b', 'same')));
  assert.equal(groupParticipants([member('a', 'same'), member('b', 'same')], ['a', 'b'], null).length, 1);
});

test('anonymous devices remain separate and socket is final fallback', () => {
  assert.equal(groupParticipants([member('a', 'one'), member('b', 'two')], ['a', 'b'], null).length, 2);
  assert.equal(participantIdentityKey({ ...member('socket-a', ''), deviceId: '' }), 'socket:socket-a');
});
