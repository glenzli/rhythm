use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    ops::Range,
};

const PPQ: u32 = 480;
const NOTE_GRID: u32 = PPQ / 4;
pub(crate) const MAX_BARS: usize = 256;
pub(crate) const DEFAULT_VELOCITY: u8 = 84;
const DURATIONS: [u32; 8] = [120, 240, 360, 480, 720, 960, 1440, 1920];

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "kebab-case")]
pub enum Instrument {
    Piano,
    ElectricPiano,
    Guitar,
    SteelGuitar,
    CleanGuitar,
    ElectricBass,
    Cello,
    Strings,
    Flute,
    Pad,
    Marimba,
    Drums,
}

impl Instrument {
    fn allows(self, pitch: u8) -> bool {
        match self {
            Self::Piano => (21..=108).contains(&pitch),
            Self::ElectricPiano => (33..=96).contains(&pitch),
            Self::Guitar => (40..=83).contains(&pitch),
            Self::SteelGuitar => (40..=84).contains(&pitch),
            Self::CleanGuitar => (40..=85).contains(&pitch),
            Self::ElectricBass => (28..=55).contains(&pitch),
            Self::Cello => (36..=77).contains(&pitch),
            Self::Strings => (36..=91).contains(&pitch),
            Self::Flute => (60..=96).contains(&pitch),
            Self::Pad => (36..=96).contains(&pitch),
            Self::Marimba => (41..=96).contains(&pitch),
            Self::Drums => [36, 38, 42, 45, 46, 49, 50, 51].contains(&pitch),
        }
    }
}

fn primary_voice() -> u8 {
    1
}

fn is_primary_voice(voice: &u8) -> bool {
    *voice == primary_voice()
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Note {
    start: u32,
    duration: u32,
    pitches: Vec<u8>,
    #[serde(default = "primary_voice", skip_serializing_if = "is_primary_voice")]
    voice: u8,
    #[serde(skip_serializing_if = "Option::is_none")]
    tie_from_previous: Option<Vec<u8>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    velocities: Option<Vec<u8>>,
}

impl Note {
    fn velocity(&self, midi: u8) -> u8 {
        self.velocities
            .as_ref()
            .and_then(|values| {
                self.pitches
                    .iter()
                    .position(|pitch| *pitch == midi)
                    .and_then(|index| values.get(index))
            })
            .copied()
            .unwrap_or(DEFAULT_VELOCITY)
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Track {
    id: String,
    name: String,
    instrument: Instrument,
    muted: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    volume: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pan: Option<i8>,
    #[serde(default)]
    solo: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    clef: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    piano_pair: Option<String>,
    measures: Vec<Vec<Note>>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pedal: Vec<PedalSpan>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
struct PedalSpan {
    start: u32,
    end: u32,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
struct Score {
    title: String,
    composer: String,
    bpm: u32,
    #[serde(
        rename = "tempoChanges",
        default,
        skip_serializing_if = "Vec::is_empty"
    )]
    tempo_changes: Vec<TempoChange>,
    meter: String,
    key: String,
    #[serde(rename = "masterVolume", skip_serializing_if = "Option::is_none")]
    master_volume: Option<f64>,
    tracks: Vec<Track>,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub(crate) struct TempoChange {
    pub tick: u32,
    pub bpm: u32,
}

pub(crate) fn valid_tempo_changes(changes: &[TempoChange], end: u32) -> bool {
    let mut last = 0;
    changes.iter().all(|mark| {
        let valid = (30..=300).contains(&mark.bpm) && mark.tick > last && mark.tick < end;
        last = mark.tick;
        valid
    })
}

pub(crate) fn seconds_at(bpm: u32, changes: &[TempoChange], tick: u32) -> f64 {
    let mut seconds = 0.0;
    let mut previous = 0;
    let mut bpm = f64::from(bpm);
    for mark in changes.iter().take_while(|mark| mark.tick <= tick) {
        seconds += f64::from(mark.tick - previous) * (60.0 / bpm / f64::from(PPQ));
        previous = mark.tick;
        bpm = f64::from(mark.bpm);
    }
    seconds + f64::from(tick - previous) * (60.0 / bpm / f64::from(PPQ))
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct MeasureEdit {
    track_id: String,
    bar: usize,
    events: Vec<Note>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Proposal {
    title: Option<String>,
    bpm: Option<u32>,
    tempo_changes: Option<Vec<TempoChange>>,
    meter: Option<String>,
    key: Option<String>,
    append_bars: usize,
    measures: Vec<MeasureEdit>,
}

pub fn proposal_schema() -> Value {
    let event = json!({"type":"object","additionalProperties":false,"required":["start","duration","pitches","voice","velocities"],
        "properties":{"start":{"type":"integer"},"duration":{"type":"integer"},"pitches":{"type":"array","items":{"type":"integer"}},
            "velocities":{"type":["array","null"],"items":{"type":"integer"},
                "description":"MIDI velocities 1–127 in the same order as pitches. Null keeps matching velocities and defaults new pitches to 84."},
            "voice":{"type":"integer","enum":[1,2],"description":"The note's voice on this staff, with 1 as the default."}}});
    let measure = json!({"type":"object","additionalProperties":false,"required":["trackId","bar","events"],
        "properties":{"trackId":{"type":"string"},"bar":{"type":"integer"},"events":{"type":"array","items":event}}});
    json!({"type":"object","additionalProperties":false,
        "required":["title","bpm","tempoChanges","meter","key","appendBars","measures"],
        "properties":{"title":{"type":["string","null"]},"bpm":{"type":["integer","null"]},
            "tempoChanges":{"type":["array","null"],"description":"The complete ordered list of tempo marks after tick zero. Null preserves the current marks.",
                "items":{"type":"object","additionalProperties":false,"required":["tick","bpm"],
                    "properties":{"tick":{"type":"integer","description":"Absolute score tick (480 per quarter note)."},"bpm":{"type":"integer"}}}},
            "meter":{"type":["string","null"]},"key":{"type":["string","null"]},
            "appendBars":{"type":"integer"},"measures":{"type":"array","items":measure}}})
}

impl Score {
    fn bars(&self) -> usize {
        self.tracks.first().map_or(0, |track| track.measures.len())
    }

    fn bar_ticks(&self) -> Result<u32, String> {
        match self.meter.as_str() {
            "4/4" => Ok(1920),
            "3/4" | "6/8" => Ok(1440),
            "2/4" => Ok(960),
            _ => Err("Unsupported meter; use 4/4, 3/4, 2/4 or 6/8".into()),
        }
    }

    fn validate(&self) -> Result<(), String> {
        if self.title.trim().is_empty()
            || self.title.encode_utf16().count() > 200
            || self.composer.encode_utf16().count() > 200
        {
            return Err("Invalid score title or composer".into());
        }
        if !(30..=300).contains(&self.bpm) {
            return Err("BPM must be between 30 and 300".into());
        }
        if self.master_volume.is_some_and(|volume| {
            let tenths = volume * 10.0;
            !(0.0..=200.0).contains(&volume) || tenths.fract() != 0.0
        }) {
            return Err("Invalid master volume".into());
        }
        if ![
            "Cb", "Gb", "Db", "Ab", "Eb", "Bb", "F", "C", "G", "D", "A", "E", "B", "F#", "C#",
            "Abm", "Ebm", "Bbm", "Fm", "Cm", "Gm", "Dm", "Am", "Em", "Bm", "F#m", "C#m", "G#m",
            "D#m", "A#m",
        ]
        .contains(&self.key.as_str())
        {
            return Err("Unsupported key signature".into());
        }
        let capacity = self.bar_ticks()?;
        let bars = self.bars();
        if self.tracks.is_empty() || self.tracks.len() > 12 || !(1..=MAX_BARS).contains(&bars) {
            return Err("Invalid track or bar count".into());
        }
        if !valid_tempo_changes(&self.tempo_changes, bars as u32 * capacity) {
            return Err("Invalid score tempo marks".into());
        }
        let mut ids = HashSet::new();
        let mut piano_pairs: HashMap<&str, Vec<&Track>> = HashMap::new();
        for track in &self.tracks {
            let mut last_lift = 0;
            for span in &track.pedal {
                if !matches!(
                    track.instrument,
                    Instrument::Piano | Instrument::ElectricPiano
                ) || span.start < last_lift
                    || span.end <= span.start
                    || span.end > bars as u32 * capacity
                {
                    return Err("Invalid sustain pedal marks".into());
                }
                last_lift = span.end;
            }
            if track.id.is_empty()
                || !ids.insert(&track.id)
                || track.name.trim().is_empty()
                || track.name.encode_utf16().count() > 80
                || track.measures.len() != bars
            {
                return Err("Invalid track ID, name or measure count".into());
            }
            if track.volume.is_some_and(|volume| volume > 100)
                || track.pan.is_some_and(|pan| !(-100..=100).contains(&pan))
            {
                return Err("Invalid track mix".into());
            }
            if let Some(clef) = &track.clef {
                if track.instrument == Instrument::Drums
                    || !["treble", "bass"].contains(&clef.as_str())
                {
                    return Err("Invalid track clef".into());
                }
            }
            if let Some(pair) = &track.piano_pair {
                if !matches!(
                    track.instrument,
                    Instrument::Piano | Instrument::ElectricPiano
                ) || pair.is_empty()
                {
                    return Err("Invalid piano pair".into());
                }
                piano_pairs.entry(pair.as_str()).or_default().push(track);
            }
            for (bar, notes) in track.measures.iter().enumerate() {
                let mut ends = [0; 2];
                for note in notes {
                    if !(1..=2).contains(&note.voice) {
                        return Err("Each staff supports voices 1 and 2".into());
                    }
                    let voice = usize::from(note.voice - 1);
                    let valid_time = note.start >= ends[voice]
                        && note.start % NOTE_GRID == 0
                        && DURATIONS.contains(&note.duration)
                        && note
                            .start
                            .checked_add(note.duration)
                            .is_some_and(|value| value <= capacity);
                    let valid_pitch = !note.pitches.is_empty()
                        && note.pitches.len() <= 6
                        && note
                            .pitches
                            .iter()
                            .all(|&pitch| track.instrument.allows(pitch))
                        && note.pitches.iter().collect::<HashSet<_>>().len() == note.pitches.len();
                    let valid_ties = note.tie_from_previous.as_ref().is_none_or(|ties| {
                        (ties.is_empty() || track.instrument != Instrument::Drums)
                            && ties.iter().all(|pitch| note.pitches.contains(pitch))
                            && ties.iter().collect::<HashSet<_>>().len() == ties.len()
                    });
                    if !note.velocities.as_ref().is_none_or(|values| {
                        values.len() == note.pitches.len()
                            && values.iter().all(|value| (1..=127).contains(value))
                    }) {
                        return Err(format!("Invalid note velocities in track {} bar {} (0-based): provide one value in 1–127 per pitch", track.id, bar));
                    }
                    if !valid_time || !valid_pitch || !valid_ties {
                        return Err(format!("Invalid notes in track {} bar {} (0-based): check pitch range, grid, duration and overlap", track.id, bar));
                    }
                    ends[voice] = note.start + note.duration;
                }
            }
        }
        for pair in piano_pairs.values() {
            if pair.len() != 2
                || pair[0].instrument != pair[1].instrument
                || pair[0].clef.as_deref().unwrap_or("treble")
                    == pair[1].clef.as_deref().unwrap_or("treble")
            {
                return Err("A piano pair requires a treble and a bass staff".into());
            }
        }
        Ok(())
    }

    fn range(&self, start: usize, count: usize) -> Result<Range<usize>, String> {
        let end = start.checked_add(count).ok_or("Invalid bar range")?;
        if count == 0 || end > self.bars() {
            return Err("Bar range is outside the current draft (indices are 0-based)".into());
        }
        Ok(start..end)
    }
}

// Holds the exact editable score inside one request. It is never the saved
// project's score; only the final diff can be offered to the user.
mod note_edits;
pub(crate) use note_edits::{note_edits_schema, EditNotes, NoteScope};

pub struct Draft {
    original: Score,
    current: Score,
    note_draft: Option<note_edits::NoteDraft>,
}

#[derive(Debug, Clone)]
pub struct RenderNote {
    pub track_id: String,
    pub bar: usize,
    pub instrument: Instrument,
    pub midi: u8,
    pub velocity: u8,
    pub gain: f64,
    pub start: f64,
    pub duration: f64,
    pub sample_offset: f64,
}

impl Draft {
    pub fn new(score: &Value) -> Result<Self, String> {
        let original: Score = serde_json::from_value(score.clone())
            .map_err(|error| format!("Invalid editable score: {error}"))?;
        original.validate()?;
        Ok(Self {
            current: original.clone(),
            original,
            note_draft: None,
        })
    }

    pub fn has_measure(&self, track_id: &str, bar: usize) -> bool {
        self.current
            .tracks
            .iter()
            .any(|track| track.id == track_id && bar < track.measures.len())
    }

    pub fn edit(&mut self, value: Value, reset: bool) -> Result<Value, String> {
        if self.note_draft.is_some() {
            return Err(
                "This turn is scoped to selected notes. Use rhythm_edit_notes with their note IDs."
                    .into(),
            );
        }
        let proposal: Proposal = serde_json::from_value(value)
            .map_err(|error| format!("Invalid score edit: {error}"))?;
        let mut candidate = if reset {
            self.original.clone()
        } else {
            self.current.clone()
        };
        if candidate
            .bars()
            .checked_add(proposal.append_bars)
            .is_none_or(|count| count > MAX_BARS)
        {
            return Err(format!("Draft score exceeds {MAX_BARS} bars"));
        }
        if let Some(title) = proposal.title {
            candidate.title = title;
        }
        if let Some(bpm) = proposal.bpm {
            candidate.bpm = bpm;
        }
        if let Some(meter) = proposal.meter {
            let previous = candidate.bar_ticks()?;
            candidate.meter = meter;
            let next = candidate.bar_ticks()?;
            if proposal.tempo_changes.is_none() {
                for mark in &mut candidate.tempo_changes {
                    let offset = mark.tick % previous;
                    if offset >= next {
                        return Err("New meter cannot fit the current tempo marks".into());
                    }
                    mark.tick = mark.tick / previous * next + offset;
                }
            }
            let map_pedal_tick = |tick: u32| {
                let offset = tick % previous;
                (offset < next)
                    .then_some(tick / previous * next + offset)
                    .ok_or("New meter cannot fit the current pedal marks")
            };
            for track in &mut candidate.tracks {
                for span in &mut track.pedal {
                    span.start = map_pedal_tick(span.start)?;
                    span.end = map_pedal_tick(span.end)?;
                }
            }
        }
        if let Some(changes) = proposal.tempo_changes {
            candidate.tempo_changes = changes;
        }
        if let Some(key) = proposal.key {
            candidate.key = key;
        }
        for track in &mut candidate.tracks {
            track
                .measures
                .resize_with(track.measures.len() + proposal.append_bars, Vec::new);
        }
        let mut seen = HashSet::new();
        for edit in proposal.measures {
            if !seen.insert((edit.track_id.clone(), edit.bar)) {
                return Err("Duplicate measure edit".into());
            }
            let track = candidate
                .tracks
                .iter_mut()
                .find(|track| track.id == edit.track_id)
                .ok_or("Unknown track ID")?;
            let bar = track
                .measures
                .get_mut(edit.bar)
                .ok_or("Measure index outside the draft")?;
            let mut events = edit.events;
            for note in &mut events {
                let previous = bar
                    .iter()
                    .find(|old| old.start == note.start && old.voice == note.voice);
                if note.velocities.is_none() {
                    if let Some(old) = previous {
                        let velocities: Vec<_> = note
                            .pitches
                            .iter()
                            .map(|pitch| old.velocity(*pitch))
                            .collect();
                        if velocities.iter().any(|value| *value != DEFAULT_VELOCITY) {
                            note.velocities = Some(velocities);
                        }
                    }
                }
                if note.tie_from_previous.is_none() {
                    note.tie_from_previous = previous
                        .and_then(|old| old.tie_from_previous.as_ref())
                        .map(|pitches| {
                            pitches
                                .iter()
                                .copied()
                                .filter(|pitch| note.pitches.contains(pitch))
                                .collect::<Vec<_>>()
                        })
                        .filter(|pitches| !pitches.is_empty());
                }
            }
            *bar = events;
        }
        candidate.validate()?;
        self.current = candidate;
        Ok(self.summary())
    }

    pub fn read(&self, start: usize, count: usize) -> Result<Value, String> {
        let range = self.current.range(start, count)?;
        let tracks: Vec<_> = self.current.tracks.iter().map(|track| json!({
            "id":track.id,"name":track.name,"instrument":track.instrument,"muted":track.muted,
            "volume":track.volume.unwrap_or(100),"pan":track.pan.unwrap_or(0),"solo":track.solo,
            "clef":track.clef,"pianoPair":track.piano_pair,"pedal":track.pedal,"measures":track.measures[range.start..range.end]
        })).collect();
        Ok(json!({"draft":self.summary(), "startBar":start, "barCount":count, "tracks":tracks}))
    }

    pub fn summary(&self) -> Value {
        let diff = self.diff();
        let mut summary = json!({"title":self.current.title,"bpm":self.current.bpm,"meter":self.current.meter,"key":self.current.key,"masterVolume":self.current.master_volume.unwrap_or(100.0),
            "barCount":self.current.bars(),"appendBars":diff.append_bars,"changedMeasures":diff.measures.len(),
            "tempoChanges":self.current.tempo_changes,
            "durationSeconds":seconds_at(self.current.bpm, &self.current.tempo_changes, self.current.bars() as u32 * self.current.bar_ticks().unwrap_or(PPQ))});
        if let Some(edits) = self.note_edits() {
            summary["noteEdits"] = edits;
        }
        summary
    }

    fn diff(&self) -> Proposal {
        let mut measures = Vec::new();
        for (before, after) in self.original.tracks.iter().zip(&self.current.tracks) {
            for (bar, events) in after.measures.iter().enumerate() {
                if before.measures.get(bar).map(Vec::as_slice).unwrap_or(&[]) != events.as_slice() {
                    measures.push(MeasureEdit {
                        track_id: after.id.clone(),
                        bar,
                        events: events.clone(),
                    });
                }
            }
        }
        Proposal {
            title: (self.original.title != self.current.title).then(|| self.current.title.clone()),
            bpm: (self.original.bpm != self.current.bpm).then_some(self.current.bpm),
            tempo_changes: (self.original.tempo_changes != self.current.tempo_changes)
                .then(|| self.current.tempo_changes.clone()),
            meter: (self.original.meter != self.current.meter).then(|| self.current.meter.clone()),
            key: (self.original.key != self.current.key).then(|| self.current.key.clone()),
            append_bars: self.current.bars() - self.original.bars(),
            measures,
        }
    }

    pub fn final_proposal(&self) -> Value {
        let diff = self.diff();
        if diff.title.is_none()
            && diff.bpm.is_none()
            && diff.tempo_changes.is_none()
            && diff.meter.is_none()
            && diff.key.is_none()
            && diff.append_bars == 0
            && diff.measures.is_empty()
        {
            Value::Null
        } else {
            json!(diff)
        }
    }

    pub fn timing(&self) -> (u32, &str) {
        (self.current.bpm, &self.current.meter)
    }

    pub fn notes(&self, start: usize, count: usize) -> Result<(f64, Vec<RenderNote>), String> {
        let range = self.current.range(start, count)?;
        let capacity = self.current.bar_ticks()?;
        let from = range.start as u32 * capacity;
        let to = range.end as u32 * capacity;
        let time_at = |tick| seconds_at(self.current.bpm, &self.current.tempo_changes, tick);
        let start_time = time_at(from);
        let duration = time_at(to) - start_time;
        let mut notes = Vec::new();
        let soloing = self
            .current
            .tracks
            .iter()
            .any(|track| track.solo && !track.muted);
        for track in self
            .current
            .tracks
            .iter()
            .filter(|track| !track.muted && (!soloing || track.solo) && track.volume != Some(0))
        {
            struct PitchedSpan {
                start: u32,
                end: u32,
                midi: u8,
                velocity: u8,
            }
            let mut spans: Vec<PitchedSpan> = Vec::new();
            let mut last: [Option<usize>; 256] = [None; 256];
            for (bar, measure) in track.measures.iter().take(range.end).enumerate() {
                for note in measure {
                    let tick = bar as u32 * capacity + note.start;
                    for &midi in &note.pitches {
                        let pitch = usize::from(note.voice - 1) * 128 + usize::from(midi);
                        if let Some(index) = last[pitch] {
                            let previous = &mut spans[index];
                            if previous.end == tick
                                && note
                                    .tie_from_previous
                                    .as_ref()
                                    .is_some_and(|ties| ties.contains(&midi))
                            {
                                previous.end += note.duration;
                                continue;
                            }
                        }
                        last[pitch] = Some(spans.len());
                        spans.push(PitchedSpan {
                            start: tick,
                            end: tick + note.duration,
                            midi,
                            velocity: note.velocity(midi),
                        });
                    }
                }
            }
            if !track.pedal.is_empty() {
                let mut attacks = [u32::MAX; 128];
                for span in spans.iter_mut().rev() {
                    let midi = usize::from(span.midi);
                    let pedal = track
                        .pedal
                        .get(track.pedal.partition_point(|mark| mark.end <= span.end));
                    if let Some(mark) = pedal.filter(|mark| mark.start <= span.end) {
                        span.end = span.end.max(mark.end.min(attacks[midi]));
                    }
                    attacks[midi] = span.start;
                }
            }
            for span in spans.into_iter().filter(|span| {
                span.end > from && (track.instrument != Instrument::Drums || span.start >= from)
            }) {
                let first = span.start.max(from);
                let time = time_at(first);
                notes.push(RenderNote {
                    track_id: track.id.clone(),
                    bar: (first / capacity) as usize,
                    instrument: track.instrument,
                    midi: span.midi,
                    velocity: span.velocity,
                    gain: f64::from(track.volume.unwrap_or(100)) / 100.0
                        * (self.current.master_volume.unwrap_or(100.0) / 100.0),
                    start: time - start_time,
                    duration: time_at(span.end.min(to)) - time,
                    sample_offset: time - time_at(span.start),
                });
            }
        }
        notes.sort_by(|a, b| a.start.total_cmp(&b.start));
        Ok((duration, notes))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pedal_sustains_a_released_key_across_a_tempo_change_and_into_a_slice() {
        let score = json!({"title":"Damper check","composer":"","bpm":120,"meter":"4/4","key":"C",
            "tempoChanges":[{"tick":1920,"bpm":60}],
            "tracks":[{"id":"piano","name":"Piano","instrument":"piano","muted":false,
                "pedal":[{"start":1440,"end":2400}],
                "measures":[[{"start":1440,"duration":120,"pitches":[60],"velocities":[24]}],[]]}]});
        let draft = Draft::new(&score).unwrap();
        let (duration, notes) = draft.notes(1, 1).unwrap();
        assert_eq!(duration, 4.0);
        assert_eq!(notes.len(), 1);
        assert_eq!(notes[0].start, 0.0);
        assert_eq!(notes[0].sample_offset, 0.5);
        assert_eq!(notes[0].duration, 1.0);
        assert_eq!(notes[0].velocity, 24);
    }

    #[test]
    fn accepts_and_renders_two_simultaneous_voices_on_one_staff() {
        let score = json!({
            "title":"Held bass","composer":"","bpm":120,"meter":"4/4","key":"C","masterVolume":75.1,
            "tracks":[{"id":"left","name":"Piano left hand","instrument":"piano","muted":false,"clef":"bass","measures":[
                [{"start":0,"duration":240,"pitches":[55]},
                 {"start":0,"duration":1920,"pitches":[48],"voice":2},
                 {"start":480,"duration":240,"pitches":[57]}],
                [{"start":0,"duration":480,"pitches":[48],"voice":2,"tieFromPrevious":[48]}]
            ]}]
        });
        let mut draft = Draft::new(&score).unwrap();
        let (_, notes) = draft.notes(0, 2).unwrap();
        assert!(notes.iter().all(|note| (note.gain - 0.751).abs() < 1e-12));
        assert_eq!(
            notes
                .iter()
                .map(|note| (note.start, note.duration, note.midi))
                .collect::<Vec<_>>(),
            vec![(0.0, 0.25, 55), (0.0, 2.5, 48), (0.5, 0.25, 57)]
        );
        draft
            .edit(
                json!({"appendBars":0,"measures":[{"trackId":"left","bar":0,"events":[
                    {"start":0,"duration":240,"pitches":[56],"voice":1},
                    {"start":0,"duration":1920,"pitches":[48],"voice":2},
                    {"start":480,"duration":240,"pitches":[57],"voice":1}
                ]}]}),
                false,
            )
            .unwrap();
        assert_eq!(
            draft.final_proposal()["measures"][0]["events"][1]["voice"],
            2
        );
        assert_eq!(draft.notes(0, 2).unwrap().1[1].duration, 2.5);
    }

    #[test]
    fn draft_renders_tied_notes_across_tempo_marks() {
        let score = json!({
            "title":"Timed phrase","composer":"","bpm":120,"meter":"4/4","key":"C",
            "tempoChanges":[{"tick":1920,"bpm":60},{"tick":2400,"bpm":120}],
            "tracks":[{"id":"piano","name":"Piano","instrument":"piano","muted":false,"measures":[
                [{"start":1440,"duration":480,"pitches":[64]}],
                [{"start":0,"duration":480,"pitches":[64],"tieFromPrevious":[64]},
                 {"start":480,"duration":480,"pitches":[67]}]
            ]}]
        });
        let mut draft = Draft::new(&score).unwrap();
        let (duration, notes) = draft.notes(0, 2).unwrap();
        assert_eq!(duration, 4.5);
        assert_eq!(notes.len(), 2);
        assert_eq!((notes[0].start, notes[0].duration), (1.5, 1.5));
        assert_eq!((notes[1].start, notes[1].duration), (3.0, 0.5));
        assert_eq!(draft.summary()["durationSeconds"], 4.5);
        draft
            .edit(
                json!({"appendBars":0,"measures":[],"tempoChanges":[{"tick":1920,"bpm":80}]}),
                false,
            )
            .unwrap();
        assert_eq!(draft.notes(0, 2).unwrap().0, 5.0);
        assert_eq!(
            draft.final_proposal()["tempoChanges"],
            json!([{"tick":1920,"bpm":80}])
        );
    }

    #[test]
    fn draft_keeps_sustains_and_restarts_only_explicit_attacks() {
        let score = json!({
            "title":"Tie exercise","composer":"","bpm":120,"meter":"4/4","key":"C",
            "tracks":[{"id":"piano","name":"Piano","instrument":"piano","muted":false,"measures":[
                [{"start":1440,"duration":480,"pitches":[64],"velocities":[43]}],
                [{"start":0,"duration":720,"pitches":[64,67],"tieFromPrevious":[64],"velocities":[92,108]},
                 {"start":720,"duration":240,"pitches":[64]}]
            ]}]
        });
        let mut draft = Draft::new(&score).unwrap();
        let (_, notes) = draft.notes(0, 2).unwrap();
        assert_eq!(notes.len(), 3);
        assert_eq!(
            (notes[0].midi, notes[0].start, notes[0].duration),
            (64, 1.5, 1.25)
        );
        assert_eq!(
            (notes[2].midi, notes[2].start, notes[2].duration),
            (64, 2.75, 0.25)
        );
        let (_, clip) = draft.notes(1, 1).unwrap();
        assert_eq!((clip[0].start, clip[0].duration), (0.0, 0.75));
        assert_eq!((clip[0].velocity, clip[1].velocity), (43, 108));

        draft.edit(json!({
            "appendBars":0, "measures":[{"trackId":"piano","bar":1,"events":[
                {"start":0,"duration":720,"pitches":[64,67,69],"velocities":null}, {"start":720,"duration":240,"pitches":[64]}
            ]}]
        }), false).unwrap();
        assert_eq!(
            draft.final_proposal()["measures"][0]["events"][0]["tieFromPrevious"],
            json!([64])
        );
        assert_eq!(
            draft.final_proposal()["measures"][0]["events"][0]["velocities"],
            json!([92, 108, 84])
        );
        assert_eq!(draft.notes(0, 2).unwrap().1[0].duration, 1.25);
    }
}
