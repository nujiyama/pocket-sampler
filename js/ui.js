// 画面: OLED風の表示（canvas）と16パッド。
import { noteName, keyNote } from './pitch.js';

// パッドは左下が0番。画面には上の段から並べる
const PAD_ROWS = [
  [12, 13, 14, 15],
  [8, 9, 10, 11],
  [4, 5, 6, 7],
  [0, 1, 2, 3],
];

export function buildPads(container) {
  const pads = [];
  for (const row of PAD_ROWS) {
    for (const i of row) {
      const el = document.createElement('div');
      el.className = 'pad';
      el.dataset.pad = String(i);
      el.textContent = String(i + 1);
      container.appendChild(el);
      pads[i] = el;
    }
  }
  return pads;
}

export function renderPads(pads, state) {
  const trackSlot = state.slots[state.track];
  for (let i = 0; i < 16; i++) {
    const el = pads[i];
    let label;
    let has;
    let root = false;
    if (state.mode === 'key') {
      const note = keyNote(i, state.octaves[state.track]);
      label = noteName(note);
      has = !!trackSlot;
      root = note % 12 === 0;
    } else {
      label = String(i + 1);
      has = !!state.slots[i];
    }
    if (el.textContent !== label) el.textContent = label;
    el.classList.toggle('has', has);
    el.classList.toggle('root', root);
    el.classList.toggle('sel', state.mode !== 'key' && state.selected === i);
  }
}

export function flashPad(pads, index, on) {
  pads[index]?.classList.toggle('hit', on);
}

export function renderControls(controlsEl, state) {
  for (const b of controlsEl.querySelectorAll('.mode')) {
    b.classList.toggle('active', b.dataset.btn === `mode:${state.mode}`);
  }
  const transport = controlsEl.querySelector('#transport');
  transport.hidden = state.mode !== 'smp';
  transport.classList.toggle('recording', state.recording);
  transport.textContent = state.recording ? '■' : '●';
  transport.setAttribute('aria-label', state.recording ? '録音を止める' : '録音');
}

/** OLED風の表示。draw(state) で描き直す */
export function createDisplay(canvas) {
  const fg = '#e8f4ff';
  const dim = '#5d6871';
  let w = 0;
  let h = 0;
  let dpr = 1;

  function resize() {
    dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    w = Math.max(1, Math.round(rect.width * dpr));
    h = Math.max(1, Math.round(rect.height * dpr));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
  }

  // 波形の上下の範囲（canvas座標）
  const wave = () => ({ top: h * 0.4, bottom: h * 0.96, left: w * 0.02, right: w * 0.98 });

  function draw(state, heads = []) {
    resize();
    const g = canvas.getContext('2d');
    g.fillStyle = '#000';
    g.fillRect(0, 0, w, h);

    const size = Math.round(h * 0.12);
    g.font = `${size}px ui-monospace, Menlo, Consolas, monospace`;
    g.textBaseline = 'top';

    // 1行目: モード、スロット/トラック、遅れ
    const slotIndex = targetSlot(state);
    const slot = state.slots[slotIndex];
    let where;
    if (state.mode === 'key') {
      const o = state.octaves[state.track];
      where = `TR${state.track + 1} OCT${o > 0 ? '+' : ''}${o}`;
    } else {
      where = `S${String(slotIndex + 1).padStart(2, '0')}`;
    }
    g.fillStyle = fg;
    g.textAlign = 'left';
    g.fillText(`${state.mode.toUpperCase()}  ${where}`, w * 0.03, h * 0.05);

    const lat = state.latency;
    if (lat) {
      g.textAlign = 'right';
      g.fillStyle = dim;
      const total = Math.round(lat.base + lat.output);
      g.fillText(`LAT ${total}ms`, w * 0.97, h * 0.05);
    }

    // 2行目: 状況
    g.textAlign = 'left';
    g.fillStyle = state.message ? '#ff8a80' : fg;
    g.fillText(statusLine(state, slot), w * 0.03, h * 0.2);

    // 波形
    if (state.holdProgress != null) {
      drawHold(g, state.holdProgress, slot);
    } else if (state.recording) {
      drawLevel(g, state);
    } else if (slot) {
      drawWave(g, slot, state.mode === 'smp', heads);
    } else {
      const r = wave();
      g.strokeStyle = dim;
      g.beginPath();
      g.moveTo(r.left, (r.top + r.bottom) / 2);
      g.lineTo(r.right, (r.top + r.bottom) / 2);
      g.stroke();
    }
  }

  function statusLine(state, slot) {
    if (state.message) return state.message;
    if (state.mode === 'smp') {
      if (state.holdProgress != null) return '長押しで削除';
      if (state.recording) return `● REC ${state.recSeconds.toFixed(1)}s`;
      if (!slot) return '空き ●で録音';
      return `S ${slot.start.toFixed(2)}  E ${slot.end.toFixed(2)}`;
    }
    if (state.mode === 'key') {
      if (!slot) return `TR${state.track + 1}は空き`;
      return state.lastNote == null ? 'パッドで弾く' : noteName(state.lastNote);
    }
    return slot ? `${(slot.end - slot.start).toFixed(2)}s` : '空き';
  }

  function drawLevel(g, state) {
    const r = wave();
    const mid = (r.top + r.bottom) / 2;
    const half = (r.bottom - r.top) / 2;
    const level = Math.min(1, state.recLevel);
    const barW = (r.right - r.left) * level;
    g.fillStyle = level > 0.95 ? '#ff3b30' : fg;
    g.fillRect(r.left, mid - half * 0.25, barW, half * 0.5);
    g.strokeStyle = dim;
    g.strokeRect(r.left, mid - half * 0.25, r.right - r.left, half * 0.5);
  }

  // ●長押しの進み具合。いっぱいになると消える
  function drawHold(g, progress, slot) {
    if (slot) drawWave(g, slot, false, []);
    const r = wave();
    const barH = (r.bottom - r.top) * 0.18;
    const y = r.bottom - barH;
    g.fillStyle = '#000';
    g.fillRect(r.left, y, r.right - r.left, barH);
    g.fillStyle = '#ff3b30';
    g.fillRect(r.left, y, (r.right - r.left) * Math.min(1, progress), barH);
    g.strokeStyle = '#ff3b30';
    g.strokeRect(r.left, y, r.right - r.left, barH);
  }

  function drawWave(g, slot, showMarkers, heads) {
    const r = wave();
    const cols = Math.max(1, Math.round(r.right - r.left));
    const peaks = peaksFor(slot, cols);
    const mid = (r.top + r.bottom) / 2;
    const half = (r.bottom - r.top) / 2;
    const dur = slot.data.length / slot.sampleRate || 1;
    const sx = r.left + (slot.start / dur) * cols;
    const ex = r.left + (slot.end / dur) * cols;

    // 使う範囲を薄く塗る
    g.fillStyle = 'rgba(232,244,255,0.10)';
    g.fillRect(sx, r.top, Math.max(1, ex - sx), r.bottom - r.top);

    for (let x = 0; x < cols; x++) {
      const px = r.left + x;
      const lo = peaks[x * 2];
      const hi = peaks[x * 2 + 1];
      g.fillStyle = px >= sx && px <= ex ? fg : dim;
      g.fillRect(px, mid - hi * half, 1, Math.max(1, (hi - lo) * half));
    }

    if (showMarkers) {
      g.fillStyle = fg;
      g.fillRect(sx - dpr, r.top, 2 * dpr, r.bottom - r.top);
      g.fillRect(ex - dpr, r.top, 2 * dpr, r.bottom - r.top);
      const size = Math.round(h * 0.09);
      g.font = `${size}px ui-monospace, Menlo, Consolas, monospace`;
      g.textBaseline = 'bottom';
      g.textAlign = 'left';
      g.fillText('S', sx + 3 * dpr, r.bottom);
      g.textAlign = 'right';
      g.fillText('E', ex - 3 * dpr, r.bottom);
    }

    // 再生位置
    g.fillStyle = '#ff3b30';
    for (const pos of heads) {
      const px = r.left + (pos / dur) * cols;
      g.fillRect(px - dpr, r.top, 2 * dpr, r.bottom - r.top);
    }
  }

  /** 画面上のx（CSSピクセル）→ サンプル内の秒 */
  function xToTime(clientX, slot) {
    const rect = canvas.getBoundingClientRect();
    const r = wave();
    const x = (clientX - rect.left) * dpr;
    const ratio = Math.min(1, Math.max(0, (x - r.left) / (r.right - r.left)));
    return ratio * (slot.data.length / slot.sampleRate);
  }

  return { draw, xToTime };
}

/** 表示中の波形はどのスロットか */
export function targetSlot(state) {
  return state.mode === 'key' ? state.track : state.selected;
}

// 波形の縮小表示は重いので、スロットごとに1回だけ計算して覚えておく
function peaksFor(slot, cols) {
  if (slot._peaks && slot._peaksCols === cols) return slot._peaks;
  const data = slot.data;
  const out = new Float32Array(cols * 2);
  const per = data.length / cols;
  for (let x = 0; x < cols; x++) {
    const a = Math.floor(x * per);
    const b = Math.max(a + 1, Math.floor((x + 1) * per));
    let lo = 0;
    let hi = 0;
    for (let i = a; i < b && i < data.length; i++) {
      const v = data[i];
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    out[x * 2] = lo;
    out[x * 2 + 1] = hi;
  }
  slot._peaks = out;
  slot._peaksCols = cols;
  return out;
}
