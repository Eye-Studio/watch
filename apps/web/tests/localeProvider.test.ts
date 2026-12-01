// @vitest-environment jsdom

import React, { useState } from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { LanguageSwitcher, LocaleProvider, TranslationBoundary } from '../src/i18n/LocaleProvider';

let root: Root | null = null;
let container: HTMLDivElement | null = null;

const render = async (element: React.ReactElement) => {
  container = document.createElement('div');
  document.body.innerHTML = '';
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(element);
  });
};

const click = async (element: Element | null) => {
  if (!element) throw new Error('Missing element');
  await act(async () => {
    element.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
};

describe('LocaleProvider', () => {
  beforeEach(() => {
    localStorage.clear();
    document.body.innerHTML = '';
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root!.unmount();
      });
    }
    root = null;
    container = null;
    document.body.innerHTML = '';
  });

  test('restores source text and translated attributes after switching back to Russian', async () => {
    localStorage.setItem('watch:locale:v1', 'ru');

    await render(
      React.createElement(LocaleProvider, null,
        React.createElement(TranslationBoundary, null,
          React.createElement(React.Fragment, null,
            React.createElement('p', null, 'Комнаты'),
            React.createElement('input', { 'aria-label': 'Комнаты', title: 'Комнаты' }),
            React.createElement(LanguageSwitcher),
          ),
        ),
      ),
    );

    expect(document.body.textContent).toContain('Комнаты');
    expect(document.querySelector('input')?.getAttribute('aria-label')).toBe('Комнаты');

    await click(Array.from(document.querySelectorAll('button')).find((button) => button.textContent === 'EN') ?? null);
    expect(document.body.textContent).toContain('Rooms');
    expect(document.querySelector('input')?.getAttribute('aria-label')).toBe('Rooms');

    await click(Array.from(document.querySelectorAll('button')).find((button) => button.textContent === 'RU') ?? null);
    expect(document.body.textContent).toContain('Комнаты');
    expect(document.querySelector('input')?.getAttribute('aria-label')).toBe('Комнаты');
  });

  test('tracks updated Russian source text before translating', async () => {
    localStorage.setItem('watch:locale:v1', 'ru');

    const Sample = () => {
      const [label, setLabel] = useState('Комнаты');
      return React.createElement(React.Fragment, null,
        React.createElement('p', null, label),
        React.createElement('button', { type: 'button', onClick: () => setLabel('Друзья') }, 'next'),
        React.createElement(LanguageSwitcher),
      );
    };

    await render(
      React.createElement(LocaleProvider, null,
        React.createElement(TranslationBoundary, null,
          React.createElement(Sample),
        ),
      ),
    );

    await click(Array.from(document.querySelectorAll('button')).find((button) => button.textContent === 'next') ?? null);
    expect(document.body.textContent).toContain('Друзья');

    await click(Array.from(document.querySelectorAll('button')).find((button) => button.textContent === 'EN') ?? null);
    expect(document.body.textContent).toContain('Friends');
  });

  test('EN transport aria-label follows React Pause→Play updates across locale switches', async () => {
    localStorage.setItem('watch:locale:v1', 'en');

    const Transport = () => {
      const [paused, setPaused] = useState(false);
      return React.createElement(React.Fragment, null,
        React.createElement('button', {
          type: 'button',
          'aria-label': paused ? 'Воспроизвести' : 'Пауза',
          onClick: () => setPaused((value) => !value),
        }, 'transport'),
        React.createElement(LanguageSwitcher),
      );
    };

    await render(
      React.createElement(LocaleProvider, null,
        React.createElement(TranslationBoundary, null,
          React.createElement(Transport),
        ),
      ),
    );

    const transport = () => Array.from(document.querySelectorAll('button')).find((button) => button.textContent === 'transport') ?? null;
    expect(transport()?.getAttribute('aria-label')).toBe('Pause');

    await click(transport());
    expect(transport()?.getAttribute('aria-label')).toBe('Play');

    await click(Array.from(document.querySelectorAll('button')).find((button) => button.textContent === 'RU') ?? null);
    expect(transport()?.getAttribute('aria-label')).toBe('Воспроизвести');

    await click(Array.from(document.querySelectorAll('button')).find((button) => button.textContent === 'EN') ?? null);
    expect(transport()?.getAttribute('aria-label')).toBe('Play');
  });

  test('hides the language switcher while room mode is active', async () => {
    localStorage.setItem('watch:locale:v1', 'ru');

    await render(
      React.createElement(LocaleProvider, null,
        React.createElement(LanguageSwitcher),
      ),
    );

    expect(document.querySelector('.watch-language-switcher')).not.toBeNull();

    await act(async () => {
      document.documentElement.dataset.watchRoomMode = 'active';
    });
    expect(document.querySelector('.watch-language-switcher')).toBeNull();

    await act(async () => {
      document.documentElement.dataset.watchRoomMode = 'inactive';
    });
    expect(document.querySelector('.watch-language-switcher')).not.toBeNull();
  });
});
