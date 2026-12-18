use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    ops::Range,
};

const PPQ: u32 = 480;
const NOTE_GRID: u32 = PPQ / 4;
const MAX_BARS: usize = 64;
const DURATIONS: [u32; 8] = [120, 240, 360, 480, 720, 960, 1440, 1920];

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "lowercase")]
pub enum Instrument {
    Piano,
    Guitar,
    Drums,
}

impl Instrument {
    fn allows(self, pitch: u8) -> bool {
        match self {
            Self::Piano => (21..=108).contains(&pitch),
            Self::Guitar => (40..=83).contains(&pitch),
            Self::Drums => [36, 38, 42, 46].contains(&pitch),
        }
    }
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
struct Note {
    start: u32,
    duration: u32,
    pitches: Vec<u8>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Track {
    id: String,
    name: String,
    instrument: Instrument,
    muted: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    clef: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    piano_pair: Option<String>,
    measures: Vec<Vec<Note>>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
struct Score {
    title: String,
    composer: String,
    bpm: u32,
    meter: String,
    key: String,
    tracks: Vec<Track>,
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
    meter: Option<String>,
    key: Option<String>,
    append_bars: usize,
    measures: Vec<MeasureEdit>,
}

pub fn proposal_schema() -> Value {
    let event = json!({"type":"object","additionalProperties":false,"required":["start","duration","pitches"],
        "properties":{"start":{"type":"integer"},"duration":{"type":"integer"},"pitches":{"type":"array","items":{"type":"integer"}}}});
    let measure = json!({"type":"object","additionalProperties":false,"required":["trackId","bar","events"],
        "properties":{"trackId":{"type":"string"},"bar":{"type":"integer"},"events":{"type":"array","items":event}}});
    json!({"type":"object","additionalProperties":false,
        "required":["title","bpm","meter","key","appendBars","measures"],
        "properties":{"title":{"type":["string","null"]},"bpm":{"type":["integer","null"]},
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
        if !["C", "G", "D", "A", "F", "Bb", "Eb", "Am", "Gm"].contains(&self.key.as_str()) {
            return Err("Unsupported key signature".into());
        }
        let capacity = self.bar_ticks()?;
        let bars = self.bars();
        if self.tracks.is_empty() || self.tracks.len() > 12 || !(1..=MAX_BARS).contains(&bars) {
            return Err("Invalid track or bar count".into());
        }
        let mut ids = HashSet::new();
        let mut piano_pairs: HashMap<&str, Vec<&Track>> = HashMap::new();
        for track in &self.tracks {
            if track.id.is_empty()
                || !ids.insert(&track.id)
                || track.name.trim().is_empty()
                || track.name.encode_utf16().count() > 80
                || track.measures.len() != bars
            {
                return Err("Invalid track ID, name or measure count".into());
            }
            if let Some(clef) = &track.clef {
                if track.instrument == Instrument::Drums
                    || !["treble", "bass"].contains(&clef.as_str())
                {
                    return Err("Invalid track clef".into());
                }
            }
            if let Some(pair) = &track.piano_pair {
                if track.instrument != Instrument::Piano || pair.is_empty() {
                    return Err("Invalid piano pair".into());
                }
                piano_pairs.entry(pair.as_str()).or_default().push(track);
            }
            for (bar, notes) in track.measures.iter().enumerate() {
                let mut end = 0;
                for note in notes {
                    let valid_time = note.start >= end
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
                    if !valid_time || !valid_pitch {
                        return Err(format!("Invalid notes in track {} bar {} (0-based): check pitch range, grid, duration and overlap", track.id, bar));
                    }
                    end = note.start + note.duration;
                }
            }
        }
        for pair in piano_pairs.values() {
            if pair.len() != 2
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
pub struct Draft {
    original: Score,
    current: Score,
}

#[derive(Debug, Clone)]
pub struct RenderNote {
    pub track_id: String,
    pub bar: usize,
    pub instrument: Instrument,
    pub midi: u8,
    pub start: f64,
    pub duration: f64,
}

impl Draft {
    pub fn new(score: &Value) -> Result<Self, String> {
        let original: Score = serde_json::from_value(score.clone())
            .map_err(|error| format!("Invalid editable score: {error}"))?;
        original.validate()?;
        Ok(Self {
            current: original.clone(),
            original,
        })
    }

    pub fn edit(&mut self, value: Value, reset: bool) -> Result<Value, String> {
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
            return Err("Draft score exceeds 64 bars".into());
        }
        if let Some(title) = proposal.title {
            candidate.title = title;
        }
        if let Some(bpm) = proposal.bpm {
            candidate.bpm = bpm;
        }
        if let Some(meter) = proposal.meter {
            candidate.meter = meter;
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
            *bar = edit.events;
        }
        candidate.validate()?;
        self.current = candidate;
        Ok(self.summary())
    }

    pub fn read(&self, start: usize, count: usize) -> Result<Value, String> {
        let range = self.current.range(start, count)?;
        let tracks: Vec<_> = self.current.tracks.iter().map(|track| json!({
            "id":track.id,"name":track.name,"instrument":track.instrument,"muted":track.muted,
            "clef":track.clef,"pianoPair":track.piano_pair,"measures":track.measures[range.start..range.end]
        })).collect();
        Ok(json!({"draft":self.summary(), "startBar":start, "barCount":count, "tracks":tracks}))
    }

    pub fn summary(&self) -> Value {
        let diff = self.diff();
        json!({"title":self.current.title,"bpm":self.current.bpm,"meter":self.current.meter,"key":self.current.key,
            "barCount":self.current.bars(),"appendBars":diff.append_bars,"changedMeasures":diff.measures.len(),
            "durationSeconds":self.current.bars() as f64 * f64::from(self.current.bar_ticks().unwrap_or(PPQ)) * 60.0 / self.current.bpm as f64 / PPQ as f64})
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
        let tick_seconds = 60.0 / self.current.bpm as f64 / PPQ as f64;
        let duration = count as f64 * capacity as f64 * tick_seconds;
        let mut notes = Vec::new();
        for track in self.current.tracks.iter().filter(|track| !track.muted) {
            for bar in range.start..range.end {
                for note in &track.measures[bar] {
                    for &midi in &note.pitches {
                        notes.push(RenderNote {
                            track_id: track.id.clone(),
                            bar,
                            instrument: track.instrument,
                            midi,
                            start: ((bar - start) as f64 * capacity as f64 + f64::from(note.start))
                                * tick_seconds,
                            duration: f64::from(note.duration) * tick_seconds,
                        });
                    }
                }
            }
        }
        notes.sort_by(|a, b| a.start.total_cmp(&b.start));
        Ok((duration, notes))
    }
}
