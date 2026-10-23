// @vitest-environment jsdom

import React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { WatchHome } from '../src/components/WatchHome';
import { LanguageSwitcher, LocaleProvider, TranslationBoundary } from '../src/i18n/LocaleProvider';

let root: Root | null = null;

const flush = async () => {
  await act(async () => {
    await Promise.resolve();
  });
};

const click = async (element: Element | null) => {
  if (!element) throw new Error('Missing element');
  await act(async () => {
    element.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
};

describe('WatchHome locale updates', () => {
  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem('watch.deviceId', 'device-current');
    document.body.innerHTML = '';
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      value: vi.fn().mockImplementation(() => ({
        matches: false,
        media: '',
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ history: [] }),
    }));
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    if (root) {
      await act(async () => {
        root!.unmount();
      });
    }
    root = null;
    document.body.innerHTML = '';
  });

  test('rerenders dynamic greeting, room counter and device action labels', async () => {
    localStorage.setItem('watch:locale:v1', 'ru');

    const container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    await act(async () => {
      root!.render(
        React.createElement(LocaleProvider, null,
          React.createElement(TranslationBoundary, null,
            React.createElement(React.Fragment, null,
              React.createElement(WatchHome, {
                user: { id: 'user-1', shareId: 'alice', displayName: 'Alice Smith', email: null, avatarUrl: null },
                unread: 0,
                devices: [
                  { id: 'device-current', name: 'Current', type: 'browser', lastSeenAt: 0, online: true },
                  { id: 'device-tv', name: 'Living room TV', type: 'tv', lastSeenAt: 0, online: false },
                ],
                rooms: [
                  { roomId: 'room-1', relationship: 'mine', onlineMembers: 1 },
                  { roomId: 'room-2', relationship: 'friend', onlineMembers: 2 },
                ],
                clock: Date.now(),
                qrImageSrc: null,
                qrLink: 'https://example.test/join',
                canScanQr: false,
                onScanQr: () => undefined,
                onCopyQr: () => undefined,
                onOpenProfile: () => undefined,
                onRevokeDevice: () => undefined,
                onJoinRoom: () => undefined,
                onTransitionEnd: () => undefined,
                leaving: false,
              }),
              React.createElement(LanguageSwitcher),
            ),
          ),
        ),
      );
    });

    await flush();

    expect(document.body.textContent).toContain('Привет, Alice');
    expect(document.body.textContent).toContain('2 комнаты доступны прямо сейчас');
    expect(document.querySelector('[aria-label="Разлогинить Living room TV"]')).not.toBeNull();

    await click(Array.from(document.querySelectorAll('button')).find((button) => button.textContent === 'EN') ?? null);
    await flush();

    expect(document.body.textContent).toContain('Hello, Alice');
    expect(document.body.textContent).toContain('2 rooms available right now');
    expect(document.querySelector('[aria-label="Log out Living room TV"]')).not.toBeNull();
  });

  test('syncs dynamic home copy with external english document language', async () => {
    localStorage.setItem('watch:locale:v1', 'ru');

    const container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    await act(async () => {
      root!.render(
        React.createElement(LocaleProvider, null,
          React.createElement(TranslationBoundary, null,
            React.createElement(WatchHome, {
              user: { id: 'user-1', shareId: 'alice', displayName: 'Andrey Petrov', email: null, avatarUrl: null },
              unread: 0,
              devices: [
                { id: 'device-current', name: 'Current', type: 'browser', lastSeenAt: 0, online: true },
                { id: 'device-tv', name: 'Living room TV', type: 'tv', lastSeenAt: 0, online: false },
              ],
              rooms: [
                { roomId: 'room-1', relationship: 'mine', onlineMembers: 1 },
              ],
              clock: Date.now(),
              qrImageSrc: null,
              qrLink: 'https://example.test/join',
              canScanQr: false,
              onScanQr: () => undefined,
              onCopyQr: () => undefined,
              onOpenProfile: () => undefined,
              onRevokeDevice: () => undefined,
              onJoinRoom: () => undefined,
              onTransitionEnd: () => undefined,
              leaving: false,
            }),
          ),
        ),
      );
    });

    await flush();

    expect(document.body.textContent).toContain('Привет, Andrey');
    expect(document.body.textContent).toContain('1 комната доступна прямо сейчас');

    await act(async () => {
      document.documentElement.lang = 'en-US';
      await Promise.resolve();
    });

    await flush();

    expect(document.body.textContent).toContain('Hello, Andrey');
    expect(document.body.textContent).toContain('1 room available right now');
    expect(document.querySelector('[aria-label="Log out Living room TV"]')).not.toBeNull();
  });
});
