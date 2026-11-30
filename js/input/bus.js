// 入力層の共通インターフェース。
// どの入力（タッチ、キーボード、将来のゲームパッドやMIDI）も、ここに同じ形のイベントを流す。
// 音源や画面は、イベントがどこから来たかを知らなくていい。
//
// イベントの形:
//   { source: 'touch' | 'keyboard' | 'gamepad' | 'midi',
//     type: 'pad', index: 0-15, action: 'down' | 'up', velocity: 0-1 }
//   { source, type: 'button', name: 'mode:smp' | 'play' | 'transport' | 'bpm:+1' | ..., action: 'down' | 'up' }

const listeners = new Set();

export function onInput(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function emit(event) {
  for (const fn of listeners) fn(event);
}
