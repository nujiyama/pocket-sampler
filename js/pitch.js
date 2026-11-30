// 音程の計算はここに集める。後でスケールやチューニングを足すのもここ。
// 再生速度で音程を変えるローファイ方式: 半音n個上げると playbackRate = 2^(n/12)。

export const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

export const BASE_NOTE = 60; // C4
export const MIN_OCTAVE = -2;
export const MAX_OCTAVE = 2;

/** MIDIノート番号を「C4」のような名前にする */
export function noteName(note) {
  const pc = ((note % 12) + 12) % 12;
  return NOTE_NAMES[pc] + (Math.floor(note / 12) - 1);
}

/** KEYモードでパッド（左下が0）が鳴らすノート番号。16パッドで半音ずつ上がる */
export function keyNote(padIndex, octave = 0, base = BASE_NOTE) {
  return base + 12 * octave + padIndex;
}

/** 基準の高さ root のサンプルで note を鳴らすときの再生速度 */
export function rateFor(note, root = BASE_NOTE) {
  return Math.pow(2, (note - root) / 12);
}

export function clampOctave(octave) {
  return Math.min(MAX_OCTAVE, Math.max(MIN_OCTAVE, octave));
}
