import { describe, expect, it } from 'vitest';
import { translator } from '../i18n';
import { readBrowserProjectFile } from '../project/storage';
import { midiFile, musicXml } from './export';
import { importMidi } from './midiImport';
import { blankScore, newTrack, trackClef, withInstrument, type Instrument } from './score';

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
  it('round-trips the audible mix as channel controls without deleting the other parts', () => {
    const score = blankScore();
    const [right, left] = score.tracks;
    right.measures[0] = [{ start: 0, duration: 480, pitches: [64] }];
    left.measures[0] = [{ start: 0, duration: 480, pitches: [48] }];
    const drums = newTrack('drums', right.measures.length);
    drums.measures[0] = [{ start: 0, duration: 480, pitches: [36] }];
    right.volume = 43;
    right.pan = -100;
    right.solo = true;
    left.pan = 100;
    const { score: result, warnings } = importMidi(midiFile({ ...score, tracks: [right, left, drums] }), 'Mixed.mid');
    expect(warnings).toEqual([]);
    expect(result.tracks[0]).toMatchObject({ volume: 43, pan: -100, measures: right.measures });
    expect(result.tracks[1]).toMatchObject({ volume: 0, pan: 100, measures: left.measures });
    expect(result.tracks[2]).toMatchObject({ volume: 0, measures: drums.measures });
  });

  it('preserves the bundled instrument programs and their score pitches through MIDI export', () => {
    const voices: [Instrument, number, number][] = [
      ['steel-guitar', 25, 64], ['electric-bass', 33, 28], ['cello', 42, 36],
      ['flute', 73, 72], ['marimba', 12, 60], ['electric-piano', 4, 61],
      ['clean-guitar', 27, 64], ['strings', 48, 64], ['pad', 89, 60],
    ];
    const tracks = voices.map(([instrument, program, pitch]) => {
      const note = [0, 0x90, pitch, 84, 96, 0x80, pitch, 0];
      const fromMidi = importMidi(fixture([0, 0xc0, program, ...note]), 'Instrument.mid');
      expect(fromMidi.score.tracks[0].instrument).toBe(instrument);
      expect(fromMidi.warnings).toEqual([]);
      const track = newTrack(instrument, 1);
      track.measures[0] = [{ start: 0, duration: 480, pitches: [pitch] }];
      return track;
    });
    const reopened = importMidi(midiFile({ ...blankScore(), tracks }), 'Instruments.mid');
    expect(reopened.warnings).toEqual([]);
    expect(reopened.score.tracks.map(track => [track.instrument, track.measures])).toEqual(
      tracks.map(track => [track.instrument, track.measures]),
    );
    expect(reopened.score.tracks.map(trackClef)).toEqual(
      ['treble', 'bass', 'bass', 'treble', 'treble', 'treble', 'treble', 'treble', 'treble'],
    );
  });

  it('changes both piano hands to electric piano and preserves the pair on reimport', () => {
    const score = blankScore();
    score.tracks[0].measures[0] = [{ start: 0, duration: 480, pitches: [65] }];
    score.tracks[1].measures[0] = [{ start: 240, duration: 480, pitches: [45] }];
    const edited = withInstrument(score, score.tracks[1].id, 'electric-piano');
    expect(edited.tracks.map(track => track.instrument)).toEqual(['electric-piano', 'electric-piano']);
    expect(edited.tracks[0].pianoPair).toBe(score.tracks[0].pianoPair);
    const { score: reopened } = importMidi(midiFile(edited), 'Electric piano.mid');
    expect(reopened.tracks.map(track => track.instrument)).toEqual(['electric-piano', 'electric-piano']);
    expect(reopened.tracks[0].pianoPair).toBeTruthy();
    expect(reopened.tracks[1].pianoPair).toBe(reopened.tracks[0].pianoPair);
    expect(reopened.tracks.map(track => track.measures)).toEqual(edited.tracks.map(track => track.measures));
  });

  it('keeps the new tom and cymbal MIDI keys distinct', () => {
    const pitches = [45, 50, 49, 51];
    const drums = newTrack('drums', 1);
    drums.measures[0] = pitches.map((pitch, beat) => ({ start: beat * 480, duration: 480, pitches: [pitch] }));
    const { score, warnings } = importMidi(midiFile({ ...blankScore(), tracks: [drums] }), 'Kit.mid');
    expect(warnings).toEqual([]);
    expect(score.tracks[0]).toMatchObject({ instrument: 'drums', measures: drums.measures });
    const xml = musicXml({ ...score, tracks: [newTrack('pad', 1), drums] });
    for (const key of pitches) {
      expect(xml).toContain(`<instrument id="P2-D${key}"/>`);
    }
  });

  it('retains the pitches when a supported MIDI program exceeds its sampled range', () => {
    const bytes = fixture([0, 0xc0, 33, 0, 0x90, 64, 84, 96, 0x80, 64, 0]);
    const { score, warnings } = importMidi(bytes, 'Wide bass.mid');
    expect(score.tracks[0]).toMatchObject({ instrument: 'piano', measures: [[{ start: 0, duration: 480, pitches: [64] }]] });
    expect(warnings).toEqual(['未支持的乐器音色已映射到钢琴或尼龙弦吉他']);
  });

  it('round-trips the full measure limit and distinct velocities in a late chord', () => {
    const score = blankScore();
    const lastBar = 255;
    for (const track of score.tracks) track.measures = Array.from({ length: lastBar + 1 }, () => []);
    score.tracks[0].measures[lastBar] = [{ start: 0, duration: 480, pitches: [60, 67], velocities: [37, 109] }];
    const { score: result, warnings } = importMidi(midiFile(score), 'Long study.mid');
    expect(warnings).toEqual([]);
    expect(result.tracks[0].measures).toHaveLength(256);
    expect(result.tracks[0].measures[lastBar]).toEqual(score.tracks[0].measures[lastBar]);
  });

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
    expect(right.measures[0]).toEqual([{ start: 0, duration: 480, pitches: [60], velocities: [80] }]);
    expect(left.measures[0]).toEqual([{ start: 0, duration: 240, pitches: [48] }]);
    expect(drums).toMatchObject({ instrument: 'drums', measures: [[{ start: 480, duration: 120, pitches: [36], velocities: [60] }]] });
    expect(warnings).toEqual(['超出音域或未支持的鼓音已跳过或映射到近似音色']);
  });

  it('quantizes the input and keeps independent overlapping durations and barline ties', () => {
    const bytes = fixture([
      15, 0x90, 65, 80, ...variable(240), 0x90, 67, 76,
      ...variable(237), 0x80, 65, 0, 11, 0x80, 67, 0,
      ...variable(1177), 0x90, 69, 80, ...variable(480), 0x80, 69, 0,
    ], 480);
    const { score, warnings } = importMidi(bytes, 'Timing.mid', translator('en'));
    expect(score.tracks[0].measures).toEqual([
      [
        { start: 0, duration: 480, pitches: [65], voice: 2, velocities: [80] },
        { start: 240, duration: 240, pitches: [67], velocities: [76] },
        { start: 1680, duration: 240, pitches: [69], velocities: [80] },
      ],
      [{ start: 0, duration: 240, pitches: [69], tieFromPrevious: [69], velocities: [80] }],
    ]);
    expect(warnings).toEqual([
      'Notes were snapped to the closest sixteenth-note grid positions',
    ]);
  });

  it('keeps a two-bar bass sustain under short notes on one staff through MIDI export and re-import', () => {
    const bytes = fixture([
      0, 0x90, 48, 84, 0, 0x90, 55, 76,
      ...variable(240), 0x80, 55, 0, ...variable(240), 0x90, 57, 76,
      ...variable(240), 0x80, 57, 0, ...variable(1680), 0x80, 48, 0,
    ], 480);
    const { score, warnings } = importMidi(bytes, 'Lower study.mid');
    expect(warnings).toEqual([]);
    expect(score.tracks).toHaveLength(1);
    expect(score.tracks[0].clef).toBe('bass');
    expect(score.tracks[0].measures).toEqual([
      [
        { start: 0, duration: 240, pitches: [55], velocities: [76] },
        { start: 0, duration: 1920, pitches: [48], voice: 2 },
        { start: 480, duration: 240, pitches: [57], velocities: [76] },
      ],
      [{ start: 0, duration: 480, pitches: [48], voice: 2, tieFromPrevious: [48] }],
    ]);
    expect(importMidi(midiFile(score), 'Exported study.mid').score.tracks[0].measures).toEqual(score.tracks[0].measures);
  });

  it('simplifies only the passage that needs more than two independent voices', () => {
    const { score, warnings } = importMidi(fixture([
      0, 0x90, 48, 80, 0, 50, 80, 0, 52, 80,
      24, 52, 0, 24, 50, 0, 48, 48, 0,
      96, 0x90, 48, 80, 0, 55, 80, 24, 55, 0, 72, 48, 0,
    ]), 'Three durations.mid', translator('en'));
    expect(warnings).toEqual(['Some MIDI passages exceed two simultaneous voices, so their durations were simplified']);
    expect(score.tracks[0].measures[0][0].pitches).toEqual([48, 50, 52]);
    expect(score.tracks[0].measures[0].slice(1)).toEqual([
      { start: 960, duration: 120, pitches: [55], velocities: [80] },
      { start: 960, duration: 480, pitches: [48], voice: 2, velocities: [80] },
    ]);
  });

  it('keeps MIDI tempo marks on and between notated beats', () => {
    const score = blankScore();
    score.bpm = 120;
    score.tempoChanges = [{ tick: 1110, bpm: 96 }, { tick: 1920, bpm: 72 }];
    const loaded = importMidi(midiFile(score), 'Tempo changes.mid').score;
    expect(loaded.bpm).toBe(120);
    expect(loaded.tempoChanges).toEqual(score.tempoChanges);
    const delayed = importMidi(fixture([96, 0xff, 0x51, 3, 0x06, 0x1a, 0x80]), 'Delayed tempo.mid').score;
    expect(delayed.bpm).toBe(120);
    expect(delayed.tempoChanges).toEqual([{ tick: 480, bpm: 150 }]);
  });

  it('preserves enharmonic and minor MIDI key signatures', () => {
    for (const key of ['C#', 'Cb', 'Abm', 'A#m', 'E'] as const) {
      const score = { ...blankScore(), key };
      const result = importMidi(midiFile(score), 'Key signature.mid');
      expect(result.score.key).toBe(key);
      expect(result.warnings).toEqual([]);
    }
  });

  it('preserves CC64 on both piano hands without lengthening the written notes', () => {
    const score = blankScore();
    for (const [index, track] of score.tracks.entries()) {
      track.measures[0] = [{ start: 0, duration: 120, pitches: [index ? 48 : 67], velocities: [index ? 28 : 112] }];
      track.pedal = [{ start: 0, end: 715 }, { start: 715, end: 2160 }];
    }
    const result = importMidi(midiFile(score), 'Piano pedal.mid');
    for (const [index, track] of result.score.tracks.entries()) {
      expect(track.pedal).toEqual(score.tracks[index].pedal);
      expect(track.measures[0]).toEqual(score.tracks[index].measures[0]);
    }
    expect(result.warnings).toEqual([]);
  });

  it('rejects incompatible time bases and incomplete tracks', () => {
    expect(() => importMidi(fixture([], 0xe728), 'SMPTE.mid')).toThrow('仅支持按拍计时');
    expect(() => importMidi(fixture([], 96, 2), 'Patterns.mid')).toThrow('仅支持按拍计时');
    const valid = fixture([0, 0x90, 60, 75, 96, 60, 0]);
    expect(() => importMidi(valid.subarray(0, valid.length - 1), 'Partial.mid')).toThrow('MIDI 文件格式无效或不完整');
  });
});
