// アプリ本体。入力層からのイベントを受けて、音源・録音・保存・画面をつなぐ。
//
// スロットとトラック:
//   スロットは16個（DRUMモードの16パッド）。トラック1〜8はスロット1〜8の音を使う。
//   KEYモードでは今のトラックの音を、16パッドで半音ずつ鳴らす。
import { resume, play, stopTagged, makeBuffer, latencyMs, playheads } from './audio.js';
import { keyNote, rateFor, clampOctave, BASE_NOTE } from './pitch.js';
import { startRecording, stopRecording, isRecording, isSupported } from './recorder.js';
import { saveSlot, saveSlotInfo, loadSlots, saveState, loadState, requestPersist } from './store.js';
import { buildPads, renderPads, renderControls, flashPad, createDisplay, targetSlot } from './ui.js';
import { onInput } from './input/bus.js';
import { attachTouch } from './input/touch.js';
import { attachKeyboard } from './input/keyboard.js';

const TRACKS = 8;
const MIN_RECORD_SECONDS = 0.05;

const state = {
  mode: 'drum', // 'rec' | 'drum' | 'key'
  track: 0, // 0-7
  selected: 0, // REC/DRUMで選んでいるスロット 0-15
  octaves: new Array(TRACKS).fill(0),
  slots: new Array(16).fill(null),
  recording: false,
  recSeconds: 0,
  recLevel: 0,
  lastNote: null,
  latency: null,
  message: '',
};

const padsEl = document.getElementById('pads');
const controlsEl = document.getElementById('controls');
const canvas = document.getElementById('display');
const overlay = document.getElementById('start');

const pads = buildPads(padsEl);
const display = createDisplay(canvas);
let started = false;
let messageTimer = 0;

// ---- 画面の更新 ----
let frameRequested = false;
function render() {
  if (frameRequested) return;
  frameRequested = true;
  requestAnimationFrame(() => {
    frameRequested = false;
    if (started) state.latency = latencyMs();
    renderPads(pads, state);
    renderControls(controlsEl, state);
    const heads = state.recording ? [] : playheads(state.slots[targetSlot(state)]);
    display.draw(state, heads);
    // 鳴っている間は毎フレーム描き直して再生位置を動かす
    if (heads.length) render();
  });
}

function showMessage(text, ms = 2500) {
  state.message = text;
  clearTimeout(messageTimer);
  messageTimer = setTimeout(() => {
    state.message = '';
    render();
  }, ms);
  render();
}

function persistState() {
  saveState({ mode: state.mode, track: state.track, selected: state.selected, octaves: state.octaves }).catch(
    () => {}
  );
}

// ---- 入力 ----
onInput((ev) => {
  if (!started) return;
  if (ev.type === 'pad') {
    if (ev.action === 'down') padDown(ev.index, ev.velocity);
    else padUp(ev.index);
  } else if (ev.type === 'button' && ev.action === 'down') {
    button(ev.name);
  }
});

function padDown(i, velocity = 1) {
  flashPad(pads, i, true);
  if (state.mode === 'key') {
    const slot = state.slots[state.track];
    if (!slot) return;
    const note = keyNote(i, state.octaves[state.track]);
    stopTagged(`key${i}`, 0.01);
    play(slot, { rate: rateFor(note, slot.root), gain: velocity, tag: `key${i}` });
    state.lastNote = note;
    render();
    return;
  }

  if (state.mode === 'rec') {
    if (state.recording) return; // 録音中は録音先を変えない
    state.selected = i;
    if (i < TRACKS) state.track = i;
    persistState();
  } else {
    state.selected = i;
  }
  const slot = state.slots[i];
  if (slot) play(slot, { gain: velocity, tag: `pad${i}` });
  render();
}

function padUp(i) {
  flashPad(pads, i, false);
  // KEYモードは指を離したら止める（DRUMは最後まで鳴らす）
  stopTagged(`key${i}`, 0.04);
}

function button(name) {
  const [kind, arg] = name.split(':');
  if (kind === 'mode') {
    if (state.recording || !['rec', 'drum', 'key'].includes(arg)) return;
    state.mode = arg;
    state.lastNote = null;
    persistState();
  } else if (kind === 'transport') {
    if (state.mode === 'rec') toggleRecording();
  } else if (kind === 'track') {
    if (state.recording) return;
    state.track = Math.min(TRACKS - 1, Math.max(0, state.track + Number(arg)));
    if (state.mode === 'rec') state.selected = state.track;
    state.lastNote = null;
    persistState();
  } else if (kind === 'oct') {
    state.octaves[state.track] = clampOctave(state.octaves[state.track] + Number(arg));
    persistState();
  }
  render();
}

// ---- 録音 ----
let starting = false; // マイクの許可待ちの間に二重に始めないため
async function toggleRecording() {
  if (starting) return;
  if (isRecording()) {
    await finishRecording();
    return;
  }
  if (!isSupported()) {
    showMessage('この環境では録音できません');
    return;
  }
  starting = true;
  try {
    await resume();
    state.recording = true;
    state.recSeconds = 0;
    state.recLevel = 0;
    render();
    await startRecording({
      onProgress(level, seconds) {
        state.recLevel = level;
        state.recSeconds = seconds;
        render();
      },
      onLimit() {
        finishRecording();
      },
    });
  } catch (err) {
    state.recording = false;
    showMessage(err && err.name === 'NotAllowedError' ? 'マイクが許可されていません' : '録音を始められません');
    console.error(err);
  } finally {
    starting = false;
  }
}

let finishing = false;
async function finishRecording() {
  if (finishing) return;
  finishing = true;
  try {
    const rec = await stopRecording();
    state.recording = false;
    if (!rec || rec.data.length / rec.sampleRate < MIN_RECORD_SECONDS) {
      showMessage('録音が短すぎます');
      return;
    }
    const index = state.selected;
    const slot = {
      name: `REC ${new Date().toLocaleString('ja-JP')}`,
      data: rec.data,
      sampleRate: rec.sampleRate,
      start: rec.start,
      end: rec.end,
      root: BASE_NOTE,
      buffer: makeBuffer(rec.data, rec.sampleRate),
    };
    state.slots[index] = slot;
    render();
    try {
      await saveSlot(index, slot);
      requestPersist();
    } catch (err) {
      console.error(err);
      showMessage('保存に失敗しました');
    }
  } finally {
    finishing = false;
    render();
  }
}

// ---- 波形の開始点・終了点を指で動かす（RECモード） ----
let dragging = null; // 'start' | 'end'
canvas.addEventListener('pointerdown', (e) => {
  if (!started || state.mode !== 'rec' || state.recording) return;
  const slot = state.slots[targetSlot(state)];
  if (!slot) return;
  e.preventDefault();
  const t = display.xToTime(e.clientX, slot);
  dragging = Math.abs(t - slot.start) <= Math.abs(t - slot.end) ? 'start' : 'end';
  canvas.setPointerCapture(e.pointerId);
  moveMarker(slot, t);
});
canvas.addEventListener('pointermove', (e) => {
  if (!dragging) return;
  const slot = state.slots[targetSlot(state)];
  if (slot) moveMarker(slot, display.xToTime(e.clientX, slot));
});
const endDrag = () => {
  if (!dragging) return;
  dragging = null;
  const index = targetSlot(state);
  const slot = state.slots[index];
  if (slot) saveSlotInfo(index, slot).catch(() => showMessage('保存に失敗しました'));
};
canvas.addEventListener('pointerup', endDrag);
canvas.addEventListener('pointercancel', endDrag);

function moveMarker(slot, t) {
  const gap = 0.01;
  if (dragging === 'start') slot.start = Math.min(t, slot.end - gap);
  else slot.end = Math.max(t, slot.start + gap);
  slot.start = Math.max(0, slot.start);
  render();
}

// ---- 起動 ----
let wakeLock = null;
async function keepAwake() {
  try {
    if ('wakeLock' in navigator) wakeLock = await navigator.wakeLock.request('screen');
  } catch {
    // 省電力モードなどで拒否されることがある
  }
}

document.addEventListener('visibilitychange', () => {
  if (started && document.visibilityState === 'visible') {
    keepAwake();
    resume().catch(() => {});
    render();
  }
});

async function loadSaved() {
  try {
    const saved = await loadState();
    if (saved) {
      if (['rec', 'drum', 'key'].includes(saved.mode)) state.mode = saved.mode;
      if (Number.isInteger(saved.track)) state.track = Math.min(TRACKS - 1, Math.max(0, saved.track));
      if (Number.isInteger(saved.selected)) state.selected = Math.min(15, Math.max(0, saved.selected));
      if (Array.isArray(saved.octaves)) {
        state.octaves = state.octaves.map((_, i) => clampOctave(Number(saved.octaves[i]) || 0));
      }
    }
    for (const { index, data, info } of await loadSlots()) {
      if (index < 0 || index > 15) continue;
      state.slots[index] = {
        name: info.name,
        data,
        sampleRate: info.sampleRate,
        start: info.start,
        end: info.end,
        root: info.root ?? BASE_NOTE,
        buffer: makeBuffer(data, info.sampleRate),
      };
    }
  } catch (err) {
    console.error(err);
    showMessage('保存した音を読めませんでした');
  }
}

document.getElementById('startBtn').addEventListener('click', async () => {
  try {
    await resume();
  } catch (err) {
    console.error(err);
  }
  keepAwake();
  await loadSaved();
  started = true;
  overlay.hidden = true;
  render();
});

attachTouch(padsEl, controlsEl);
attachKeyboard();
window.addEventListener('resize', render);
render();

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').catch((err) => console.warn('service worker', err));
}
