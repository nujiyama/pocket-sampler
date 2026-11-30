// ステップシーケンサー。8トラック×16ステップ。
// パターンは pattern[トラック][ステップ] = 音の高さ（MIDIノート番号、60がC4）か null（休み）。
// トラック n はスロット n の音を使い、トラックごとに1音ずつ鳴らす（次の音が来たら前の音を切る）。
//
// タイミングは「先読みスケジューラー」: 25msごとに、0.12秒先までの音を
// AudioContext の時刻で予約する。setTimeout の揺れが音のずれにならない。
import { getContext, play, stopVoice, stopTagged, outputLag } from './audio.js';
import { rateFor } from './pitch.js';

export const TRACKS = 8;
export const STEPS = 16;
const LOOKAHEAD = 0.12;
const TICK_MS = 25;
const TAG = 'seq';

export function emptyPattern() {
  return Array.from({ length: TRACKS }, () => new Array(STEPS).fill(null));
}

/** 16分音符1つの長さ（秒） */
export function stepDuration(bpm) {
  return 60 / bpm / 4;
}

/**
 * getSlot(track) → そのトラックの音（なければ null）
 * getPattern() → pattern
 * getBpm() → BPM
 */
export function createSequencer({ getSlot, getPattern, getBpm }) {
  let timer = 0;
  let playing = false;
  let nextAbs = 0; // 次に予約するステップ（最初から数えた通し番号）
  let nextTime = 0;
  const lastVoice = new Array(TRACKS).fill(null);
  const pending = new Map(); // `${track}:${abs}` → 予約済みでまだ鳴っていない音
  const skip = new Set(); // `${track}:${abs}` → 弾いて録った直後なので、次の1回だけ鳴らさない
  const marks = []; // { abs, time, dur } 予約したステップの時刻（今どこかを知るため）

  function schedule(abs, time, dur) {
    const pattern = getPattern();
    const step = abs % STEPS;
    for (let track = 0; track < TRACKS; track++) {
      const note = pattern[track][step];
      if (note == null) continue;
      const key = `${track}:${abs}`;
      if (skip.has(key)) {
        skip.delete(key);
        continue;
      }
      const slot = getSlot(track);
      if (!slot) continue;
      if (lastVoice[track]) stopVoice(lastVoice[track], 0.01, time);
      const v = play(slot, { rate: rateFor(note, slot.root), when: time, tag: TAG });
      lastVoice[track] = v;
      pending.set(key, v);
    }
    marks.push({ abs, time, dur });
    if (marks.length > 64) marks.shift();
  }

  function tick() {
    const c = getContext();
    const now = c.currentTime;
    for (const [key, v] of pending) if (v.t0 <= now) pending.delete(key);
    for (const key of skip) if (Number(key.split(':')[1]) < nextAbs - STEPS) skip.delete(key);
    // 画面を切り替えるなどでタイマーが止まっていたら、過ぎたステップはまとめて鳴らさずに飛ばす
    while (nextTime < now - 0.05) {
      nextAbs++;
      nextTime += stepDuration(getBpm());
    }
    while (nextTime < now + LOOKAHEAD) {
      const dur = stepDuration(getBpm());
      schedule(nextAbs, nextTime, dur);
      nextAbs++;
      nextTime += dur;
    }
  }

  /** 時刻 t（AudioContextの時刻）が、通し番号で何ステップ目のどこか（小数）。始まる前なら null */
  function positionAt(t) {
    for (let i = marks.length - 1; i >= 0; i--) {
      const m = marks[i];
      if (m.time <= t) return m.abs + (t - m.time) / m.dur;
    }
    if (marks.length && marks[0].abs === 0) {
      // 再生開始の直前に押したときは、最初のステップの手前として扱う
      const m = marks[0];
      return m.abs + (t - m.time) / m.dur;
    }
    return null;
  }

  return {
    isPlaying: () => playing,

    start() {
      if (playing) return;
      const c = getContext();
      playing = true;
      nextAbs = 0;
      nextTime = c.currentTime + 0.06;
      marks.length = 0;
      skip.clear();
      pending.clear();
      tick();
      timer = setInterval(tick, TICK_MS);
    },

    stop() {
      if (!playing) return;
      playing = false;
      clearInterval(timer);
      stopTagged(TAG, 0.03);
      lastVoice.fill(null);
      pending.clear();
      skip.clear();
      marks.length = 0;
    },

    /** 今、耳に聞こえているステップ（0-15）。止まっているときは -1 */
    visibleStep() {
      if (!playing) return -1;
      const heard = getContext().currentTime - outputLag();
      let found = -1;
      for (const m of marks) if (m.time <= heard) found = m.abs;
      return found < 0 ? -1 : found % STEPS;
    },

    /**
     * 弾いた音をパターンに録る（再生中だけ）。いちばん近いステップに合わせる。
     * 聞こえている音に合わせて弾くので、出力の遅れの分だけ戻した時刻で数える。
     * 戻り値は録ったステップ（0-15）。録れなかったら -1。
     */
    record(track, note) {
      if (!playing) return -1;
      const pos = positionAt(getContext().currentTime - outputLag());
      if (pos == null) return -1;
      const abs = Math.max(0, Math.round(pos));
      const step = abs % STEPS;
      getPattern()[track][step] = note;
      const key = `${track}:${abs}`;
      if (abs >= nextAbs) {
        // まだ予約していないステップ。今弾いた音と二重に鳴らないよう、次の1回は鳴らさない
        skip.add(key);
      } else if (pending.has(key)) {
        // 予約済みでまだ鳴っていない古い音は取り消す
        stopVoice(pending.get(key), 0.001);
        pending.delete(key);
      }
      return step;
    },
  };
}
