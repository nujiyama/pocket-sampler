// 画面: OLED風の表示（canvas）と16パッド。
import { noteName, keyNote } from './pitch.js';

// パッドは左下が0番。画面には上の段から並べる
const PAD_ROWS = [
  [12, 13, 14, 15],
  [8, 9, 10, 11],
  [4, 5, 6, 7],
  [0, 1, 2, 3],
];

/** SEQモードでは、パッドを左上から読む順に1〜16ステップとして使う */
export function stepForPad(padIndex) {
  const row = 3 - Math.floor(padIndex / 4); // 上の段が0
  return row * 4 + (padIndex % 4);
}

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
    let sel = false;
    let playing = false;
    if (state.mode === 'seq') {
      const step = stepForPad(i);
      const note = state.pattern[state.track][step];
      label = note == null ? String(step + 1) : noteName(note);
      has = note != null;
      sel = state.seqStep === step;
      playing = state.playStep === step;
    } else if (state.mode === 'key') {
      const note = keyNote(i, state.octaves[state.track]);
      label = noteName(note);
      has = !!trackSlot;
      root = note % 12 === 0;
    } else {
      label = String(i + 1);
      has = !!state.slots[i];
      sel = state.selected === i;
    }
    if (el.textContent !== label) el.textContent = label;
    el.classList.toggle('has', has);
    el.classList.toggle('root', root);
    el.classList.toggle('sel', sel);
    el.classList.toggle('play', playing);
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
  transport.classList.toggle('recording', state.recording);
  transport.classList.toggle('armed', state.armed && (state.mode === 'key' || state.mode === 'drum'));
  transport.textContent = state.recording ? '■' : '●';
  transport.setAttribute('aria-label', state.recording ? '録音を止める' : '録音');

  const playBtn = controlsEl.querySelector('#play');
  playBtn.classList.toggle('playing', state.playing);
  playBtn.textContent = state.playing ? '■' : '▶';
  playBtn.setAttribute('aria-label', state.playing ? '停止' : '再生');

  // SEQモードでは OCT−/OCT+ が「選んだステップの音を半音ずつ上げ下げ」になる
  const seq = state.mode === 'seq';
  controlsEl.querySelector('#octDown').textContent = seq ? 'NOTE−' : 'OCT−';
  controlsEl.querySelector('#octUp').textContent = seq ? 'NOTE+' : 'OCT+';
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
    } else if (state.mode === 'seq') {
      where = `TR${state.track + 1}`;
    } else {
      where = `S${String(slotIndex + 1).padStart(2, '0')}`;
    }
    g.fillStyle = fg;
    g.textAlign = 'left';
    g.fillText(`${state.mode.toUpperCase()}  ${where}`, w * 0.03, h * 0.05);

    g.textAlign = 'right';
    g.fillStyle = state.playing ? fg : dim;
    g.fillText(`${state.bpm}BPM`, w * 0.97, h * 0.05);

    // 2行目: 状況（右に音の遅れ）
    g.textAlign = 'left';
    g.fillStyle = state.message ? '#ff8a80' : fg;
    g.fillText(statusLine(state, slot), w * 0.03, h * 0.2);
    const lat = state.latency;
    if (lat && !state.message) {
      g.textAlign = 'right';
      g.fillStyle = dim;
      g.fillText(`LAT ${Math.round(lat.base + lat.output)}ms`, w * 0.97, h * 0.2);
    }

    // 波形（SEQモードは全トラックのパターン）
    if (state.mode === 'seq') {
      drawGrid(g, state);
      if (state.holdProgress != null) drawHoldBar(g, state.holdProgress);
    } else if (state.holdProgress != null) {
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
    if (state.holdProgress != null) return state.holdLabel;
    if (state.mode === 'seq') {
      if (!slot) return `TR${state.track + 1}は音が空き`;
      const note = state.seqStep == null ? null : state.pattern[state.track][state.seqStep];
      if (note != null) return `STEP${state.seqStep + 1} ${noteName(note)}`;
      return `次の音 ${noteName(state.seqNote)}`;
    }
    if (state.armed && (state.mode === 'key' || state.mode === 'drum')) {
      return state.playing ? '● 録音中' : '● ▶で録音';
    }
    if (state.mode === 'smp') {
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
    drawHoldBar(g, progress);
  }

  function drawHoldBar(g, progress) {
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

  // SEQモード: 8トラック×16ステップの一覧。今のトラックの行を明るく、再生中の列を赤で示す
  function drawGrid(g, state) {
    const r = wave();
    const cw = (r.right - r.left) / 16;
    const ch = (r.bottom - r.top) / 8;
    const pad = Math.max(1, Math.round(Math.min(cw, ch) * 0.15));
    for (let t = 0; t < 8; t++) {
      const y = r.top + t * ch;
      if (t === state.track) {
        g.fillStyle = 'rgba(232,244,255,0.12)';
        g.fillRect(r.left, y, r.right - r.left, ch);
      }
      const row = state.pattern[t];
      for (let s = 0; s < 16; s++) {
        const x = r.left + s * cw;
        if (row[s] != null) {
          g.fillStyle = t === state.track ? fg : '#9aa6b0';
          g.fillRect(x + pad, y + pad, cw - 2 * pad, ch - 2 * pad);
        } else {
          g.fillStyle = s % 4 === 0 ? '#3a4249' : '#22282d';
          g.fillRect(x + cw / 2 - pad / 2, y + ch / 2 - pad / 2, pad, pad);
        }
      }
    }
    if (state.seqStep != null) {
      g.strokeStyle = fg;
      g.lineWidth = Math.max(1, dpr);
      g.strokeRect(r.left + state.seqStep * cw + 0.5, r.top + state.track * ch + 0.5, cw - 1, ch - 1);
    }
    if (state.playStep >= 0) {
      g.fillStyle = 'rgba(255,59,48,0.35)';
      g.fillRect(r.left + state.playStep * cw, r.top, cw, r.bottom - r.top);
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
  return state.mode === 'key' || state.mode === 'seq' ? state.track : state.selected;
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
