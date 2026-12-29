import { audibleTrackIds, barCount, barTicks, connectedPitches, DEFAULT_VELOCITY, drumKit, instrumentSettings, keyFifths, masterVolume, noteVelocity, pitchNameForKey, PPQ, slots, durations, measureVoices, noteVoice, staffTracks,
  sustainedNotes, trackClef, type Score, type Track } from './score';
import { unionPedal, type PedalChange } from './pedal';

function escapeXml(value: string) {
  return value.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[char]!));
}
const noteTypes: Record<string, string> = { w: 'whole', h: 'half', q: 'quarter', '8': 'eighth', '16': '16th' };

function renderedVolume(track: Track, audible: Set<string>, master: number) {
  return audible.has(track.id) ? Math.min(100, Math.round((track.volume ?? 100) * master / 100)) : 0;
}

export function musicXml(score: Score): string {
  const [beats, beatType] = score.meter.split('/');
  const capacity = barTicks(score.meter);
  const tempoByBar = new Map<number, { tick: number; bpm: number }[]>();
  for (const mark of [{ tick: 0, bpm: score.bpm }, ...(score.tempoChanges ?? [])]) {
    const bar = Math.floor(mark.tick / capacity);
    const marks = tempoByBar.get(bar) ?? [];
    marks.push(mark);
    tempoByBar.set(bar, marks);
  }
  const groups: Track[][] = [];
  const included = new Set<string>();
  for (const track of score.tracks) {
    if (included.has(track.id)) continue;
    const group = staffTracks(score, track);
    groups.push(group);
    group.forEach(item => included.add(item.id));
  }
  const audible = audibleTrackIds(score.tracks);
  const master = masterVolume(score);
  const noteInstruments = new Map<string, string>();
  let channel = 0;
  let drumPort = 0;
  const mix = (track: Track) => {
    const volume = renderedVolume(track, audible, master);
    const pan = track.pan ?? 0;
    return (volume === 100 ? '' : `<volume>${volume}</volume>`) + (pan === 0 ? '' : `<pan>${pan * 90 / 100}</pan>`);
  };
  const parts = groups.map(([track, lowerTrack], index) => {
    const program = instrumentSettings[track.instrument].midiProgram;
    const drums = program === null;
    const name = escapeXml(lowerTrack ? instrumentSettings[track.instrument].name : track.name);
    const part = `P${index + 1}`;
    if (drums) {
      const instruments = Object.entries(drumKit).map(([pitch, drum]) => `<score-instrument id="${part}-D${pitch}"><instrument-name>${escapeXml(drum.name)}</instrument-name></score-instrument>`).join('');
      const port = ++drumPort > 1 ? `<midi-device port="${drumPort}"/>` : '';
      const midi = Object.keys(drumKit).map(pitch => `<midi-instrument id="${part}-D${pitch}"><midi-channel>10</midi-channel><midi-unpitched>${Number(pitch) + 1}</midi-unpitched>${mix(track)}</midi-instrument>`).join('');
      return `<score-part id="${part}"><part-name>${name}</part-name>${instruments}${port}${midi}</score-part>`;
    }
    // A grand staff stays one part. Separate MIDI instruments are only needed for different hand mixes.
    const staves = lowerTrack && mix(track) !== mix(lowerTrack) ? [track, lowerTrack] : [track];
    const definitions = staves.map((item, staff) => {
      const id = `${part}-I${staff || ''}`;
      if (staves.length === 2) noteInstruments.set(item.id, id);
      if (++channel === 10) channel++;
      return {
        instrument: `<score-instrument id="${id}"><instrument-name>${name}</instrument-name></score-instrument>`,
        midi: `<midi-instrument id="${id}"><midi-channel>${channel}</midi-channel><midi-program>${program + 1}</midi-program>${mix(item)}</midi-instrument>`,
      };
    });
    return `<score-part id="${part}"><part-name>${name}</part-name>${definitions.map(item => item.instrument).join('')}${definitions.map(item => item.midi).join('')}</score-part>`;
  }).join('\n');
  const content = groups.map((group, partIndex) => {
    const [track, lowerTrack] = group;
    const partId = `P${partIndex + 1}`;
    const drums = track.instrument === 'drums';
    const paired = !!lowerTrack;
    const pedalByBar = new Map<number, PedalChange[]>();
    for (const span of unionPedal(group.flatMap(item => item.pedal ?? []))) {
      for (const mark of [{ tick: span.start, down: true }, { tick: span.end, down: false }]) {
        const bar = Math.min(Math.floor(mark.tick / capacity), track.measures.length - 1);
        const marks = pedalByBar.get(bar) ?? [];
        marks.push(mark);
        pedalByBar.set(bar, marks);
      }
    }
    const clefs = group.map((item, staff) => {
      const clef = trackClef(item);
      return `<clef${paired ? ` number="${staff + 1}"` : ''}><sign>${clef === 'percussion' ? 'percussion' : clef === 'bass' ? 'F' : 'G'}</sign>${clef === 'percussion' ? '' : `<line>${clef === 'bass' ? 4 : 2}</line>`}</clef>`;
    }).join('');
    const measures = track.measures.map((_, bar) => {
      const attributes = bar === 0
        ? `<attributes><divisions>${PPQ}</divisions>${drums ? '' : `<key><fifths>${keyFifths(score.key)}</fifths><mode>${score.key.endsWith('m') ? 'minor' : 'major'}</mode></key>`}<time><beats>${beats}</beats><beat-type>${beatType}</beat-type></time>${paired ? '<staves>2</staves>' : ''}${clefs}</attributes>` : '';
      const tempo = tempoByBar.get(bar)?.map(({ tick, bpm }) => {
        const offset = tick % capacity;
        return `<direction placement="above"><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>${bpm}</per-minute></metronome></direction-type>${offset ? `<offset sound="yes">${offset}</offset>` : ''}<sound tempo="${bpm}"/></direction>`;
      }).join('') ?? '';
      const pedal = pedalByBar.get(bar)?.map(({ tick, down }) => {
        const offset = tick - bar * capacity;
        return `<direction placement="below"><direction-type><pedal type="${down ? 'start' : 'stop'}" line="yes"/></direction-type>${offset ? `<offset sound="yes">${offset}</offset>` : ''}${paired ? '<staff>2</staff>' : ''}<sound damper-pedal="${down ? 'yes' : 'no'}"/></direction>`;
      }).join('') ?? '';
      const notes = group.flatMap((item, staff) => {
        const measure = item.measures[bar];
        const voices = measureVoices(measure);
        const staffNumber = paired ? `<staff>${staff + 1}</staff>` : '';
        return voices.map(number => {
          const voice = paired || voices.length > 1 ? `<voice>${(number - 1) * group.length + staff + 1}</voice>` : '';
          const symbols = slots(measure, capacity, number);
          return symbols.map((slot, index) => {
            const notation = durations.find(value => value.ticks === slot.duration)!.notation;
            const type = `<type>${noteTypes[notation[0] === '1' ? '16' : notation[0]]}</type>${notation.includes('d') ? '<dot/>' : ''}`;
            if (slot.rest) return `<note><rest/><duration>${slot.duration}</duration>${voice}${type}${staffNumber}</note>`;
            const following = symbols[index + 1];
            const outgoing = connectedPitches(slot, following ?? item.measures[bar + 1]?.find(note => noteVoice(note) === number), following ? 0 : capacity);
            return slot.pitches.map((pitch, noteIndex) => {
              let pitchXml: string;
              if (drums) {
                const { step, octave } = drumKit[pitch];
                pitchXml = `<unpitched><display-step>${step}</display-step><display-octave>${octave}</display-octave></unpitched>`;
              } else {
                const name = pitchNameForKey(pitch, score.key);
                const alter = name.slice(1, -1).length * (name.includes('b') ? -1 : 1);
                pitchXml = `<pitch><step>${name[0]}</step>${alter ? `<alter>${alter}</alter>` : ''}<octave>${name.slice(-1)}</octave></pitch>`;
              }
              const ties = [];
              if (slot.tieFromPrevious?.includes(pitch)) ties.push('stop');
              if (outgoing.includes(pitch)) ties.push('start');
              const soundingTies = ties.map(tie => `<tie type="${tie}"/>`).join('');
              const writtenTies = ties.length ? `<notations>${ties.map(tie => `<tied type="${tie}"/>`).join('')}</notations>` : '';
              const head = drums && drumKit[pitch].cymbal ? '<notehead>x</notehead>' : '';
              const velocity = noteVelocity(slot, pitch);
              // MusicXML stores per-note dynamics relative to MIDI's forte value of 90.
              const dynamics = velocity === DEFAULT_VELOCITY ? '' : ` dynamics="${(velocity * 100 / 90).toFixed(2)}"`;
              const instrumentId = drums ? `${partId}-D${pitch}` : noteInstruments.get(item.id);
              return `<note${dynamics}>${noteIndex ? '<chord/>' : ''}${pitchXml}<duration>${slot.duration}</duration>${soundingTies}${instrumentId ? `<instrument id="${instrumentId}"/>` : ''}${voice}${type}${head}${staffNumber}${writtenTies}</note>`;
            }).join('');
          }).join('\n');
        });
      }).join(`\n<backup><duration>${capacity}</duration></backup>\n`);
      return `<measure number="${bar + 1}">${attributes}${tempo}${pedal}\n${notes}</measure>`;
    }).join('\n');
    return `<part id="${partId}">\n${measures}\n</part>`;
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
  const capacity = barTicks(score.meter);
  const [numerator, denominator] = score.meter.split('/').map(Number);
  const key = keyFifths(score.key);
  let lastTempoTick = 0;
  const tempos = [{ tick: 0, bpm: score.bpm }, ...(score.tempoChanges ?? [])].flatMap(({ tick, bpm }) => {
    const tempo = Math.round(60_000_000 / bpm);
    const delta = tick - lastTempoTick;
    lastTempoTick = tick;
    return [...variableLength(delta), 0xff, 0x51, 3, (tempo >> 16) & 255, (tempo >> 8) & 255, tempo & 255];
  });
  const timing = chunk('MTrk', [
    0, 0xff, 0x58, 4, numerator, Math.log2(denominator), 24, 8,
    0, 0xff, 0x59, 2, key & 255, score.key.endsWith('m') ? 1 : 0,
    ...tempos,
    0, 0xff, 0x2f, 0,
  ]);
  let channel = 0;
  let drumPort = 0;
  const audible = audibleTrackIds(score.tracks);
  const master = masterVolume(score);
  const tracks = score.tracks.map(track => {
    if (channel === 9) channel++;
    const program = instrumentSettings[track.instrument].midiProgram;
    const current = program === null ? 9 : channel++;
    const data: number[] = [];
    const name = Array.from(new TextEncoder().encode(track.name));
    data.push(0, 0xff, 3, ...variableLength(name.length), ...name);
    if (program !== null) data.push(0, 0xc0 | current, program);
    else if (drumPort++ > 0) data.push(0, 0xff, 0x21, 1, drumPort - 1);
    const volume = renderedVolume(track, audible, master);
    const pan = track.pan ?? 0;
    if (volume !== 100) data.push(0, 0xb0 | current, 7, volume);
    if (pan !== 0) data.push(0, 0xb0 | current, 10, Math.round(64 + pan * (pan < 0 ? .64 : .63)));
    const events = sustainedNotes(track, capacity).flatMap(({ tick, duration, pitch, velocity }) => [
      { time: tick, order: 3, message: [0x90 | current, pitch, velocity ?? DEFAULT_VELOCITY] },
      { time: tick + duration, order: 2, message: [0x80 | current, pitch, 0] },
    ]);
    for (const { start, end } of track.pedal ?? []) {
      events.push({ time: start, order: 1, message: [0xb0 | current, 64, 127] });
      events.push({ time: end, order: 0, message: [0xb0 | current, 64, 0] });
    }
    events.sort((a, b) => a.time - b.time || a.order - b.order);
    let last = 0;
    for (const event of events) {
      data.push(...variableLength(event.time - last), ...event.message);
      last = event.time;
    }
    data.push(...variableLength(barCount(score) * capacity - last), 0xff, 0x2f, 0);
    return chunk('MTrk', data);
  });
  return Uint8Array.from([...chunk('MThd', [0, 1, 0, tracks.length + 1, PPQ >> 8, PPQ & 255]), ...timing, ...tracks.flat()]);
}
