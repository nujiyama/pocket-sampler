// アプリ本体。入力層からのイベントを受けて、音源・録音・シーケンサー・保存・画面をつなぐ。
//
// スロットとトラック:
//   スロットは16個（DRUMモードの16パッド）。トラック1〜8はスロット1〜8の音を使う。
//   KEYモードでは今のトラックの音を、16パッドで半音ずつ鳴らす。
//   SEQモードでは16パッドが今のトラックの16ステップになる。
import { resume, play, stopTagged, stopSample, makeBuffer, latencyMs, playheads } from './audio.js';
import { keyNote, rateFor, clampOctave, BASE_NOTE } from './pitch.js';
import { startRecording, stopRecording, isRecording, isSupported } from './recorder.js';
import { saveSlot, saveSlotInfo, deleteSlot, loadSlots, saveState, loadState, requestPersist } from './store.js';
import { buildPads, renderPads, renderControls, flashPad, createDisplay, targetSlot, stepForPad } from './ui.js';
import { createSequencer, emptyPattern, TRACKS } from './sequencer.js';
import { onInput } from './input/bus.js';
import { attachTouch } from './input/touch.js';
import { attachKeyboard } from './input/keyboard.js';

const MIN_RECORD_SECONDS = 0.05;
const HOLD_TO_DELETE_MS = 1000;
const MODES = ['smp', 'drum', 'key', 'seq'];
const MIN_BPM = 40;
const MAX_BPM = 240;
const MIN_NOTE = 24; // C1
const MAX_NOTE = 108; // C8

const state = {
  mode: 'drum', // 'smp' | 'drum' | 'key' | 'seq'
  track: 0, // 0-7
  selected: 0, // SMP/DRUMで選んでいるスロット 0-15
  octaves: new Array(TRACKS).fill(0),
  slots: new Array(16).fill(null),
  recording: false, // マイク録音中
  recSeconds: 0,
  recLevel: 0,
  lastNote: null,
  latency: null,
  holdProgress: null, // ●長押し中の進み 0-1（長押ししていないときは null）
  holdLabel: '',
  message: '',
  // シーケンサー
  bpm: 120,
  pattern: emptyPattern(),
  playing: false,
  armed: false, // KEY/DRUMで弾いた音をパターンに録る
  seqStep: null, // SEQモードで選んでいるステップ 0-15
  seqNote: BASE_NOTE, // SEQモードで空きのステップに入れる音
  playStep: -1, // 今聞こえているステップ
};

const padsEl = document.getElementById('pads');
const controlsEl = document.getElementById('controls');
const canvas = document.getElementById('display');
const overlay = document.getElementById('start');

const pads = buildPads(padsEl);
const display = createDisplay(canvas);
const seq = createSequencer({
  getSlot: (track) => state.slots[track],
  getPattern: () => state.pattern,
  getBpm: () => state.bpm,
});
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
    updateHold();
    state.playStep = seq.visibleStep();
    renderPads(pads, state);
    renderControls(controlsEl, state);
    const heads = state.recording ? [] : playheads(state.slots[targetSlot(state)]);
    display.draw(state, heads);
    // 鳴っている間・再生中・長押し中は毎フレーム描き直す
    if (heads.length || state.holdProgress != null || state.playing) render();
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

// 保存はまとめて少し遅らせる（BPMを長押しで変えている間に何度も書かないため）
let persistTimer = 0;
function persistState() {
  clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    saveState({
      mode: state.mode,
      track: state.track,
      selected: state.selected,
      octaves: state.octaves,
      bpm: state.bpm,
      pattern: state.pattern,
      seqNote: state.seqNote,
    }).catch(() => {});
  }, 300);
}

// ---- 入力 ----
onInput((ev) => {
  if (!started) return;
  if (ev.type === 'pad') {
    if (ev.action === 'down') padDown(ev.index, ev.velocity);
    else padUp(ev.index);
  } else if (ev.type === 'button') {
    if (ev.name === 'transport') transport(ev.action);
    else if (ev.action === 'down') buttonDown(ev.name);
    else buttonUp(ev.name);
  }
});

function padDown(i, velocity = 1) {
  flashPad(pads, i, true);

  if (state.mode === 'seq') {
    editStep(stepForPad(i));
    return;
  }

  if (state.mode === 'key') {
    const slot = state.slots[state.track];
    if (!slot) return;
    const note = keyNote(i, state.octaves[state.track]);
    stopTagged(`key${i}`, 0.01);
    play(slot, { rate: rateFor(note, slot.root), gain: velocity, tag: `key${i}` });
    state.lastNote = note;
    state.seqNote = note;
    if (state.armed) seq.record(state.track, note);
    render();
    return;
  }

  if (state.mode === 'smp') {
    if (state.recording) return; // 録音中は録音先を変えない
    if (hold && hold.target.kind === 'sample' && hold.target.index !== i) cancelHold();
    state.selected = i;
    if (i < TRACKS) state.track = i;
    persistState();
  } else {
    state.selected = i;
  }
  const slot = state.slots[i];
  if (slot) play(slot, { gain: velocity, tag: `pad${i}` });
  // DRUMでパッド1〜8を叩くと、そのトラックに元の高さで録る
  if (state.mode === 'drum' && state.armed && i < TRACKS) {
    seq.record(i, slot ? slot.root : BASE_NOTE);
  }
  render();
}

function padUp(i) {
  flashPad(pads, i, false);
  // KEYモードは指を離したら止める（DRUMは最後まで鳴らす）
  stopTagged(`key${i}`, 0.04);
}

// ---- SEQモードのステップ編集 ----
// 空きをタップ → 「次の音」を入れて選ぶ。入っているステップをタップ → 選ぶ。選んでいるステップをもう一度 → 消す。
function editStep(step) {
  const row = state.pattern[state.track];
  if (row[step] == null) {
    row[step] = state.seqNote;
    state.seqStep = step;
    preview(row[step]);
  } else if (state.seqStep === step) {
    row[step] = null;
    state.seqStep = null;
  } else {
    state.seqStep = step;
    state.seqNote = row[step];
    preview(row[step]);
  }
  persistState();
  render();
}

// SEQモードの NOTE−/NOTE+。選んでいるステップ（なければ「次の音」）を半音ずつ動かす
function shiftNote(delta) {
  const row = state.pattern[state.track];
  const clamp = (n) => Math.min(MAX_NOTE, Math.max(MIN_NOTE, n));
  if (state.seqStep != null && row[state.seqStep] != null) {
    row[state.seqStep] = clamp(row[state.seqStep] + delta);
    state.seqNote = row[state.seqStep];
  } else {
    state.seqNote = clamp(state.seqNote + delta);
  }
  preview(state.seqNote);
  persistState();
}

function preview(note) {
  const slot = state.slots[state.track];
  if (!slot) return;
  stopTagged('preview', 0.01);
  play(slot, { rate: rateFor(note, slot.root), tag: 'preview' });
}

// ---- ボタン ----
// BPMとSEQモードのNOTEは押し続けると連続で変わる
let repeat = null;

function buttonDown(name) {
  doButton(name);
  const kind = name.split(':')[0];
  if (kind === 'bpm' || (kind === 'oct' && state.mode === 'seq')) {
    stopRepeat();
    repeat = { name, timer: 0 };
    repeat.timer = setTimeout(() => {
      if (!repeat) return;
      repeat.timer = setInterval(() => doButton(name), 70);
    }, 400);
  }
}

function buttonUp(name) {
  if (repeat && repeat.name === name) stopRepeat();
}

function stopRepeat() {
  if (!repeat) return;
  clearTimeout(repeat.timer);
  clearInterval(repeat.timer);
  repeat = null;
}

function doButton(name) {
  const [kind, arg] = name.split(':');
  if (kind === 'mode') {
    if (state.recording || !MODES.includes(arg)) return;
    cancelHold();
    state.mode = arg;
    state.lastNote = null;
    if (arg === 'smp' || arg === 'seq') state.armed = false;
    persistState();
  } else if (kind === 'play') {
    togglePlay();
  } else if (kind === 'track') {
    if (state.recording) return;
    cancelHold();
    state.track = Math.min(TRACKS - 1, Math.max(0, state.track + Number(arg)));
    if (state.mode === 'smp') state.selected = state.track;
    state.lastNote = null;
    state.seqStep = null;
    persistState();
  } else if (kind === 'oct') {
    if (state.mode === 'seq') {
      shiftNote(Number(arg));
    } else {
      state.octaves[state.track] = clampOctave(state.octaves[state.track] + Number(arg));
      persistState();
    }
  } else if (kind === 'bpm') {
    state.bpm = Math.min(MAX_BPM, Math.max(MIN_BPM, state.bpm + Number(arg)));
    persistState();
  }
  render();
}

async function togglePlay() {
  if (seq.isPlaying()) {
    seq.stop();
    state.playing = false;
  } else {
    try {
      await resume();
    } catch (err) {
      console.error(err);
    }
    seq.start();
    state.playing = true;
  }
  render();
}

// ---- ●ボタン ----
// タップ: SMPではマイク録音、KEY/DRUMでは弾いた音をパターンに録る準備（赤くなる）。
// 1秒長押し: SMPではパッドの音を消す、SEQでは今のトラックのパターンを消す。
// マイク録音中は押した瞬間に止める。そうでないときは、離したときにタップか長押しかを見分ける。
let hold = null; // { target: { kind: 'sample' | 'track', index }, startedAt, timer, done }

function holdTarget() {
  if (state.mode === 'smp') return { kind: 'sample', index: state.selected };
  if (state.mode === 'seq') return { kind: 'track', index: state.track };
  return null;
}

function hasContent(target) {
  if (!target) return false;
  if (target.kind === 'sample') return !!state.slots[target.index];
  return state.pattern[target.index].some((n) => n != null);
}

function transport(action) {
  if (action === 'down') {
    if (state.mode === 'smp' && (isRecording() || state.recording)) {
      toggleRecording();
      return;
    }
    cancelHold();
    const target = holdTarget();
    hold = { target, startedAt: performance.now(), done: false, timer: 0 };
    if (hasContent(target)) {
      hold.timer = setTimeout(() => {
        if (!hold) return;
        hold.done = true;
        clearTarget(hold.target);
      }, HOLD_TO_DELETE_MS);
    }
    render();
  } else if (hold) {
    const wasTap = !hold.done && performance.now() - hold.startedAt < HOLD_TO_DELETE_MS;
    cancelHold();
    if (wasTap) tapTransport();
    render();
  }
}

function tapTransport() {
  if (state.mode === 'smp') {
    toggleRecording();
  } else if (state.mode === 'key' || state.mode === 'drum') {
    state.armed = !state.armed;
  } else if (state.mode === 'seq') {
    showMessage(`●長押しでTR${state.track + 1}を消去`);
  }
}

function cancelHold() {
  if (!hold) return;
  clearTimeout(hold.timer);
  hold = null;
  state.holdProgress = null;
}

// 長押しの進み具合を画面用に更新する（消すものがないときは出さない）
function updateHold() {
  if (!hold || hold.done || !hasContent(hold.target)) {
    state.holdProgress = null;
    return;
  }
  state.holdProgress = Math.min(1, (performance.now() - hold.startedAt) / HOLD_TO_DELETE_MS);
  state.holdLabel = hold.target.kind === 'sample' ? '長押しで削除' : `長押しでTR${hold.target.index + 1}を消去`;
}

function clearTarget(target) {
  state.holdProgress = null;
  if (target.kind === 'sample') {
    removeSample(target.index);
  } else {
    state.pattern[target.index].fill(null);
    state.seqStep = null;
    persistState();
    showMessage(`TR${target.index + 1}のパターンを消しました`);
  }
}

async function removeSample(index) {
  const slot = state.slots[index];
  if (!slot) return;
  stopSample(slot);
  state.slots[index] = null;
  showMessage(`S${String(index + 1).padStart(2, '0')}を消しました`);
  try {
    await deleteSlot(index);
  } catch (err) {
    console.error(err);
    showMessage('削除を保存できませんでした');
  }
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
  if (!started || state.mode !== 'smp' || state.recording) return;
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
      const mode = saved.mode === 'rec' ? 'smp' : saved.mode; // 前の版の名前
      if (MODES.includes(mode)) state.mode = mode;
      if (Number.isInteger(saved.track)) state.track = Math.min(TRACKS - 1, Math.max(0, saved.track));
      if (Number.isInteger(saved.selected)) state.selected = Math.min(15, Math.max(0, saved.selected));
      if (Array.isArray(saved.octaves)) {
        state.octaves = state.octaves.map((_, i) => clampOctave(Number(saved.octaves[i]) || 0));
      }
      if (Number.isFinite(saved.bpm)) state.bpm = Math.min(MAX_BPM, Math.max(MIN_BPM, Math.round(saved.bpm)));
      if (Number.isInteger(saved.seqNote)) state.seqNote = Math.min(MAX_NOTE, Math.max(MIN_NOTE, saved.seqNote));
      if (Array.isArray(saved.pattern)) {
        state.pattern = emptyPattern().map((row, t) =>
          row.map((_, s) => {
            const n = saved.pattern[t]?.[s];
            return Number.isInteger(n) && n >= MIN_NOTE && n <= MAX_NOTE ? n : null;
          })
        );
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
