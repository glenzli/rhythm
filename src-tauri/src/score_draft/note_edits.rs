use super::{Draft, Note, Score, DEFAULT_VELOCITY};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap, HashSet};

#[derive(Clone, Debug, Deserialize, Eq, Hash, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct NoteAddress {
    track_id: String,
    bar: usize,
    start: u32,
    voice: u8,
    pitch: u8,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct NoteScope {
    notes: Vec<NoteAddress>,
    lock_pitch: bool,
    lock_rhythm: bool,
    pub(crate) reference_material_id: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct NoteEdit {
    note_id: usize,
    pitch: u8,
    start: u32,
    duration: u32,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct EditNotes {
    edits: Vec<NoteEdit>,
    #[serde(default)]
    reset: bool,
}

pub(super) struct NoteDraft {
    scope: NoteScope,
    edits: BTreeMap<usize, NoteEdit>,
}

pub(crate) fn note_edits_schema() -> Value {
    json!({"type":"array","items":{"type":"object","additionalProperties":false,
    "required":["noteId","pitch","start","duration"],"properties":{
        "noteId":{"type":"integer","description":"1-based position in scoreContext.target.noteScope.notes. Reuse this original ID after moving the note."},
        "pitch":{"type":"integer","description":"New MIDI pitch; repeat the original pitch when locked."},
        "start":{"type":"integer","description":"New offset in ticks within the same measure; repeat the original offset when rhythm is locked."},
        "duration":{"type":"integer","description":"New written duration in ticks; repeat the original when rhythm is locked."}
    }}})
}

fn note_at<'a>(score: &'a Score, address: &NoteAddress) -> Option<&'a Note> {
    score
        .tracks
        .iter()
        .find(|track| track.id == address.track_id)?
        .measures
        .get(address.bar)?
        .iter()
        .find(|note| {
            note.start == address.start
                && note.voice == address.voice
                && note.pitches.contains(&address.pitch)
        })
}

struct Replacement<'a> {
    address: &'a NoteAddress,
    before: &'a Note,
    edit: &'a NoteEdit,
}

fn rewrite_measure(events: &mut Vec<Note>, replacements: &[Replacement<'_>]) -> Result<(), String> {
    for Replacement { address, .. } in replacements {
        let note = events
            .iter_mut()
            .find(|event| event.start == address.start && event.voice == address.voice)
            .ok_or("The selected note no longer exists")?;
        let index = note
            .pitches
            .iter()
            .position(|pitch| *pitch == address.pitch)
            .ok_or("The selected pitch no longer exists")?;
        note.pitches.remove(index);
        if let Some(velocities) = &mut note.velocities {
            velocities.remove(index);
        }
        if let Some(ties) = &mut note.tie_from_previous {
            ties.retain(|pitch| *pitch != address.pitch);
        }
    }
    events.retain(|note| !note.pitches.is_empty());
    for Replacement {
        address,
        before,
        edit,
    } in replacements
    {
        let index = events
            .iter()
            .position(|event| event.start == edit.start && event.voice == address.voice);
        let mut note = if let Some(index) = index {
            if events[index].duration != edit.duration
                || events[index].pitches.contains(&edit.pitch)
            {
                return Err("These edits collide in the same voice; correct their start or duration together".into());
            }
            events.remove(index)
        } else {
            Note {
                start: edit.start,
                duration: edit.duration,
                voice: address.voice,
                pitches: Vec::new(),
                velocities: None,
                tie_from_previous: None,
            }
        };
        let mut tones: Vec<_> = note
            .pitches
            .iter()
            .map(|&pitch| (pitch, note.velocity(pitch)))
            .collect();
        tones.push((edit.pitch, before.velocity(address.pitch)));
        tones.sort_unstable();
        note.pitches = tones.iter().map(|(pitch, _)| *pitch).collect();
        note.velocities = tones
            .iter()
            .any(|(_, velocity)| *velocity != DEFAULT_VELOCITY)
            .then(|| tones.iter().map(|(_, velocity)| *velocity).collect());
        if before
            .tie_from_previous
            .as_ref()
            .is_some_and(|ties| ties.contains(&address.pitch))
        {
            note.tie_from_previous
                .get_or_insert_with(Vec::new)
                .push(edit.pitch);
        }
        events.push(note);
    }
    events.sort_by_key(|note| (note.start, note.voice));
    Ok(())
}

fn check_ties(track: &super::Track, capacity: u32) -> Result<(), String> {
    let mut previous: [Option<(&Note, u32)>; 2] = [None, None];
    for (bar, events) in track.measures.iter().enumerate() {
        for note in events {
            let tick = bar as u32 * capacity + note.start;
            let slot = &mut previous[usize::from(note.voice - 1)];
            if note.tie_from_previous.as_ref().is_some_and(|ties| {
                !ties.is_empty()
                    && !slot.is_some_and(|(old, end)| {
                        end == tick && ties.iter().all(|pitch| old.pitches.contains(pitch))
                    })
            }) {
                return Err("This edit breaks a tie. Include the connected noteheads and edit them together.".into());
            }
            *slot = Some((note, tick + note.duration));
        }
    }
    Ok(())
}

impl Draft {
    pub(crate) fn restrict_notes(&mut self, scope: NoteScope) -> Result<(), String> {
        let mut unique = HashSet::new();
        if scope.notes.is_empty()
            || scope
                .notes
                .iter()
                .any(|note| !unique.insert(note) || note_at(&self.original, note).is_none())
        {
            return Err("The note selection contains duplicate or missing noteheads. Select existing notes.".into());
        }
        self.note_draft = Some(NoteDraft {
            scope,
            edits: BTreeMap::new(),
        });
        Ok(())
    }

    pub(crate) fn reference_for_note_edit(&self) -> Option<&str> {
        self.note_draft
            .as_ref()?
            .scope
            .reference_material_id
            .as_deref()
    }

    pub(crate) fn note_edits(&self) -> Option<Value> {
        let draft = self.note_draft.as_ref()?;
        Some(json!(draft.edits.values().collect::<Vec<_>>()))
    }

    pub(crate) fn edit_notes(&mut self, input: EditNotes) -> Result<Value, String> {
        let draft = self
            .note_draft
            .as_mut()
            .ok_or("Select noteheads in Rhythm before using rhythm_edit_notes")?;
        let mut edits = if input.reset {
            BTreeMap::new()
        } else {
            draft.edits.clone()
        };
        let target = |id: usize| {
            id.checked_sub(1)
                .and_then(|index| draft.scope.notes.get(index))
                .ok_or("noteId is outside the selected noteheads")
        };
        let mut seen = HashSet::new();
        for edit in input.edits {
            if !seen.insert(edit.note_id) {
                return Err("Duplicate selected noteId".into());
            }
            let address = target(edit.note_id)?;
            let before = note_at(&self.original, address).ok_or("Selected note is missing")?;
            if draft.scope.lock_pitch && edit.pitch != address.pitch {
                return Err("Pitch is locked for the selected notes".into());
            }
            if draft.scope.lock_rhythm
                && (edit.start != address.start || edit.duration != before.duration)
            {
                return Err("Start and duration are locked for the selected notes".into());
            }
            if edit.pitch == address.pitch
                && edit.start == address.start
                && edit.duration == before.duration
            {
                edits.remove(&edit.note_id);
            } else {
                edits.insert(edit.note_id, edit);
            }
        }
        let mut replacements: HashMap<(&str, usize), Vec<Replacement<'_>>> = HashMap::new();
        for edit in edits.values() {
            let address = target(edit.note_id)?;
            let before = note_at(&self.original, address).ok_or("Selected note is missing")?;
            replacements
                .entry((&address.track_id, address.bar))
                .or_default()
                .push(Replacement {
                    address,
                    before,
                    edit,
                });
        }
        let mut candidate = self.original.clone();
        let capacity = candidate.bar_ticks()?;
        for track in &mut candidate.tracks {
            for (bar, events) in track.measures.iter_mut().enumerate() {
                if let Some(replacements) = replacements.get(&(track.id.as_str(), bar)) {
                    rewrite_measure(events, replacements)?;
                }
            }
        }
        candidate.validate()?;
        for track in &candidate.tracks {
            if replacements.keys().any(|(id, _)| *id == track.id) {
                check_ties(track, capacity)?;
            }
        }
        self.current = candidate;
        draft.edits = edits;
        Ok(self.summary())
    }
}
