import { describe, expect, it } from 'vitest';
import { translator } from '../i18n';
import { readBrowserProjectFile } from '../project/storage';
import { midiFile } from './export';
import { importMidi } from './midiImport';
import { blankScore } from './score';

function variable(value: number): number[] {
  return value < 128 ? [value] : [...variable(value >> 7).map(byte => byte | 0x80), value & 0x7f];
}
function fixture(events: number[], ppq = 96, format = 0) {
  const size = events.length + 4;
  return Uint8Array.from([
    77, 84, 104, 100, 0, 0, 0, 6, 0, format, 0, 1, ppq >> 8, ppq & 255,
    77, 84, 114, 107, 0, 0, size >> 8, size & 255, ...events, 0, 0xff, 0x2f, 0,
  ]);
}

describe('MIDI import', () => {
  it('round-trips the editable notes, key, tempo, and named piano staves with trailing rests', async () => {
    const score = blankScore(translator('en'));
    score.bpm = 92;
    score.key = 'Gm';
    score.meter = '3/4';
    score.tracks[0].measures[0].push({ start: 0, duration: 720, pitches: [65, 69, 72] });
    const bytes = midiFile(score);
    const file = new File([Uint8Array.from(bytes)], 'First study.MIDI', { type: 'audio/midi' });
    const workspace = await readBrowserProjectFile(file, translator('en'));
    expect(workspace).toMatchObject({ file: null, dirty: true, project: { score: { title: 'First study', bpm: 92, key: 'Gm', meter: '3/4' } } });
    expect(workspace.notice).toBeUndefined();
    const [right, left] = workspace.project.score.tracks;
    expect(right.pianoPair).toEqual(left.pianoPair);
    expect(right.pianoPair).toBeTruthy();
    expect([right.clef, left.clef]).toEqual(['treble', 'bass']);
    expect(right.measures).toEqual(score.tracks[0].measures);
    expect(left.measures).toEqual(score.tracks[1].measures);
  });

  it('reads running status and splits overlapping piano notes and a drum channel in a type 0 file', () => {
    const bytes = fixture([
      0, 0x90, 60, 80, 0, 48, 84,
      48, 48, 0, 48, 60, 0,
      0, 0x99, 35, 60, 24, 35, 0,
    ]);
    const { score, warnings } = importMidi(bytes, 'Two voices.mid');
    expect(score.tracks).toHaveLength(3);
    const [right, left, drums] = score.tracks;
    expect(right.pianoPair).toEqual(left.pianoPair);
    expect(right.measures[0]).toEqual([{ start: 0, duration: 480, pitches: [60] }]);
    expect(left.measures[0]).toEqual([{ start: 0, duration: 240, pitches: [48] }]);
    expect(drums).toMatchObject({ instrument: 'drums', measures: [[{ start: 480, duration: 120, pitches: [36] }]] });
    expect(warnings).toEqual(['超出音域或未支持的鼓音已跳过或映射到近似音色']);
  });

  it('makes off-grid attacks, overlapping durations, and barline splits explicit', () => {
    const bytes = fixture([
      15, 0x90, 65, 80, ...variable(240), 0x90, 67, 76,
      ...variable(237), 0x80, 65, 0, 11, 0x80, 67, 0,
      ...variable(1177), 0x90, 69, 80, ...variable(480), 0x80, 69, 0,
    ], 480);
    const { score, warnings } = importMidi(bytes, 'Timing.mid', translator('en'));
    expect(score.tracks[0].measures).toEqual([
      [
        { start: 0, duration: 240, pitches: [65] },
        { start: 240, duration: 240, pitches: [67] },
        { start: 1680, duration: 240, pitches: [69] },
      ],
      [{ start: 0, duration: 240, pitches: [69] }],
    ]);
    expect(warnings).toEqual([
      'Notes were snapped to the closest sixteenth-note grid positions',
      'Overlapping or uneven note lengths on a staff were shortened',
      'Long notes were split into supported durations',
    ]);
  });

  it('rejects incompatible time bases, real tempo changes and incomplete tracks', () => {
    expect(() => importMidi(fixture([], 0xe728), 'SMPTE.mid')).toThrow('仅支持按拍计时');
    expect(() => importMidi(fixture([], 96, 2), 'Patterns.mid')).toThrow('仅支持按拍计时');
    expect(() => importMidi(fixture([96, 0xff, 0x51, 3, 0x06, 0x1a, 0x80]), 'Tempo changes.mid')).toThrow('当前版本支持全曲固定速度');
    const valid = fixture([0, 0x90, 60, 75, 96, 60, 0]);
    expect(() => importMidi(valid.subarray(0, valid.length - 1), 'Partial.mid')).toThrow('MIDI 文件格式无效或不完整');
  });
});
