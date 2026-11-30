// タッチ入力。パッドは pointerdown で即座に鳴らし、マルチタッチに対応する。
import { emit } from './bus.js';

export function attachTouch(padsEl, controlsEl) {
  // pointerId → 押しているパッド番号
  const held = new Map();

  padsEl.addEventListener('pointerdown', (e) => {
    const pad = e.target.closest('[data-pad]');
    if (!pad) return;
    e.preventDefault();
    const index = Number(pad.dataset.pad);
    held.set(e.pointerId, index);
    emit({ source: 'touch', type: 'pad', index, action: 'down', velocity: 1 });
  });

  const release = (e) => {
    if (!held.has(e.pointerId)) return;
    const index = held.get(e.pointerId);
    held.delete(e.pointerId);
    emit({ source: 'touch', type: 'pad', index, action: 'up', velocity: 0 });
  };
  window.addEventListener('pointerup', release);
  window.addEventListener('pointercancel', release);

  // ボタンも押した・離したを両方流す（●の長押しを見分けるため）
  const heldButtons = new Map(); // pointerId → ボタン名
  controlsEl.addEventListener('pointerdown', (e) => {
    const btn = e.target.closest('[data-btn]');
    if (!btn || btn.disabled || btn.hidden) return;
    e.preventDefault();
    heldButtons.set(e.pointerId, btn.dataset.btn);
    emit({ source: 'touch', type: 'button', name: btn.dataset.btn, action: 'down' });
  });
  const releaseButton = (e) => {
    if (!heldButtons.has(e.pointerId)) return;
    const name = heldButtons.get(e.pointerId);
    heldButtons.delete(e.pointerId);
    emit({ source: 'touch', type: 'button', name, action: 'up' });
  };
  window.addEventListener('pointerup', releaseButton);
  window.addEventListener('pointercancel', releaseButton);

  // 長押しでメニューや選択が出ないようにする
  document.addEventListener('contextmenu', (e) => e.preventDefault());
}
