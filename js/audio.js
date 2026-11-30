// 音源エンジン。AudioContext、ボイス管理（最大16音）、サンプル再生。
let ctx = null;
let master = null;

const MAX_VOICES = 16;
const voices = []; // 古い順

export function getContext() {
  if (!ctx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    ctx = new AC({ latencyHint: 'interactive' });
    master = ctx.createGain();
    master.gain.value = 0.9;
    master.connect(ctx.destination);
  }
  return ctx;
}

/** ブラウザの決まりで、最初のタップの中で呼ぶ必要がある */
export async function resume() {
  const c = getContext();
  if (c.state !== 'running') await c.resume();
}

/** 端末ごとの遅れ（ミリ秒）。outputLatency は未対応の端末では0 */
export function latencyMs() {
  const c = getContext();
  return {
    base: (c.baseLatency || 0) * 1000,
    output: (c.outputLatency || 0) * 1000,
  };
}

/** 音が耳に届くまでの遅れ（秒）。画面の表示や録るタイミングをこの分だけ戻して合わせる */
export function outputLag() {
  if (!ctx) return 0;
  return (ctx.baseLatency || 0) + (ctx.outputLatency || 0);
}

/** PCM（モノラル Float32Array）から AudioBuffer を作る */
export function makeBuffer(data, sampleRate) {
  const c = getContext();
  const buf = c.createBuffer(1, Math.max(1, data.length), sampleRate);
  buf.copyToChannel(data, 0);
  return buf;
}

/**
 * サンプルを鳴らす。sample = { buffer, start, end }（start/endは秒）
 * rate は再生速度（音程）。tag をつけると stopTagged で止められる。
 * when に AudioContext の時刻を渡すと、その時刻に鳴るよう予約する（シーケンサー用）。
 */
export function play(sample, { rate = 1, gain = 1, tag = null, when = null } = {}) {
  const c = getContext();
  if (voices.length >= MAX_VOICES) stopVoice(voices[0], 0.005);

  const dur = sample.buffer.duration;
  const start = Math.min(Math.max(0, sample.start), dur);
  const end = Math.min(Math.max(start + 0.001, sample.end), dur);

  const src = c.createBufferSource();
  src.buffer = sample.buffer;
  src.playbackRate.value = rate;

  const g = c.createGain();
  src.connect(g).connect(master);

  // 2msのフェードインでプチッという音を防ぐ
  const t = Math.max(c.currentTime, when ?? 0);
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(gain, t + 0.002);
  // start の第3引数は「バッファ上の秒数」なので、再生速度を変えても切り出し範囲は同じ
  src.start(t, start, end - start);

  const voice = { src, g, tag, sample, t0: t, start, end, rate, level: gain, stopAt: null };
  voices.push(voice);
  src.onended = () => {
    removeVoice(voice);
    src.disconnect();
    g.disconnect();
  };
  return voice;
}

/**
 * 音を止める。at に未来の時刻を渡すと、その時刻に止まるよう予約する
 * （シーケンサーで同じトラックの前の音を、次の音の頭で切るため）。
 */
export function stopVoice(voice, release = 0.03, at = null) {
  if (!voice) return;
  const c = getContext();
  if (at != null && at > c.currentTime) {
    const p = voice.g.gain;
    p.cancelScheduledValues(at);
    p.setValueAtTime(voice.level, at);
    p.linearRampToValueAtTime(0, at + release);
    try {
      voice.src.stop(at + release + 0.01);
    } catch {
      // すでに止まっている
    }
    voice.stopAt = at;
    return;
  }
  const t = c.currentTime;
  const p = voice.g.gain;
  p.cancelScheduledValues(t);
  p.setValueAtTime(p.value, t);
  p.linearRampToValueAtTime(0, t + release);
  try {
    voice.src.stop(t + release + 0.01);
  } catch {
    // すでに止まっている
  }
  removeVoice(voice);
}

/** そのサンプルを鳴らしている音を全部止める（削除するとき） */
export function stopSample(sample, release = 0.02) {
  for (const v of [...voices]) if (v.sample === sample) stopVoice(v, release);
}

export function stopTagged(tag, release = 0.03) {
  for (const v of [...voices]) if (v.tag === tag) stopVoice(v, release);
}

/**
 * そのサンプルを今鳴らしている位置（サンプル内の秒）の一覧。波形に再生位置を描くため。
 * 端末の出力の遅れの分だけ戻して、耳に聞こえている位置に合わせる。
 */
export function playheads(sample) {
  if (!ctx || !sample) return [];
  const heard = ctx.currentTime - outputLag();
  const out = [];
  for (const v of voices) {
    if (v.sample !== sample) continue;
    if (heard < v.t0 || (v.stopAt != null && heard > v.stopAt)) continue; // まだ鳴っていない・もう止めた
    const pos = v.start + (heard - v.t0) * v.rate;
    if (pos < v.end) out.push(pos);
  }
  return out;
}

function removeVoice(voice) {
  const i = voices.indexOf(voice);
  if (i >= 0) voices.splice(i, 1);
}
