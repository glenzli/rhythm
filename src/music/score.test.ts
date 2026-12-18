import { describe, expect, it } from 'vitest';
import { addPianoHand, applyProposal, barCount, barTicks, blankScore, exampleScore, insertPitchAt, moveEvent, removeTrack,
  slots, staffTracks, trackClef, validateScore, withInstrument, writeEvent, replacePitchAt, measureRange, clearMeasureRange, transposeMeasureRange } from './score';
import { midiFile, musicXml } from './export';
import { scoreSounds } from './playback';

describe('Rhythm score contract', () => {
  it('exports G minor with two flats and a raised F-sharp leading tone', () => {
    const score = { ...blankScore(), key: 'Gm' as const };
    const edited = writeEvent(score, { trackId: score.tracks[0].id, bar: 0, start: 0 }, 480, [66, 70]);
    const xml = musicXml(edited);
    expect(xml).toContain('<fifths>-2</fifths><mode>minor</mode>');
    expect(xml).toContain('<step>F</step><alter>1</alter><octave>4</octave>');
    expect(xml).toContain('<step>B</step><alter>-1</alter><octave>4</octave>');
  });
  it('validates the bundled sketch and keeps every measure aligned', () => {
    const score = validateScore(exampleScore());
    expect(barCount(score)).toBe(8);
    for (const track of score.tracks) {
      for (const measure of track.measures) expect(slots(measure, barTicks(score.meter)).reduce((sum, slot) => sum + slot.duration, 0)).toBe(1920);
    }
    expect(scoreSounds(score).some(event => event.instrument === 'drums')).toBe(false);
  });
  it('places notes in rests, rejects overlaps and preserves other measures', () => {
    const score = blankScore();
    const target = { trackId: score.tracks[0].id, bar: 0, start: 0 };
    const next = writeEvent(score, target, 480, [60]);
    expect(next.tracks[0].measures[0]).toEqual([{ start: 0, duration: 480, pitches: [60] }]);
    expect(slots(next.tracks[0].measures[0], 1920).at(-1)?.rest).toBe(true);
    expect(() => writeEvent(next, { ...target, start: 240 }, 480, [62])).toThrow();
    expect(next.tracks[0].measures[1]).toEqual([]);
    expect(writeEvent(next, target, 480, []).tracks[0].measures[0]).toEqual([]);
  });
  it('replaces a full measure rest with a half note and fills the remaining rest automatically', () => {
    const score = blankScore();
    const target = { trackId: score.tracks[0].id, bar: 0, start: 0 };
    const filled = replacePitchAt(score, target, 960, 64);
    expect(slots(filled.tracks[0].measures[0], 1920)).toEqual([
      { start: 0, duration: 960, pitches: [64], rest: false },
      { start: 960, duration: 960, pitches: [], rest: true },
    ]);
    const replaced = replacePitchAt(filled, target, 480, 65);
    expect(replaced.tracks[0].measures[0]).toEqual([{ start: 0, duration: 480, pitches: [65] }]);
    expect(slots(writeEvent(replaced, target, 480, []).tracks[0].measures[0], 1920)).toEqual([
      { start: 0, duration: 1920, pitches: [], rest: true },
    ]);
    const withFollowing = insertPitchAt(filled, { ...target, start: 960 }, 480, 67);
    expect(() => replacePitchAt(withFollowing, target, 1440, 65)).toThrow();
    expect(withFollowing.tracks[0].measures[0].at(-1)?.pitches).toEqual([67]);
  });
  it('replaces a short rest in a dense bar without shifting the following notes or the other hand', () => {
    const score = blankScore();
    const right = { trackId: score.tracks[0].id, bar: 0, start: 0 };
    const left = { trackId: score.tracks[1].id, bar: 0, start: 0 };
    let dense = writeEvent(score, { ...right, start: 240 }, 120, [67]);
    dense = writeEvent(dense, { ...right, start: 360 }, 120, [69]);
    dense = writeEvent(dense, { ...right, start: 480 }, 480, [65]);
    dense = writeEvent(dense, { ...right, start: 1080 }, 480, [70]);
    dense = writeEvent(dense, left, 960, [48, 55]);
    const firstRest = replacePitchAt(dense, right, 480, 64);
    expect(firstRest.tracks[0].measures[0][0]).toEqual({ start: 0, duration: 240, pitches: [64] });
    expect(firstRest.tracks[0].measures[0].slice(1)).toEqual(dense.tracks[0].measures[0]);
    expect(firstRest.tracks[1]).toEqual(dense.tracks[1]);
    const shortRest = replacePitchAt(firstRest, { ...right, start: 960 }, 960, 66);
    expect(shortRest.tracks[0].measures[0]).toContainEqual({ start: 960, duration: 120, pitches: [66] });
    expect(writeEvent(shortRest, { ...right, start: 960 }, 120, [])).toEqual(firstRest);
    expect(() => insertPitchAt(dense, right, 480, 64)).toThrow('目标时段已被占用');
  });
  it('selects a contiguous passage across piano hands and protects every other bar', () => {
    const score = exampleScore();
    const [first, second] = score.tracks;
    const range = measureRange(score, { trackId: first.id, bar: 3, start: 0 }, { trackId: second.id, bar: 1, start: 0 });
    expect(range).toEqual({ trackIds: [first.id, second.id], startBar: 1, endBar: 3 });
    const cleared = clearMeasureRange(score, range);
    expect(cleared.tracks[0].measures.slice(1, 4)).toEqual([[], [], []]);
    expect(cleared.tracks[1].measures.slice(1, 4)).toEqual([[], [], []]);
    expect(cleared.tracks[0].measures[0]).toEqual(score.tracks[0].measures[0]);
    expect(cleared.tracks.slice(2)).toEqual(score.tracks.slice(2));
    const transposed = transposeMeasureRange(score, range, 1);
    expect(transposed.tracks[0].measures[1][0].pitches).toEqual(score.tracks[0].measures[1][0].pitches.map(pitch => pitch + 1));
    expect(transposed.tracks[0].measures[0]).toEqual(score.tracks[0].measures[0]);
    expect(transposed.tracks.slice(2)).toEqual(score.tracks.slice(2));
    const proposal = { title: null, bpm: null, appendBars: 0, measures: [{ trackId: first.id, bar: 2, events: [] }] };
    expect(applyProposal(score, proposal, range).tracks[0].measures[2]).toEqual([]);
    expect(() => applyProposal(score, { ...proposal, measures: [{ trackId: first.id, bar: 0, events: [] }] }, range)).toThrow('超出了');
    expect(() => applyProposal(score, { ...proposal, bpm: 100 }, range)).toThrow('超出了');
  });
  it('creates aligned piano hands and plays their independently timed notes together', () => {
    const score = validateScore(blankScore());
    const [right, left] = score.tracks;
    expect(right.pianoPair).toBeTruthy();
    expect(right.pianoPair).toBe(left.pianoPair);
    expect(staffTracks(score, left)).toEqual([right, left]);
    expect([trackClef(right), trackClef(left)]).toEqual(['treble', 'bass']);
    const upper = writeEvent(score, { trackId: right.id, bar: 1, start: 480 }, 480, [64]);
    const both = writeEvent(upper, { trackId: left.id, bar: 1, start: 0 }, 960, [48, 55]);
    expect(scoreSounds(both).map(({ pitch, tick, duration }) => ({ pitch, tick, duration }))).toEqual([
      { pitch: 64, tick: 2400, duration: 480 },
      { pitch: 48, tick: 1920, duration: 960 },
      { pitch: 55, tick: 1920, duration: 960 },
    ]);
    const moved = moveEvent(both, { trackId: left.id, bar: 1, start: 0 }, { trackId: left.id, bar: 1, start: 480 }, [43, 55]);
    expect(moved.tracks[0]).toEqual(both.tracks[0]);
    expect(moved.tracks[1].measures[1]).toEqual([{ start: 480, duration: 960, pitches: [43, 55] }]);
    const xml = musicXml(both);
    expect(xml.match(/<part id=/g)).toHaveLength(1);
    expect(xml).toContain('<staves>2</staves>');
    expect(xml).toContain('<clef number="2"><sign>F</sign><line>4</line></clef>');
    expect(xml).toContain('<backup><duration>1920</duration></backup>');
    expect(xml).toContain('<voice>1</voice>');
    expect(xml).toContain('<staff>2</staff>');
    expect(midiFile(both)[11]).toBe(3);
  });
  it('adds a hand to existing scores and preserves the surviving staff when unpaired', () => {
    const score = exampleScore();
    const original = score.tracks[0];
    const paired = addPianoHand(score, original.id);
    const [right, left] = paired.tracks;
    expect(right.id).toBe(original.id);
    expect(right.measures).toEqual(original.measures);
    expect(left.measures).toEqual(Array.from({ length: 8 }, () => []));
    expect(paired.tracks.slice(2)).toEqual(score.tracks.slice(1));
    expect(() => addPianoHand(paired, right.id)).toThrow();
    const remaining = removeTrack(paired, right.id);
    expect(remaining.tracks[0].pianoPair).toBeUndefined();
    expect(trackClef(remaining.tracks[0])).toBe('bass');
    expect(musicXml(remaining)).toContain('<clef><sign>F</sign><line>4</line></clef>');
    expect(withInstrument(paired, left.id, 'guitar').tracks.slice(0, 2).every(track => !track.pianoPair)).toBe(true);
    expect(() => validateScore({ ...paired, tracks: [right] })).toThrow('钢琴大谱表');
  });
  it('splits existing piano notes at middle C without changing their sound or timing', () => {
    const score = exampleScore();
    const source = { trackId: score.tracks[0].id, bar: 0, start: 0 };
    const original = writeEvent(score, source, 480, [41, 53, 60, 65]);
    const paired = addPianoHand(original, source.trackId, true);
    expect(paired.tracks[0].measures[0][0]).toEqual({ start: 0, duration: 480, pitches: [60, 65] });
    expect(paired.tracks[1].measures[0][0]).toEqual({ start: 0, duration: 480, pitches: [41, 53] });
    const sortedSounds = (value: typeof score) => scoreSounds(value).sort((a, b) => a.tick - b.tick || a.pitch - b.pitch || a.duration - b.duration);
    expect(sortedSounds(paired)).toEqual(sortedSounds(original));
    expect(original.tracks[0].measures[0][0].pitches).toEqual([41, 53, 60, 65]);
  });
  it('inserts the clicked pitch at an exact beat and adds compatible chord notes', () => {
    const score = blankScore();
    const target = { trackId: score.tracks[0].id, bar: 1, start: 240 };
    const first = insertPitchAt(score, target, 480, 64);
    expect(first.tracks[0].measures[1]).toEqual([{ start: 240, duration: 480, pitches: [64] }]);
    expect(insertPitchAt(first, target, 480, 67).tracks[0].measures[1])
      .toEqual([{ start: 240, duration: 480, pitches: [64, 67] }]);
    expect(score.tracks[0].measures[1]).toEqual([]);
    expect(() => insertPitchAt(first, target, 240, 67)).toThrow('相同时值');
    expect(() => insertPitchAt(first, target, 480, 64)).toThrow('已有此音高');
    expect(() => insertPitchAt(first, { ...target, start: 480 }, 240, 67)).toThrow('目标时段已被占用');
    expect(() => insertPitchAt(first, { ...target, start: 1800 }, 480, 67)).toThrow('剩余时值不足');
    expect(first.tracks[0].measures[1]).toEqual([{ start: 240, duration: 480, pitches: [64] }]);
  });
  it('moves an event across time or pitch in a single validated edit', () => {
    const original = blankScore();
    const source = { trackId: original.tracks[0].id, bar: 0, start: 0 };
    const score = writeEvent(original, source, 480, [60, 64]);
    const pitched = moveEvent(score, source, source, [60, 65]);
    expect(pitched.tracks[0].measures[0]).toEqual([{ start: 0, duration: 480, pitches: [60, 65] }]);

    const destination = { ...source, bar: 1, start: 120 };
    const moved = moveEvent(pitched, source, destination, [60, 65]);
    expect(moved.tracks[0].measures[0]).toEqual([]);
    expect(moved.tracks[0].measures[1]).toEqual([{ start: 120, duration: 480, pitches: [60, 65] }]);
    expect(pitched.tracks[0].measures[0]).toHaveLength(1);
    const inSameBar = moveEvent(pitched, source, { ...source, start: 240 }, [60, 65]);
    expect(inSameBar.tracks[0].measures[0]).toEqual([{ start: 240, duration: 480, pitches: [60, 65] }]);
  });
  it('rejects occupied, out-of-bounds and invalid pitch drops without deleting the dragged note', () => {
    const original = blankScore();
    const source = { trackId: original.tracks[0].id, bar: 0, start: 0 };
    const destination = { ...source, bar: 1, start: 480 };
    const score = writeEvent(writeEvent(original, source, 480, [60, 64]), destination, 480, [67]);
    const before = JSON.stringify(score);
    expect(() => moveEvent(score, source, destination, [60, 64])).toThrow('目标时段已被占用');
    expect(() => moveEvent(score, source, { ...destination, start: 240 }, [60, 64])).toThrow('目标时段已被占用');
    expect(() => moveEvent(score, source, { ...destination, start: 1560 }, [60, 64])).toThrow('剩余时值不足');
    expect(() => moveEvent(score, source, { ...destination, start: 10 }, [60, 64])).toThrow('目标节拍位置无效');
    expect(() => moveEvent(score, source, source, [60, 60])).toThrow('和弦中已有该音高');
    expect(() => moveEvent(score, source, source, [60, 109])).toThrow('音高超出音轨支持范围');
    expect(JSON.stringify(score)).toBe(before);
  });
  it('applies a structured proposal atomically with aligned appended bars', () => {
    const score = exampleScore();
    const edited = applyProposal(score, { title: null, bpm: 100, appendBars: 1, measures: [
      { trackId: score.tracks[0].id, bar: 8, events: [{ start: 0, duration: 960, pitches: [60, 64, 67] }] },
    ]});
    expect(edited.bpm).toBe(100);
    expect(edited.tracks.every(track => track.measures.length === 9)).toBe(true);
    expect(score.tracks[0].measures.length).toBe(8);
    expect(() => applyProposal(score, { title: null, bpm: null, appendBars: 0, measures: [
      { trackId: 'missing', bar: 0, events: [] },
    ]})).toThrow();
  });
  it('applies a transcription proposal with the inferred meter and key', () => {
    const score = blankScore();
    const edited = applyProposal(score, {
      title: null, bpm: 90, meter: '3/4', key: 'G', appendBars: 0,
      measures: [{ trackId: score.tracks[0].id, bar: 0, events: [{ start: 0, duration: 1440, pitches: [66] }] }],
    });
    expect(edited.meter).toBe('3/4');
    expect(edited.key).toBe('G');
    expect(edited.bpm).toBe(90);
    expect(edited.tracks[0].measures[0][0].pitches).toEqual([66]);
    expect(score.meter).toBe('4/4');
  });
  it('exports the same score in MusicXML and MIDI', () => {
    const score = exampleScore();
    const xml = musicXml(score);
    expect(xml).toContain('<score-partwise version="4.0">');
    expect(xml.match(/<measure number=/g)).toHaveLength(24);
    expect(xml).toContain('<unpitched>');
    const midi = midiFile(score);
    expect(Array.from(midi.slice(0, 4))).toEqual([77, 84, 104, 100]);
    expect(midi[11]).toBe(4);
  });
});
