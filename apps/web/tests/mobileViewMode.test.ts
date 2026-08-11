import assert from 'node:assert/strict';
import { test } from 'vitest';
import { defaultMobileRoomViewPreferences, parseMobileRoomViewPreferences } from '../src/utils/mobileViewMode.ts';

test('mobile room view defaults to movie video', () => {
  assert.deepEqual(parseMobileRoomViewPreferences(null), defaultMobileRoomViewPreferences);
});

test('mobile room view restores participant layout and local movie choices', () => {
  assert.deepEqual(parseMobileRoomViewPreferences(JSON.stringify({ mode: 'participants', movieMuted: true, movieOverlayHidden: true })), {
    mode: 'participants', movieMuted: true, movieOverlayHidden: true,
  });
});

test('mobile room view ignores invalid persisted values', () => {
  assert.equal(parseMobileRoomViewPreferences('{').mode, 'video');
  assert.equal(parseMobileRoomViewPreferences(JSON.stringify({ mode: 'tv' })).mode, 'video');
});
