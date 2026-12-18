import { barCount, barTicks, pitchNameForKey, PPQ, slots, durations, staffTracks, trackClef, type Score, type Track } from './score';

function escapeXml(value: string) {
  return value.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[char]!));
}
const fifths = { C: 0, G: 1, D: 2, A: 3, F: -1, Bb: -2, Eb: -3, Am: 0, Gm: -2 };
const noteTypes: Record<string, string> = { w: 'whole', h: 'half', q: 'quarter', '8': 'eighth', '16': '16th' };
const drumSteps: Record<number, [string, number]> = { 36: ['F', 4], 38: ['C', 5], 42: ['G', 5], 46: ['A', 5] };

export function musicXml(score: Score): string {
  const [beats, beatType] = score.meter.split('/');
  const capacity = barTicks(score.meter);
  const groups: Track[][] = [];
  const included = new Set<string>();
  for (const track of score.tracks) {
    if (included.has(track.id)) continue;
    const group = staffTracks(score, track);
    groups.push(group);
    group.forEach(item => included.add(item.id));
  }
  const channels = groups.map((_, index) => index >= 9 ? index + 2 : index + 1);
  const parts = groups.map(([track, lowerTrack], index) => {
    const drums = track.instrument === 'drums';
    const name = escapeXml(lowerTrack ? '钢琴' : track.name);
    const instruments = drums
      ? Object.entries(drumSteps).map(([pitch]) => `<score-instrument id="P${index + 1}-D${pitch}"><instrument-name>Drum ${pitch}</instrument-name></score-instrument>`).join('')
      : `<score-instrument id="P${index + 1}-I"><instrument-name>${name}</instrument-name></score-instrument>`;
    const midi = drums
      ? Object.keys(drumSteps).map(pitch => `<midi-instrument id="P${index + 1}-D${pitch}"><midi-channel>10</midi-channel><midi-unpitched>${Number(pitch) + 1}</midi-unpitched></midi-instrument>`).join('')
      : `<midi-instrument id="P${index + 1}-I"><midi-channel>${channels[index]}</midi-channel><midi-program>${track.instrument === 'piano' ? 1 : 25}</midi-program></midi-instrument>`;
    return `<score-part id="P${index + 1}"><part-name>${name}</part-name>${instruments}${midi}</score-part>`;
  }).join('\n');
  const content = groups.map((group, index) => {
    const [track, lowerTrack] = group;
    const drums = track.instrument === 'drums';
    const paired = !!lowerTrack;
    const clefs = group.map((item, staff) => {
      const clef = trackClef(item);
      return `<clef${paired ? ` number="${staff + 1}"` : ''}><sign>${clef === 'percussion' ? 'percussion' : clef === 'bass' ? 'F' : 'G'}</sign>${clef === 'percussion' ? '' : `<line>${clef === 'bass' ? 4 : 2}</line>`}</clef>`;
    }).join('');
    const measures = track.measures.map((_, bar) => {
      const attributes = bar === 0
        ? `<attributes><divisions>${PPQ}</divisions>${drums ? '' : `<key><fifths>${fifths[score.key]}</fifths><mode>${score.key.endsWith('m') ? 'minor' : 'major'}</mode></key>`}<time><beats>${beats}</beats><beat-type>${beatType}</beat-type></time>${paired ? '<staves>2</staves>' : ''}${clefs}</attributes><direction><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>${score.bpm}</per-minute></metronome></direction-type><sound tempo="${score.bpm}"/></direction>` : '';
      const notes = group.map((item, staff) => {
        const voice = paired ? `<voice>${staff + 1}</voice>` : '';
        const staffNumber = paired ? `<staff>${staff + 1}</staff>` : '';
        return slots(item.measures[bar], capacity).map(slot => {
          const notation = durations.find(value => value.ticks === slot.duration)!.notation;
          const type = `<type>${noteTypes[notation[0] === '1' ? '16' : notation[0]]}</type>${notation.includes('d') ? '<dot/>' : ''}`;
          if (slot.rest) return `<note><rest/><duration>${slot.duration}</duration>${voice}${type}${staffNumber}</note>`;
          return slot.pitches.map((pitch, noteIndex) => {
            let pitchXml: string;
            if (drums) {
              const [step, octave] = drumSteps[pitch];
              pitchXml = `<unpitched><display-step>${step}</display-step><display-octave>${octave}</display-octave></unpitched>`;
            } else {
              const name = pitchNameForKey(pitch, score.key);
              const alter = name.includes('#') ? 1 : name.includes('b') ? -1 : 0;
              pitchXml = `<pitch><step>${name[0]}</step>${alter ? `<alter>${alter}</alter>` : ''}<octave>${name.slice(-1)}</octave></pitch>`;
            }
            return `<note>${noteIndex ? '<chord/>' : ''}${pitchXml}<duration>${slot.duration}</duration>${drums ? `<instrument id="P${index + 1}-D${pitch}"/>` : ''}${voice}${type}${staffNumber}</note>`;
          }).join('');
        }).join('\n');
      }).join(`\n<backup><duration>${capacity}</duration></backup>\n`);
      return `<measure number="${bar + 1}">${attributes}\n${notes}</measure>`;
    }).join('\n');
    return `<part id="P${index + 1}">\n${measures}\n</part>`;
  }).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<score-partwise version="4.0"><work><work-title>${escapeXml(score.title)}</work-title></work><identification><creator type="composer">${escapeXml(score.composer)}</creator></identification><part-list>\n${parts}\n</part-list>\n${content}\n</score-partwise>\n`;
}
function variableLength(value: number) {
  const bytes = [value & 127];
  for (value >>= 7; value > 0; value >>= 7) bytes.unshift(128 | (value & 127));
  return bytes;
}
function chunk(name: string, bytes: number[]) {
  const len = bytes.length;
  return [...Array.from(name, char => char.charCodeAt(0)), (len >>> 24) & 255, (len >>> 16) & 255, (len >>> 8) & 255, len & 255, ...bytes];
}
export function midiFile(score: Score): Uint8Array {
  const tempo = Math.round(60_000_000 / score.bpm);
  const [numerator, denominator] = score.meter.split('/').map(Number);
  const key = fifths[score.key];
  const timing = chunk('MTrk', [
    0, 0xff, 0x51, 3, (tempo >> 16) & 255, (tempo >> 8) & 255, tempo & 255,
    0, 0xff, 0x58, 4, numerator, Math.log2(denominator), 24, 8,
    0, 0xff, 0x59, 2, key & 255, score.key.endsWith('m') ? 1 : 0,
    0, 0xff, 0x2f, 0,
  ]);
  let channel = 0;
  const tracks = score.tracks.map(track => {
    if (channel === 9) channel++;
    const current = track.instrument === 'drums' ? 9 : channel++;
    const data: number[] = [];
    const name = Array.from(new TextEncoder().encode(track.name));
    data.push(0, 0xff, 3, ...variableLength(name.length), ...name);
    if (current !== 9) data.push(0, 0xc0 | current, track.instrument === 'piano' ? 0 : 24);
    const events = track.measures.flatMap((notes, bar) => notes.flatMap(note => note.pitches.flatMap(pitch => [
      { time: bar * barTicks(score.meter) + note.start, on: true, pitch },
      { time: bar * barTicks(score.meter) + note.start + note.duration, on: false, pitch },
    ]))).sort((a, b) => a.time - b.time || Number(a.on) - Number(b.on));
    let last = 0;
    for (const event of events) {
      data.push(...variableLength(event.time - last), (event.on ? 0x90 : 0x80) | current, event.pitch, event.on ? 84 : 0);
      last = event.time;
    }
    data.push(...variableLength(barCount(score) * barTicks(score.meter) - last), 0xff, 0x2f, 0);
    return chunk('MTrk', data);
  });
  return Uint8Array.from([...chunk('MThd', [0, 1, 0, tracks.length + 1, PPQ >> 8, PPQ & 255]), ...timing, ...tracks.flat()]);
}
