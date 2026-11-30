// マイク録音。AudioWorklet で生PCMを取り、止めたらノーマライズして返す。
import { getContext } from './audio.js';

export const MAX_SECONDS = 120;

let workletLoaded = false;
let session = null;

export function isSupported() {
  return !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia && window.AudioWorkletNode);
}

/**
 * 録音を始める。onProgress(level 0-1, seconds) が随時呼ばれる。
 * onLimit は最大時間に達したときに呼ばれる（呼ばれたら stopRecording すること）。
 */
export async function startRecording({ onProgress, onLimit } = {}) {
  const ctx = getContext();
  if (!workletLoaded) {
    await ctx.audioWorklet.addModule(new URL('./recorder-worklet.js', import.meta.url));
    workletLoaded = true;
  }

  // フィールド録音なので、通話向けの加工はすべて切る
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
      channelCount: 1,
    },
  });

  const source = ctx.createMediaStreamSource(stream);
  const node = new AudioWorkletNode(ctx, 'recorder', { numberOfInputs: 1, numberOfOutputs: 1 });
  // 出力をつながないと処理されない端末があるので、無音でdestinationにつなぐ
  const mute = ctx.createGain();
  mute.gain.value = 0;
  source.connect(node).connect(mute).connect(ctx.destination);

  const maxFrames = MAX_SECONDS * ctx.sampleRate;
  const s = { stream, source, node, mute, chunks: [], frames: 0, sampleRate: ctx.sampleRate, done: null };
  s.done = new Promise((resolve) => {
    node.port.onmessage = (e) => {
      if (e.data === 'done') {
        resolve();
        return;
      }
      if (s.frames >= maxFrames) return;
      const chunk = e.data;
      s.chunks.push(chunk);
      s.frames += chunk.length;
      onProgress?.(peak(chunk), s.frames / s.sampleRate);
      if (s.frames >= maxFrames) onLimit?.();
    };
  });
  session = s;
}

export function isRecording() {
  return session !== null;
}

/** 録音を止めて { data: Float32Array, sampleRate, start, end } を返す（start/endは秒） */
export async function stopRecording() {
  const s = session;
  if (!s) return null;
  session = null;

  s.node.port.postMessage('stop');
  await s.done;
  s.stream.getTracks().forEach((t) => t.stop());
  s.source.disconnect();
  s.node.disconnect();
  s.mute.disconnect();

  const data = new Float32Array(s.frames);
  let offset = 0;
  for (const c of s.chunks) {
    data.set(c.subarray(0, Math.min(c.length, data.length - offset)), offset);
    offset += c.length;
    if (offset >= data.length) break;
  }

  normalize(data);
  const { start, end } = detectRegion(data, s.sampleRate);
  return { data, sampleRate: s.sampleRate, start, end };
}

function peak(arr) {
  let p = 0;
  for (let i = 0; i < arr.length; i++) {
    const v = Math.abs(arr[i]);
    if (v > p) p = v;
  }
  return p;
}

/** ピークを -1dBFS にそろえる */
export function normalize(data) {
  const p = peak(data);
  if (p < 1e-4) return;
  const gain = 0.891 / p;
  for (let i = 0; i < data.length; i++) data[i] *= gain;
}

/** 前後の無音をざっくり除いた開始点・終了点（秒）。あとで指で直せる */
export function detectRegion(data, sampleRate, threshold = 0.03) {
  const len = data.length;
  if (len === 0) return { start: 0, end: 0 };
  let first = 0;
  while (first < len && Math.abs(data[first]) < threshold) first++;
  let last = len - 1;
  while (last > first && Math.abs(data[last]) < threshold) last--;
  if (first >= len) return { start: 0, end: len / sampleRate };
  const pre = Math.round(0.005 * sampleRate);
  const post = Math.round(0.05 * sampleRate);
  return {
    start: Math.max(0, first - pre) / sampleRate,
    end: Math.min(len, last + post) / sampleRate,
  };
}
