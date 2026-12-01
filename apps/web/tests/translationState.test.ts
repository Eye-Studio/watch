import assert from 'node:assert/strict';
import { test } from 'vitest';
import { translateValue } from '../src/i18n/translationState';

const dictionary: Record<string, string> = {
  Пауза: 'Pause',
  Воспроизвести: 'Play',
  Войти: 'Sign in',
  Подключение: 'Connecting',
  Готово: 'Ready',
};
const en = (value: string) => dictionary[value] ?? value;
const ru = (value: string) => value;

test('EN Pause→Play aria source replaces applied Pause instead of freezing it', () => {
  let state = translateValue('Пауза', undefined, en);
  assert.equal(state.applied, 'Pause');
  state = translateValue(state.applied, state, en); // observer sees its own mutation
  assert.equal(state.source, 'Пауза');
  state = translateValue('Воспроизвести', state, en);
  assert.equal(state.source, 'Воспроизвести');
  assert.equal(state.applied, 'Play');
  assert.equal(translateValue(state.applied, state, ru).applied, 'Воспроизвести');
});

test('RU → EN → RU restores original text and accessibility labels repeatedly', () => {
  let state = translateValue('  Войти  ', undefined, en);
  for (let i = 0; i < 3; i++) {
    assert.equal(state.applied, '  Sign in  ');
    state = translateValue(state.applied, state, en);
    state = translateValue(state.applied, state, ru);
    assert.equal(state.applied, '  Войти  ');
    state = translateValue(state.applied, state, en);
  }
});

test('dynamic status updates replace the source instead of reviving startup text', () => {
  let state = translateValue('Подключение', undefined, en);
  state = translateValue('Готово', state, en);
  assert.equal(state.applied, 'Ready');
  assert.equal(translateValue(state.applied, state, ru).applied, 'Готово');
  assert.equal(translateValue('', state, ru).applied, '');
});
