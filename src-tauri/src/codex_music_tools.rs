use crate::{
    acoustic_cache::{AcousticCache, CachedRhythm},
    audio_analysis::{analyze_rhythm, analyze_segment, rounded, SegmentAnalysis},
    audio_pcm::{wav_url, Audio, SAMPLE_RATE},
    audio_render::{compare, SampleBank},
    codex_audio::PreparedFile,
    score_draft::{note_edits_schema, proposal_schema, Draft, EditNotes, NoteScope},
};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{de::DeserializeOwned, Deserialize};
use serde_json::{json, Value};
use std::{collections::HashMap, ops::Range, path::Path, sync::Arc};
use tauri::AppHandle;

const MAX_SEGMENT_SECONDS: f64 = 24.0;
const OVERVIEW: &str = "rhythm_audio_overview";
const SEGMENT: &str = "rhythm_analyze_segment";
const READ_DRAFT: &str = "rhythm_read_draft";
const EDIT_DRAFT: &str = "rhythm_edit_draft";
const EDIT_NOTES: &str = "rhythm_edit_notes";
const COMPARE_DRAFT: &str = "rhythm_compare_draft";

pub fn known_tool(name: &str) -> bool {
    matches!(
        name,
        OVERVIEW | SEGMENT | READ_DRAFT | EDIT_DRAFT | EDIT_NOTES | COMPARE_DRAFT
    )
}

pub fn tool_label(name: &str) -> &'static str {
    match name {
        OVERVIEW => "分析全曲节拍",
        SEGMENT => "分段听辨与频谱分析",
        READ_DRAFT => "检查乐谱草稿",
        EDIT_DRAFT => "修改乐谱草稿",
        EDIT_NOTES => "微调圈选音符",
        COMPARE_DRAFT => "合成并对照原音频",
        _ => "声学工具",
    }
}

fn tool(name: &str, description: &str, properties: Value, required: &[&str]) -> Value {
    json!({"type":"function","name":name,"description":description,
        "inputSchema":{"type":"object","additionalProperties":false,"properties":properties,"required":required}})
}

pub fn tool_specs() -> Vec<Value> {
    vec![
        tool(OVERVIEW, "Retrieve or compute the recording's global acoustic overview. Returns duration, onset periodicity, multiple tempo candidates (including half/double tempo), pulse phase, and local 15-second windows. Use when establishing or checking global timing. Reuses saved analysis for unchanged recordings.",
            json!({"audioIndex":{"type":"integer","description":"1-based index in scoreContext.attachments"}}), &["audioIndex"]),
        tool(SEGMENT, "Inspect a precisely chosen interval (up to 24 seconds) of a project recording. Reuses cached analysis for matching intervals, listed in the current attachment metadata. Returns absolute-time attacks, pulse positions, ranked MIDI pitch candidates and estimated note intervals, chroma, a pitch-time image, and optionally the actual clipped audio. Use the intervals needed for the latest request. Candidates may include other instruments or harmonics.",
            json!({"audioIndex":{"type":"integer"},"startSeconds":{"type":"number","description":"Absolute position in original recording (seconds)"},
                "endSeconds":{"type":"number","description":"Absolute end in original recording; maximum interval 24 seconds"},
                "includeAudio":{"type":"boolean","description":"Return the actual playable recording slice; defaults true"},
                "includePitchgram":{"type":"boolean","description":"Return pitch-time image; defaults true"}}), &["audioIndex","startSeconds","endSeconds"]),
        tool(READ_DRAFT, "Read the current private editable draft for a bar range, including exact track IDs, meter, tempo, key and all notes. Bar indices are zero-based. The saved project remains untouched.",
            json!({"startBar":{"type":"integer"},"barCount":{"type":"integer"}}), &["startBar","barCount"]),
        tool(EDIT_DRAFT, "Validate and apply a partial score proposal to the private draft, accumulating edits across calls. appendBars is incremental relative to the current draft. Measure replacements use absolute zero-based bars. Invalid edits are rejected atomically with an explanation so you can correct them. To start over from the user's current score, set reset to true. A staged edit is not yet applied to the user's project.",
            json!({"proposal":proposal_schema(),"reset":{"type":"boolean","description":"Start over from the original score before applying this edit; default false"}}), &["proposal"]),
        tool(EDIT_NOTES, "Stage precise corrections when scoreContext.target.scope is notes. Only the listed original noteheads can be moved or retuned within their own measure and voice. The editor enforces pitch and rhythm locks and protects all other notes, velocities and ties. Edits accumulate by noteId. Use reset to replace the accumulated edits. Check the chosen reference recording before editing when referenceMaterialId is set.",
            json!({"edits":note_edits_schema(),"reset":{"type":"boolean"}}), &["edits"]),
        tool(COMPARE_DRAFT, "Compare the selected bars of the current private draft against the corresponding original recording interval (up to 24 seconds), reusing source evidence where available. Returns onset and pitch diagnostics, active chroma similarity, and (by default) actual source and synthesized draft clips using Rhythm's samples. Absolute sourceStartSeconds is the recording time at the beginning of startBar; consult the project's sourceReferences when aligning. Compare only relevant passages. Mixed-instrument differences are not ground-truth error.",
            json!({"audioIndex":{"type":"integer"},"startBar":{"type":"integer","description":"Zero-based draft bar index"},"barCount":{"type":"integer"},
                "sourceStartSeconds":{"type":"number","description":"Absolute recording time aligned to the beginning of startBar"},
                "sourceEndSeconds":{"type":"number","description":"Optional absolute recording time at the end of the chosen bars, using a manual alignment if available. Defaults to the draft's duration after sourceStartSeconds."},
                "includeAudio":{"type":"boolean","description":"Return original and synthesized clips; default true"}}), &["audioIndex","startBar","barCount","sourceStartSeconds"]),
    ]
}

struct Material {
    file: PreparedFile,
    audio: Option<Audio>,
    decode_error: Option<String>,
    rhythm: Option<CachedRhythm>,
    segments: HashMap<(usize, usize), Arc<SegmentAnalysis>>,
    cache: Option<AcousticCache>,
}

impl Material {
    fn new(file: PreparedFile, cache_root: Option<&Path>) -> Self {
        let cache = cache_root.map(|root| AcousticCache::new(root, &file.fingerprint));
        Self {
            file,
            audio: None,
            decode_error: None,
            rhythm: None,
            segments: HashMap::new(),
            cache,
        }
    }

    fn metadata(&self, index: usize) -> Value {
        let mut metadata = self.file.metadata(index);
        if let Some(cache) = &self.cache {
            metadata["cachedEvidence"] = cache.inventory();
        }
        metadata
    }

    fn ensure_audio(&mut self) -> Result<(), String> {
        if let Some(error) = &self.decode_error {
            return Err(error.clone());
        }
        if self.audio.is_none() {
            match self.file.decode() {
                Ok(audio) => self.audio = Some(audio),
                Err(error) => {
                    let message = format!(
                        "Cannot decode {} for local acoustic analysis: {error}",
                        self.file.name
                    );
                    self.decode_error = Some(message.clone());
                    return Err(message);
                }
            }
        }
        Ok(())
    }

    fn ensure_rhythm(&mut self) -> Result<&'static str, String> {
        if self.rhythm.is_some() {
            return Ok("memory");
        }
        if let Some(cached) = self.cache.as_ref().and_then(AcousticCache::rhythm) {
            self.rhythm = Some(cached);
            return Ok("disk");
        }
        self.ensure_audio()?;
        let audio = self.audio.as_ref().unwrap();
        let rhythm = CachedRhythm::new(audio, analyze_rhythm(&audio.samples));
        let saved = self
            .cache
            .as_ref()
            .is_some_and(|cache| cache.save_rhythm(&rhythm));
        self.rhythm = Some(rhythm);
        Ok(if saved { "saved" } else { "computed" })
    }

    fn range(&mut self, start: f64, end: f64) -> Result<Range<usize>, String> {
        if !start.is_finite() || !end.is_finite() || start < 0.0 || end <= start {
            return Err("Invalid recording interval".into());
        }
        self.ensure_rhythm()?;
        let sample_count = self.rhythm.as_ref().unwrap().sample_count;
        let duration = sample_count as f64 / SAMPLE_RATE as f64;
        if start >= duration {
            return Err(format!(
                "Invalid interval for recording of {duration:.3} seconds"
            ));
        }
        let end = end.min(duration);
        if end - start > MAX_SEGMENT_SECONDS + 1e-6 {
            return Err(format!("Inspect a shorter interval (maximum {MAX_SEGMENT_SECONDS} seconds per detailed tool call)"));
        }
        let range = (start * SAMPLE_RATE as f64).round() as usize
            ..((end * SAMPLE_RATE as f64).round() as usize).min(sample_count);
        if range.is_empty() {
            return Err("Empty audio interval".into());
        }
        Ok(range)
    }

    fn segment(
        &mut self,
        range: &Range<usize>,
    ) -> Result<(Arc<SegmentAnalysis>, &'static str), String> {
        let key = (range.start, range.end);
        if let Some(analysis) = self.segments.get(&key) {
            return Ok((analysis.clone(), "memory"));
        }
        if let Some(cached) = self.cache.as_ref().and_then(|cache| cache.segment(range)) {
            let analysis = Arc::new(cached);
            self.segments.insert(key, analysis.clone());
            return Ok((analysis, "disk"));
        }
        self.ensure_rhythm()?;
        self.ensure_audio()?;
        let audio = self.audio.as_ref().unwrap();
        let rhythm = &self.rhythm.as_ref().unwrap().analysis;
        let analysis = Arc::new(analyze_segment(&audio.samples, rhythm, range.clone()));
        let saved = self
            .cache
            .as_ref()
            .is_some_and(|cache| cache.save_segment(range, &analysis));
        self.segments.insert(key, analysis.clone());
        Ok((analysis, if saved { "saved" } else { "computed" }))
    }

    fn overview(&mut self) -> Result<Value, String> {
        let cache_status = self.ensure_rhythm()?;
        let mut overview = self.rhythm.as_ref().unwrap().overview.clone();
        overview["name"] = json!(self.file.name);
        overview["cacheStatus"] = json!(cache_status);
        Ok(overview)
    }

    fn clip(&mut self, range: Range<usize>) -> Result<&[f32], String> {
        self.ensure_audio()?;
        self.audio
            .as_ref()
            .unwrap()
            .samples
            .get(range)
            .ok_or("Recording length changed since analysis".into())
    }
}

fn cache_label(status: &str) -> &'static str {
    match status {
        "disk" | "memory" => " · 复用声学分析",
        "saved" => " · 已保存声学分析",
        _ => "",
    }
}

pub struct Workspace {
    materials: Vec<Material>,
    draft: Draft,
    bank: SampleBank,
    supports_audio: bool,
    supports_image: bool,
    source_references: Vec<Value>,
    edit_scope: Option<MeasureScope>,
    note_reference_checked: bool,
}

#[derive(Deserialize)]
#[serde(
    tag = "scope",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
enum MeasureScope {
    Range {
        track_ids: Vec<String>,
        start_bar: usize,
        end_bar: usize,
    },
    Revision {
        measures: Vec<MeasureAddress>,
    },
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MeasureAddress {
    track_id: String,
    bar: usize,
}

impl MeasureScope {
    fn allows(&self, track_id: &str, bar: usize) -> bool {
        match self {
            Self::Range {
                track_ids,
                start_bar,
                end_bar,
            } => {
                (*start_bar..=*end_bar).contains(&bar) && track_ids.iter().any(|id| id == track_id)
            }
            Self::Revision { measures } => measures
                .iter()
                .any(|measure| measure.bar == bar && measure.track_id == track_id),
        }
    }

    fn validate_proposal(&self, proposal: &Value) -> Result<(), String> {
        let allowed = proposal["appendBars"].as_u64() == Some(0)
            && ["title", "bpm", "tempoChanges", "meter", "key"]
                .iter()
                .all(|field| proposal[*field].is_null())
            && proposal["measures"].as_array().is_some_and(|edits| {
                edits.iter().all(|edit| {
                    let track_id = edit["trackId"].as_str();
                    let bar = edit["bar"]
                        .as_u64()
                        .and_then(|bar| usize::try_from(bar).ok());
                    track_id
                        .zip(bar)
                        .is_some_and(|(id, bar)| self.allows(id, bar))
                })
            });
        if !allowed {
            return Err(match self {
                Self::Range { .. } => "Edit exceeds the selected measure range. Use only the selected track IDs and bars; keep global settings and bar count unchanged.",
                Self::Revision { .. } => "Edit exceeds the proposal revision scope. Use only the listed track ID and bar pairs and keep global settings and bar count unchanged.",
            }.into());
        }
        Ok(())
    }
}

pub struct ToolResult {
    pub content_items: Vec<Value>,
    pub success: bool,
    pub summary: String,
}

impl ToolResult {
    fn text(value: Value, summary: String) -> Self {
        Self {
            content_items: vec![json!({"type":"inputText","text":value.to_string()})],
            success: true,
            summary,
        }
    }

    pub fn failure(error: String) -> Self {
        Self {
            content_items: vec![
                json!({"type":"inputText","text":json!({"error":error}).to_string()}),
            ],
            success: false,
            summary: error,
        }
    }

    fn audio(&mut self, label: &str, samples: &[f32]) {
        self.content_items
            .push(json!({"type":"inputText","text":label}));
        self.content_items
            .push(json!({"type":"inputAudio","audioUrl":wav_url(samples)}));
    }

    pub fn response(&self) -> Value {
        json!({"contentItems":self.content_items,"success":self.success})
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct OverviewArgs {
    audio_index: usize,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SegmentArgs {
    audio_index: usize,
    start_seconds: f64,
    end_seconds: f64,
    include_audio: Option<bool>,
    include_pitchgram: Option<bool>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ReadArgs {
    start_bar: usize,
    bar_count: usize,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct EditArgs {
    proposal: Value,
    #[serde(default)]
    reset: bool,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CompareArgs {
    audio_index: usize,
    start_bar: usize,
    bar_count: usize,
    source_start_seconds: f64,
    source_end_seconds: Option<f64>,
    include_audio: Option<bool>,
}

fn args<T: DeserializeOwned>(value: Value) -> Result<T, String> {
    serde_json::from_value(value).map_err(|error| format!("Invalid tool arguments: {error}"))
}

impl Workspace {
    pub fn new(
        files: Vec<PreparedFile>,
        score: &Value,
        app: Option<AppHandle>,
        cache_root: Option<&Path>,
        supports_audio: bool,
        supports_image: bool,
    ) -> Result<Self, String> {
        Ok(Self {
            materials: files
                .into_iter()
                .map(|file| Material::new(file, cache_root))
                .collect(),
            draft: Draft::new(score)?,
            bank: SampleBank::new(app),
            supports_audio,
            supports_image,
            source_references: Vec::new(),
            edit_scope: None,
            note_reference_checked: false,
        })
    }

    pub fn catalog(&self) -> Vec<Value> {
        self.materials
            .iter()
            .enumerate()
            .map(|(index, material)| material.metadata(index + 1))
            .collect()
    }

    pub fn add_recording(&mut self, file: PreparedFile, cache_root: Option<&Path>) -> Value {
        let material = Material::new(file, cache_root);
        let metadata = material.metadata(self.materials.len() + 1);
        self.materials.push(material);
        metadata
    }

    pub fn source_references(&self) -> &[Value] {
        &self.source_references
    }

    pub fn restrict_to(&mut self, target: &Value) -> Result<(), String> {
        if target["scope"] == "notes" {
            let scope: NoteScope = args(target["noteScope"].clone())?;
            if scope
                .reference_material_id
                .as_ref()
                .is_some_and(|id| !self.materials.iter().any(|item| &item.file.id == id))
            {
                return Err("The selected note reference is unavailable in the project".into());
            }
            return self.draft.restrict_notes(scope);
        }
        if !matches!(target["scope"].as_str(), Some("range" | "revision")) {
            return Ok(());
        }
        let scope: MeasureScope = args(target.clone())?;
        match &scope {
            MeasureScope::Range {
                track_ids,
                start_bar,
                end_bar,
            } => {
                if start_bar > end_bar
                    || track_ids.is_empty()
                    || !track_ids
                        .iter()
                        .all(|id| self.draft.has_measure(id, *end_bar))
                {
                    return Err("Invalid selected tracks or measure range".into());
                }
            }
            MeasureScope::Revision { measures } => {
                if measures.is_empty()
                    || !measures
                        .iter()
                        .all(|measure| self.draft.has_measure(&measure.track_id, measure.bar))
                {
                    return Err("Invalid measures for proposal revision".into());
                }
            }
        }
        self.edit_scope = Some(scope);
        Ok(())
    }

    fn material(&mut self, index: usize) -> Result<&mut Material, String> {
        index
            .checked_sub(1)
            .and_then(|index| self.materials.get_mut(index))
            .ok_or("Unknown audioIndex; use the latest 1-based project recording index".into())
    }

    pub fn execute(&mut self, name: &str, input: Value) -> ToolResult {
        match self.execute_checked(name, input) {
            Ok(result) => result,
            Err(error) => ToolResult::failure(error),
        }
    }

    fn execute_checked(&mut self, name: &str, input: Value) -> Result<ToolResult, String> {
        match name {
            OVERVIEW => {
                let input: OverviewArgs = args(input)?;
                let supports_audio = self.supports_audio;
                let material = self.material(input.audio_index)?;
                let mut overview = match material.overview() {
                    Ok(overview) => overview,
                    Err(error) if supports_audio => {
                        if let Some(audio_url) = material.file.fallback_audio() {
                            let mut result = ToolResult::text(
                                json!({"audioIndex":input.audio_index,"analysisError":error,
                                "delivery":"wholeOnly","interpretation":"Local decoding failed; actual audio follows. Segment diagnostics are unavailable."}),
                                "本地解码失败 · 提供原音频".into(),
                            );
                            result
                                .content_items
                                .push(json!({"type":"inputAudio","audioUrl":audio_url}));
                            return Ok(result);
                        }
                        return Err(error);
                    }
                    Err(error) => return Err(error),
                };
                overview["audioIndex"] = json!(input.audio_index);
                overview["materialId"] = json!(material.file.id);
                let tempo = overview["preferredPulseBpm"]
                    .as_f64()
                    .map(|value| format!("约 {value:.1} BPM"))
                    .unwrap_or("节拍不明确".into());
                let summary = format!(
                    "{} · {:.1} 秒{}",
                    tempo,
                    overview["durationSeconds"].as_f64().unwrap_or_default(),
                    cache_label(overview["cacheStatus"].as_str().unwrap_or_default())
                );
                Ok(ToolResult::text(overview, summary))
            }
            SEGMENT => {
                let input: SegmentArgs = args(input)?;
                let include_audio = self.supports_audio && input.include_audio.unwrap_or(true);
                let include_pitchgram =
                    self.supports_image && input.include_pitchgram.unwrap_or(true);
                let reference = self.draft.reference_for_note_edit().map(str::to_owned);
                let material = self.material(input.audio_index)?;
                let is_reference = reference.as_ref() == Some(&material.file.id);
                let range = material.range(input.start_seconds, input.end_seconds)?;
                let (analysis, cache_status) = material.segment(&range)?;
                let mut value = analysis.evidence();
                value["audioIndex"] = json!(input.audio_index);
                value["materialId"] = json!(material.file.id);
                value["cacheStatus"] = json!(cache_status);
                value["audioIncluded"] = json!(include_audio);
                value["pitchgramIncluded"] = json!(include_pitchgram);
                let summary = format!(
                    "{:.2}–{:.2} 秒 · {} 个起音 · {} 个音高候选{}",
                    analysis.start,
                    analysis.end,
                    analysis.onsets.len(),
                    value["noteCandidateCount"],
                    cache_label(cache_status)
                );
                let mut result = ToolResult::text(value, summary);
                if include_pitchgram {
                    result.content_items.push(json!({"type":"inputText","text":format!("Pitchgram: x is absolute recording time from {:.3} to {:.3}s; vertical axis is MIDI pitch 21–108, high pitches at top. Brighter colors indicate stronger harmonic salience. Vertical grid is one second relative to the left edge; labels are rounded absolute seconds.",analysis.start,analysis.end)}));
                    result.content_items.push(json!({"type":"inputImage","imageUrl":format!("data:image/png;base64,{}",STANDARD.encode(analysis.pitchgram()?))}));
                }
                if include_audio {
                    result.audio(&format!("Actual recording {}: {:.3}–{:.3} seconds (absolute recording position).",input.audio_index,analysis.start,analysis.end),
                        material.clip(range)?);
                }
                self.note_reference_checked |= is_reference;
                Ok(result)
            }
            READ_DRAFT => {
                let input: ReadArgs = args(input)?;
                let value = self.draft.read(input.start_bar, input.bar_count)?;
                Ok(ToolResult::text(
                    value,
                    format!(
                        "第 {}–{} 小节",
                        input.start_bar + 1,
                        input.start_bar + input.bar_count
                    ),
                ))
            }
            EDIT_DRAFT => {
                let input: EditArgs = args(input)?;
                if let Some(scope) = &self.edit_scope {
                    scope.validate_proposal(&input.proposal)?;
                }
                let value = self.draft.edit(input.proposal, input.reset)?;
                let summary = format!(
                    "累计 {} 个小节修改 · {} BPM",
                    value["changedMeasures"], value["bpm"]
                );
                Ok(ToolResult::text(value, summary))
            }
            EDIT_NOTES => {
                if self.draft.reference_for_note_edit().is_some() && !self.note_reference_checked {
                    return Err("Analyze the chosen reference recording with rhythm_analyze_segment before editing these notes.".into());
                }
                let value = self.draft.edit_notes(args::<EditNotes>(input)?)?;
                let count = value["noteEdits"].as_array().map_or(0, Vec::len);
                Ok(ToolResult::text(value, format!("累计 {count} 处音符改动")))
            }
            COMPARE_DRAFT => {
                let input: CompareArgs = args(input)?;
                let (duration, notes) = self.draft.notes(input.start_bar, input.bar_count)?;
                let include_audio = self.supports_audio && input.include_audio.unwrap_or(true);
                let (bpm, meter) = self.draft.timing();
                let meter = meter.to_owned();
                if duration > MAX_SEGMENT_SECONDS + 1e-6 {
                    return Err(format!("Compare fewer bars at once; current range is {:.2} seconds, maximum {MAX_SEGMENT_SECONDS}",duration));
                }
                let material = self.material(input.audio_index)?;
                let range = material.range(
                    input.source_start_seconds,
                    input
                        .source_end_seconds
                        .unwrap_or(input.source_start_seconds + duration),
                )?;
                let (analysis, cache_status) = material.segment(&range)?;
                let source_clip = if include_audio {
                    Some(material.clip(range)?.to_vec())
                } else {
                    None
                };
                let reference = json!({"materialId":material.file.id,"sourceFingerprint":material.file.fingerprint,
                    "startBar":input.start_bar,"barCount":input.bar_count,"sourceStartSeconds":analysis.start,
                    "sourceEndSeconds":analysis.end,"bpm":bpm,"meter":meter});
                let mut value = compare(&analysis, &notes);
                value["audioIndex"] = json!(input.audio_index);
                value["startBar"] = json!(input.start_bar);
                value["barCount"] = json!(input.bar_count);
                value["draftDurationSeconds"] = json!(rounded(duration));
                value["cacheStatus"] = json!(cache_status);
                value["audioIncluded"] = json!(include_audio);
                let timing = value["meanMatchedOnsetErrorMs"]
                    .as_f64()
                    .map(|error| format!(" · 平均偏差 {error:.0} ms"))
                    .unwrap_or_default();
                let summary = format!(
                    "第 {}–{} 小节 · 原声 {:.2}–{:.2} 秒 · 草稿起音 {}/{} · 原声覆盖 {}/{} · 音级相似度 {}{}{}",
                    input.start_bar + 1,
                    input.start_bar + input.bar_count,
                    analysis.start,
                    analysis.end,
                    value["matchedOnsets"],
                    value["draftOnsetCount"],
                    value["matchedOnsets"],
                    value["sourceOnsetCount"],
                    value["activeChromaSimilarity"],
                    timing,
                    cache_label(cache_status),
                );
                let mut result = ToolResult::text(value, summary);
                if let Some(source_clip) = source_clip {
                    let render_duration = input
                        .source_end_seconds
                        .map_or(analysis.end - analysis.start, |_| duration);
                    let rendered = self.bank.render(&notes, render_duration)?;
                    result.audio("A: Actual original recording segment.", &source_clip);
                    result.audio("B: Synthesized draft for the corresponding measures, using Rhythm's bundled samples.", &rendered);
                }
                // These are observed comparison intervals, not claims that the
                // corresponding draft or alignment has been accepted by the user.
                self.note_reference_checked |=
                    self.draft.reference_for_note_edit() == reference["materialId"].as_str();
                if !self.source_references.contains(&reference) {
                    self.source_references.push(reference);
                }
                Ok(result)
            }
            _ => Err("Unknown Rhythm tool".into()),
        }
    }

    pub fn final_proposal(&self) -> Value {
        self.draft.final_proposal()
    }

    pub fn note_edits(&self) -> Option<Value> {
        self.draft.note_edits()
    }

    pub fn direct_proposal(&mut self, proposal: Value) -> Result<Value, String> {
        if proposal.is_null() {
            return Ok(Value::Null);
        }
        if let Some(scope) = &self.edit_scope {
            scope.validate_proposal(&proposal)?;
        }
        self.draft.edit(proposal, true)?;
        Ok(self.draft.final_proposal())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::audio_pcm::{decode_file, wav_bytes};

    fn tone_sequence(pitches: &[u8], bpm: f64) -> Vec<f32> {
        let beat = (SAMPLE_RATE as f64 * 60.0 / bpm).round() as usize;
        let note_length = beat * 9 / 10;
        let mut samples = Vec::new();
        for &pitch in pitches {
            let frequency = 440.0 * 2.0_f64.powf((pitch as f64 - 69.0) / 12.0);
            for index in 0..beat {
                let time = index as f64 / SAMPLE_RATE as f64;
                let envelope = if index >= note_length {
                    0.0
                } else {
                    (index as f64 / 120.0)
                        .min((note_length - index) as f64 / 160.0)
                        .min(1.0)
                };
                let angle = std::f64::consts::TAU * time * frequency;
                samples.push((0.45 * envelope * (angle.sin() + 0.2 * (2.0 * angle).sin())) as f32);
            }
        }
        samples
    }

    fn text_result(result: &ToolResult) -> Value {
        assert!(result.success, "{}", result.summary);
        serde_json::from_str(result.content_items[0]["text"].as_str().unwrap()).unwrap()
    }

    fn score() -> Value {
        json!({"title":"Test", "composer":"", "key":"C", "meter":"4/4", "bpm":120,
            "tracks":[{"id":"right","name":"Right","instrument":"piano","clef":"treble","pianoPair":"piano","muted":false,"measures":[[]]},
                {"id":"left","name":"Left","instrument":"piano","clef":"bass","pianoPair":"piano","muted":false,"measures":[[]]}]})
    }

    fn edit(pitches: &[u8], bar: usize, append_bars: usize) -> Value {
        let events: Vec<_> = pitches
            .iter()
            .enumerate()
            .map(|(index, pitch)| json!({"start":index*480,"duration":480,"pitches":[pitch]}))
            .collect();
        json!({"proposal":{"title":null,"bpm":null,"meter":null,"key":null,"appendBars":append_bars,
            "measures":[{"trackId":"right","bar":bar,"events":events}]}})
    }

    #[test]
    fn note_correction_requires_its_reference_and_only_changes_authorized_noteheads() {
        let directory = tempfile::tempdir().unwrap();
        let recording = wav_bytes(&tone_sequence(&[65, 72], 120.0));
        let attachments = ["speech", "reference"].map(|id| crate::codex_audio::AudioAttachment {
            id: id.into(),
            name: format!("{id}.wav"),
            mime: "audio/wav".into(),
            size: recording.len(),
            data_url: format!("data:audio/wav;base64,{}", STANDARD.encode(&recording)),
            selected: true,
        });
        let prepared = crate::codex_audio::prepare_audio(&attachments).unwrap();
        let mut initial = score();
        initial["tracks"][0]["measures"][0] = json!([
            {"start":0,"duration":480,"pitches":[60,64,67],"velocities":[62,71,80]},
            {"start":0,"duration":1920,"pitches":[48],"voice":2},
            {"start":480,"duration":480,"pitches":[72]}
        ]);
        let mut workspace = Workspace::new(
            prepared.files,
            &initial,
            None,
            Some(directory.path()),
            false,
            false,
        )
        .unwrap();
        workspace
            .restrict_to(&json!({"scope":"notes","noteScope":{
                "notes":[{"trackId":"right","bar":0,"start":0,"voice":1,"pitch":64}],
                "lockPitch":false,"lockRhythm":true,"referenceMaterialId":"reference"
            }}))
            .unwrap();
        let correction = json!({"edits":[{"noteId":1,"pitch":65,"start":0,"duration":480}]});
        assert!(!workspace.execute(EDIT_NOTES, correction.clone()).success);
        assert!(
            workspace
                .execute(
                    SEGMENT,
                    json!({"audioIndex":1,"startSeconds":0.0,"endSeconds":1.0})
                )
                .success
        );
        assert!(!workspace.execute(EDIT_NOTES, correction.clone()).success);
        assert!(
            workspace
                .execute(
                    SEGMENT,
                    json!({"audioIndex":2,"startSeconds":0.0,"endSeconds":1.0})
                )
                .success
        );
        assert!(!workspace.execute(EDIT_DRAFT, edit(&[99], 0, 0)).success);
        assert!(workspace
            .direct_proposal(edit(&[99], 0, 0)["proposal"].clone())
            .is_err());
        assert!(
            !workspace
                .execute(
                    EDIT_NOTES,
                    json!({"edits":[{"noteId":2,"pitch":65,"start":0,"duration":480}]})
                )
                .success
        );
        assert!(
            !workspace
                .execute(
                    EDIT_NOTES,
                    json!({"edits":[{"noteId":1,"pitch":65,"start":120,"duration":480}]})
                )
                .success
        );
        assert_eq!(workspace.note_edits().unwrap(), json!([]));
        let changed = text_result(&workspace.execute(EDIT_NOTES, correction.clone()));
        assert_eq!(changed["noteEdits"], correction["edits"]);
        let read = text_result(&workspace.execute(READ_DRAFT, json!({"startBar":0,"barCount":1})));
        let mut expected = initial["tracks"][0]["measures"][0].clone();
        expected[0]["pitches"] = json!([60, 65, 67]);
        assert_eq!(read["tracks"][0]["measures"][0], expected);
        assert_eq!(
            read["tracks"][1]["measures"],
            initial["tracks"][1]["measures"]
        );
    }

    #[test]
    fn cached_recording_evidence_survives_new_drafts_without_decoding_for_score_edits() {
        let directory = tempfile::tempdir().unwrap();
        let wav = wav_bytes(&tone_sequence(&[60, 64, 62, 67], 120.0));
        let mut attachment = crate::codex_audio::AudioAttachment {
            id: "first".into(),
            name: "melody.wav".into(),
            mime: "audio/wav".into(),
            size: wav.len(),
            data_url: format!("data:audio/wav;base64,{}", STANDARD.encode(wav)),
            selected: false,
        };
        let new_workspace = |attachment: &crate::codex_audio::AudioAttachment, score: &Value| {
            let prepared =
                crate::codex_audio::prepare_audio(std::slice::from_ref(attachment)).unwrap();
            Workspace::new(
                prepared.files,
                score,
                None,
                Some(directory.path()),
                false,
                false,
            )
            .unwrap()
        };
        let mut first = new_workspace(&attachment, &score());
        text_result(&first.execute(EDIT_DRAFT, edit(&[60, 64, 62, 67], 0, 0)));
        assert!(first.materials[0].audio.is_none());
        let overview = text_result(&first.execute(OVERVIEW, json!({"audioIndex":1})));
        let range = json!({"audioIndex":1,"startSeconds":0.0,"endSeconds":2.0,"includeAudio":false,"includePitchgram":false});
        let evidence = text_result(&first.execute(SEGMENT, range.clone()));
        assert_eq!(overview["cacheStatus"], "saved");
        assert_eq!(evidence["cacheStatus"], "saved");
        drop(first);
        attachment.name = "same-source.wav".into();
        attachment.id = "second".into();
        let mut next_score = score();
        next_score["tracks"][1]["measures"][0] = json!([{"start":0,"duration":960,"pitches":[48]}]);
        let mut reopened = new_workspace(&attachment, &next_score);
        assert_eq!(reopened.catalog()[0]["cachedEvidence"]["segmentCount"], 1);
        let cached = text_result(&reopened.execute(OVERVIEW, json!({"audioIndex":1})));
        assert_eq!(cached["cacheStatus"], "disk");
        let cached_segment = text_result(&reopened.execute(SEGMENT, range));
        assert_eq!(cached_segment["cacheStatus"], "disk");
        assert_eq!(cached_segment["noteCandidates"], evidence["noteCandidates"]);
        assert!(
            reopened.materials[0].audio.is_none(),
            "cached numerical evidence must not decode again"
        );
        text_result(&reopened.execute(EDIT_DRAFT, edit(&[64], 0, 0)));
        let proposal = reopened.final_proposal();
        assert_eq!(proposal["measures"].as_array().unwrap().len(), 1);
        assert_eq!(proposal["measures"][0]["trackId"], "right");
    }

    #[test]
    fn selected_measures_restrict_both_staged_and_direct_proposals() {
        let mut workspace = Workspace::new(Vec::new(), &score(), None, None, false, false).unwrap();
        workspace
            .restrict_to(&json!({"scope":"range","trackIds":["right"],"startBar":0,"endBar":0}))
            .unwrap();
        let allowed = edit(&[60], 0, 0);
        assert!(workspace.execute(EDIT_DRAFT, allowed.clone()).success);
        let mut outside = allowed["proposal"].clone();
        outside["measures"][0]["trackId"] = json!("left");
        assert!(
            !workspace
                .execute(EDIT_DRAFT, json!({"proposal":outside}))
                .success
        );
        assert!(workspace.direct_proposal(outside).is_err());
        let timing = json!({"appendBars":0,"measures":[],"tempoChanges":[{"tick":480,"bpm":84}]});
        assert!(
            !workspace
                .execute(EDIT_DRAFT, json!({"proposal":timing}))
                .success
        );
        assert!(workspace.direct_proposal(timing).is_err());
        assert!(!workspace.execute(EDIT_DRAFT, edit(&[62], 1, 1)).success);
        assert_eq!(
            workspace.final_proposal()["measures"],
            allowed["proposal"]["measures"]
        );
    }

    #[test]
    fn proposal_revision_preserves_adopted_measures_and_disallows_crossing_staff_addresses() {
        let mut base = score();
        for track in base["tracks"].as_array_mut().unwrap() {
            track["measures"] = json!([[], [], []]);
        }
        base["tracks"][0]["measures"][1] = json!([{"start":0,"duration":480,"pitches":[62]}]);
        let mut workspace = Workspace::new(Vec::new(), &base, None, None, false, false).unwrap();
        workspace
            .restrict_to(&json!({"scope":"revision","measures":[
                {"trackId":"right","bar":0}, {"trackId":"left","bar":2}
            ]}))
            .unwrap();
        let right = edit(&[60], 0, 0)["proposal"].clone();
        let mut left = edit(&[48], 2, 0)["proposal"].clone();
        left["measures"][0]["trackId"] = json!("left");
        assert!(
            workspace
                .execute(EDIT_DRAFT, json!({"proposal":right}))
                .success
        );
        assert!(
            workspace
                .execute(EDIT_DRAFT, json!({"proposal":left}))
                .success
        );
        assert!(!workspace.execute(EDIT_DRAFT, edit(&[65], 1, 0)).success);
        assert!(workspace
            .direct_proposal(edit(&[65], 2, 0)["proposal"].clone())
            .is_err());
        let adopted =
            text_result(&workspace.execute(READ_DRAFT, json!({"startBar":1,"barCount":1})));
        assert_eq!(
            adopted["tracks"][0]["measures"][0][0]["pitches"],
            json!([62])
        );
        let result = workspace.final_proposal();
        assert_eq!(result["measures"].as_array().unwrap().len(), 2);
        assert_eq!(result["measures"][0]["trackId"], "right");
        assert_eq!(result["measures"][1]["trackId"], "left");
    }

    #[test]
    fn detects_a_repeated_pulse_without_collapsing_half_double_candidates() {
        let samples = tone_sequence(&[60, 64, 62, 67].repeat(8), 112.0);
        let overview = analyze_rhythm(&samples).overview(samples.len() as f64 / SAMPLE_RATE as f64);
        let preferred = overview["preferredPulseBpm"].as_f64().unwrap();
        assert!((preferred - 112.0).abs() < 2.0, "{overview}");
        assert!(overview["tempoCandidates"]
            .as_array()
            .unwrap()
            .iter()
            .any(|tempo| (tempo["bpm"].as_f64().unwrap() - 56.0).abs() < 2.0));
    }

    #[test]
    fn sustained_tone_does_not_create_repeated_note_attacks() {
        let samples: Vec<_> = (0..SAMPLE_RATE * 3)
            .map(|index| {
                let t = index as f32 / SAMPLE_RATE as f32;
                0.12 * (1.0 + 0.004 * (std::f32::consts::TAU * 10.0 * t).sin())
                    * (std::f32::consts::TAU * 440.0 * t).sin()
            })
            .collect();
        let rhythm = analyze_rhythm(&samples);
        assert!(
            rhythm.onsets.len() <= 2,
            "tiny sustained spectral variation must not create repeated attacks"
        );
    }

    #[test]
    fn acoustic_tools_provide_actual_clips_and_iteratively_compare_an_atomic_draft() {
        let directory = tempfile::tempdir().unwrap();
        let pitches = [60, 64, 62, 67];
        let samples = tone_sequence(&pitches, 120.0);
        let recording = wav_bytes(&samples);
        let attachment = crate::codex_audio::AudioAttachment {
            id: "melody".into(),
            name: "melody.wav".into(),
            mime: "audio/wav".into(),
            size: recording.len(),
            data_url: format!("data:audio/wav;base64,{}", STANDARD.encode(recording)),
            selected: true,
        };
        let prepared =
            crate::codex_audio::prepare_audio(std::slice::from_ref(&attachment)).unwrap();
        let mut workspace = Workspace::new(
            prepared.files,
            &score(),
            None,
            Some(directory.path()),
            true,
            true,
        )
        .unwrap();
        assert_eq!(workspace.catalog()[0]["delivery"], "onDemandSegments");
        assert!(
            workspace.materials[0].audio.is_none(),
            "cataloguing must not decode audio"
        );
        let overview = text_result(&workspace.execute(OVERVIEW, json!({"audioIndex":1})));
        assert_eq!(overview["durationSeconds"], 2.0);
        assert_eq!(
            overview["onsetCount"], 4,
            "isolated tone releases should not produce extra attacks"
        );
        let segment = workspace.execute(
            SEGMENT,
            json!({"audioIndex":1,"startSeconds":0.5,"endSeconds":1.5}),
        );
        let evidence = text_result(&segment);
        assert_eq!(evidence["startSeconds"], 0.5);
        assert!(evidence["noteCandidates"]
            .as_array()
            .unwrap()
            .iter()
            .any(|note| note["midi"] == 64));
        let image = segment
            .content_items
            .iter()
            .find(|item| item["type"] == "inputImage")
            .unwrap()["imageUrl"]
            .as_str()
            .unwrap();
        assert!(STANDARD
            .decode(image.split_once(',').unwrap().1)
            .unwrap()
            .starts_with(b"\x89PNG"));
        let clip = segment
            .content_items
            .iter()
            .find(|item| item["type"] == "inputAudio")
            .unwrap()["audioUrl"]
            .as_str()
            .unwrap();
        let decoded = crate::audio_pcm::decode_bytes(
            STANDARD.decode(clip.split_once(',').unwrap().1).unwrap(),
            "wav",
        )
        .unwrap();
        assert_eq!(decoded.samples.len(), SAMPLE_RATE);

        text_result(&workspace.execute(EDIT_DRAFT, edit(&[61, 65, 63, 68], 0, 0)));
        let wrong = text_result(&workspace.execute(COMPARE_DRAFT,json!({"audioIndex":1,"startBar":0,"barCount":1,"sourceStartSeconds":0.0,"includeAudio":false})));
        text_result(&workspace.execute(EDIT_DRAFT, edit(&pitches, 0, 0)));
        let comparison = workspace.execute(
            COMPARE_DRAFT,
            json!({"audioIndex":1,"startBar":0,"barCount":1,"sourceStartSeconds":0.0}),
        );
        let right = text_result(&comparison);
        assert!(
            right["meanRelativePitchSupport"].as_f64().unwrap()
                > wrong["meanRelativePitchSupport"].as_f64().unwrap() + 0.2,
            "correct candidate {right}; incorrect candidate {wrong}"
        );
        assert_eq!(
            comparison
                .content_items
                .iter()
                .filter(|item| item["type"] == "inputAudio")
                .count(),
            2
        );
        let rendered = comparison.content_items.last().unwrap()["audioUrl"]
            .as_str()
            .unwrap();
        let rendered = crate::audio_pcm::decode_bytes(
            STANDARD
                .decode(rendered.split_once(',').unwrap().1)
                .unwrap(),
            "wav",
        )
        .unwrap();
        assert!(rendered.samples.iter().any(|sample| sample.abs() > 0.01));
        assert_eq!(rendered.samples.len(), SAMPLE_RATE * 2);

        let aligned = text_result(&workspace.execute(
            COMPARE_DRAFT,
            json!({"audioIndex":1,"startBar":0,"barCount":1,"sourceStartSeconds":0.25,
                "sourceEndSeconds":1.5,"includeAudio":false}),
        ));
        assert_eq!(aligned["sourceStartSeconds"], 0.25);
        assert_eq!(aligned["sourceEndSeconds"], 1.5);
        assert_eq!(aligned["draftDurationSeconds"], 2.0);

        let before = workspace.final_proposal();
        let mut invalid = edit(&pitches, 0, 0);
        invalid["proposal"]["measures"][0]["events"][1]["start"] = json!(0);
        assert!(!workspace.execute(EDIT_DRAFT, invalid).success);
        assert_eq!(workspace.final_proposal(), before);
        text_result(&workspace.execute(EDIT_DRAFT, edit(&[69], 1, 1)));
        let combined = workspace.final_proposal();
        assert_eq!(combined["appendBars"], 1);
        assert_eq!(combined["measures"].as_array().unwrap().len(), 2);
        assert_eq!(score()["tracks"][0]["measures"], json!([[]]));
    }

    #[test]
    #[ignore = "uses an explicitly supplied local audio fixture"]
    fn inspect_audio_fixture() {
        let path = std::env::var_os("RHYTHM_AUDIO_FIXTURE").expect("RHYTHM_AUDIO_FIXTURE");
        let audio = decode_file(&std::path::PathBuf::from(path)).unwrap();
        let rhythm = analyze_rhythm(&audio.samples);
        let overview = rhythm.overview(audio.duration());
        eprintln!("Acoustic overview: {overview}");
        let analysis = analyze_segment(
            &audio.samples,
            &rhythm,
            0..(SAMPLE_RATE * 8).min(audio.samples.len()),
        );
        let evidence = analysis.evidence();
        eprintln!(
            "First interval: {} attacks, {} pitch interval candidates",
            evidence["onsets"].as_array().unwrap().len(),
            evidence["noteCandidateCount"]
        );
    }
}
