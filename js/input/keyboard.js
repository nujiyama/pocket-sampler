// キーボード入力（PCで試すとき用）。入力層を差し替えられることの見本でもある。
// パッドは左下が0番。下の段から z x c v / a s d f / q w e r / 1 2 3 4。
import { emit } from './bus.js';

const PAD_KEYS = ['z', 'x', 'c', 'v', 'a', 's', 'd', 'f', 'q', 'w', 'e', 'r', '1', '2', '3', '4'];
const BUTTON_KEYS = {
  ArrowLeft: 'track:-1',
  ArrowRight: 'track:+1',
  ArrowDown: 'oct:-1',
  ArrowUp: 'oct:+1',
  ' ': 'transport',
  Enter: 'play',
  '-': 'bpm:-1',
  '=': 'bpm:+1',
  F1: 'mode:smp',
  F2: 'mode:drum',
  F3: 'mode:key',
  F4: 'mode:seq',
};

export function attachKeyboard() {
  window.addEventListener('keydown', (e) => {
    if (e.repeat) return;
    const index = PAD_KEYS.indexOf(e.key.toLowerCase());
    if (index >= 0) {
      e.preventDefault();
      emit({ source: 'keyboard', type: 'pad', index, action: 'down', velocity: 1 });
      return;
    }
    const name = BUTTON_KEYS[e.key];
    if (name) {
      e.preventDefault();
      emit({ source: 'keyboard', type: 'button', name, action: 'down' });
    }
  });

  window.addEventListener('keyup', (e) => {
    const index = PAD_KEYS.indexOf(e.key.toLowerCase());
    if (index >= 0) {
      emit({ source: 'keyboard', type: 'pad', index, action: 'up', velocity: 0 });
      return;
    }
    const name = BUTTON_KEYS[e.key];
    if (name) emit({ source: 'keyboard', type: 'button', name, action: 'up' });
  });
}
