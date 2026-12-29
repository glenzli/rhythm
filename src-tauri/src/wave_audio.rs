use crate::score_draft::{seconds_at, valid_tempo_changes, TempoChange, MAX_BARS};
use serde::{de::IgnoredAny, Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::HashSet,
    ffi::{OsStr, OsString},
    fs::{self, File},
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};
use tauri::{
    ipc::{InvokeBody, Request, Response},
    State,
};
use tempfile::{NamedTempFile, TempDir};
use uuid::Uuid;

const SAMPLE_RATE: u32 = 48_000;
const CHANNELS: u16 = 2;
const FRAME_BYTES: u64 = 4;
const FRAMES_PER_MS: u64 = (SAMPLE_RATE / 1000) as u64;
const MAX_WAVE_DURATION_MS: u64 = 4 * 60 * 60 * 1000;
const MAX_PACKAGE_BYTES: u64 = 8 * 1024 * 1024 * 1024;
const MAX_PREVIEW_FRAMES: u64 = 20 * 60 * SAMPLE_RATE as u64;
const RIFF_METADATA_BYTES: u64 = 65_536;
const MAX_REQUEST: u64 = 64 * 1024;
const MAX_CHUNK: usize = 4 * 1024 * 1024;
const WAVE_REQUEST: &str = "wave.rhythm-cue-request/1";
const MANIFEST_FILE: &str = "rhythm-audio.json";
const SCORE_FILE: &str = "score.rhythm";
const CHANGED: &str = "Wave 任务文件已更改，请从 Wave 重新打开任务";
const INVALID_AUDIO: &str = "Wave 音频必须是 48 kHz 双声道 PCM16 WAV，并与任务帧数一致";

#[derive(Deserialize, Serialize)]
pub struct CueRequest {
    schema: String,
    request_id: String,
    title: String,
    brief: String,
    start_ms: u64,
    end_ms: u64,
    reference: Option<Reference>,
}

#[derive(Deserialize, Serialize)]
struct Reference {
    file: String,
    sha256: String,
    sample_rate_hz: u32,
    channels: u16,
    frames: u64,
}

pub struct Task {
    request: CueRequest,
    path: PathBuf,
    sha256: String,
    frames: u64,
}

pub enum Launch {
    Standalone,
    Task(Task),
    Invalid(String),
}

impl Launch {
    pub fn from_args(args: &[OsString]) -> Self {
        let mut flags = args
            .iter()
            .enumerate()
            .filter(|(_, arg)| *arg == "--wave-request");
        let Some((index, _)) = flags.next() else {
            return Self::Standalone;
        };
        let result = match args.get(index + 1) {
            Some(path) if flags.next().is_none() => Task::open(Path::new(path)),
            _ => Err("请提供一个 Wave 任务文件的绝对路径".into()),
        };
        match result {
            Ok(task) => Self::Task(task),
            Err(error) => Self::Invalid(error),
        }
    }

    pub fn is_task(&self) -> bool {
        !matches!(self, Self::Standalone)
    }
}

fn hash(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

fn io_error(error: std::io::Error) -> String {
    error.to_string()
}

fn valid_text(value: &str, max: usize) -> bool {
    !value.trim().is_empty()
        && value.chars().count() <= max
        && !value
            .chars()
            .any(|c| c.is_control() && !matches!(c, '\n' | '\t'))
}

fn read_regular(path: &Path, limit: u64) -> Result<Vec<u8>, String> {
    let metadata = fs::symlink_metadata(path).map_err(io_error)?;
    if !metadata.is_file() || metadata.len() > limit {
        return Err("Wave 文件类型无效或文件过大".into());
    }
    let mut bytes = Vec::with_capacity(metadata.len() as usize);
    File::open(path)
        .map_err(io_error)?
        .take(limit + 1)
        .read_to_end(&mut bytes)
        .map_err(io_error)?;
    if bytes.len() as u64 > limit {
        return Err("Wave 文件类型无效或文件过大".into());
    }
    Ok(bytes)
}

impl Task {
    fn open(path: &Path) -> Result<Self, String> {
        let name = path
            .file_name()
            .filter(|_| path.is_absolute())
            .ok_or("请提供一个 Wave 任务文件的绝对路径")?;
        let path = fs::canonicalize(path.parent().ok_or("Wave 任务路径无效")?)
            .map_err(io_error)?
            .join(name);
        let bytes = read_regular(&path, MAX_REQUEST)?;
        let request: CueRequest =
            serde_json::from_slice(&bytes).map_err(|_| "Wave 任务文件无效")?;
        if request.schema != WAVE_REQUEST
            || Uuid::parse_str(&request.request_id).is_err()
            || !valid_text(&request.title, 256)
        {
            return Err("Wave 任务文件无效".into());
        }
        if request.end_ms > MAX_WAVE_DURATION_MS || request.end_ms <= request.start_ms {
            return Err("Wave 片段必须位于四小时内，且结束时间晚于开始时间".into());
        }
        let frames = (request.end_ms - request.start_ms) * FRAMES_PER_MS;
        if let Some(reference) = &request.reference {
            let name = Path::new(&reference.file);
            if name.file_name() != Some(OsStr::new(&reference.file))
                || reference.file.contains(['\\', ':'])
                || !name
                    .extension()
                    .and_then(OsStr::to_str)
                    .is_some_and(|ext| ext.eq_ignore_ascii_case("wav"))
                || reference.sha256.len() != 64
                || !reference
                    .sha256
                    .bytes()
                    .all(|byte| byte.is_ascii_hexdigit())
                || reference.sample_rate_hz != SAMPLE_RATE
                || reference.channels != CHANNELS
                || reference.frames != frames
            {
                return Err("Wave 参考混音信息无效".into());
            }
        }
        Ok(Self {
            request,
            path,
            sha256: hash(&bytes),
            frames,
        })
    }

    fn root(&self) -> &Path {
        // Task::open constructs the request path inside a canonical directory.
        self.path.parent().expect("Wave task directory")
    }
}

fn unchanged(path: &Path, expected: &str) -> Result<(), String> {
    let bytes = read_regular(path, MAX_REQUEST).map_err(|_| CHANGED)?;
    if hash(&bytes) != expected {
        return Err(CHANGED.into());
    }
    Ok(())
}

#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum LaunchView<'a> {
    Standalone,
    Task { request: &'a CueRequest },
    Invalid { error: &'a str },
}

#[tauri::command]
pub fn read_wave_launch(launch: State<'_, Launch>) -> LaunchView<'_> {
    match launch.inner() {
        Launch::Standalone => LaunchView::Standalone,
        Launch::Task(task) => LaunchView::Task {
            request: &task.request,
        },
        Launch::Invalid(error) => LaunchView::Invalid { error },
    }
}

// Read the reference only for local audition. It never becomes a Rhythm material.
#[tauri::command]
pub async fn read_wave_reference(launch: State<'_, Launch>) -> Result<Response, String> {
    let Launch::Task(task) = launch.inner() else {
        return Err("没有 Wave 参考混音".into());
    };
    let reference = task
        .request
        .reference
        .as_ref()
        .ok_or("没有 Wave 参考混音")?;
    if reference.frames > MAX_PREVIEW_FRAMES {
        return Err("Rhythm 内的参考混音试听最长支持 20 分钟".into());
    }
    let path = task.root().join(&reference.file);
    let digest = reference.sha256.clone();
    let frames = reference.frames;
    let request_path = task.path.clone();
    let request_digest = task.sha256.clone();
    tauri::async_runtime::spawn_blocking(move || {
        unchanged(&request_path, &request_digest)?;
        // Allow RIFF metadata in addition to the bounded PCM payload.
        let bytes = read_regular(&path, frames * FRAME_BYTES + RIFF_METADATA_BYTES)?;
        if !hash(&bytes).eq_ignore_ascii_case(&digest) {
            return Err("Wave 参考混音的校验值不匹配".into());
        }
        if !valid_reference_wav(&bytes, frames) {
            return Err(INVALID_AUDIO.into());
        }
        Ok(Response::new(bytes))
    })
    .await
    .map_err(|error| error.to_string())?
}

fn read_u32(bytes: &[u8]) -> usize {
    u32::from_le_bytes(bytes.try_into().expect("four RIFF bytes")) as usize
}

fn wav_header(frames: u64) -> [u8; 44] {
    let data_len = (frames * FRAME_BYTES) as u32;
    let mut bytes = *b"RIFF\0\0\0\0WAVEfmt \x10\0\0\0\x01\0\x02\0\x80\xbb\0\0\0\xee\x02\0\x04\0\x10\0data\0\0\0\0";
    bytes[4..8].copy_from_slice(&(36 + data_len).to_le_bytes());
    bytes[40..44].copy_from_slice(&data_len.to_le_bytes());
    bytes
}

fn valid_reference_wav(bytes: &[u8], frames: u64) -> bool {
    if bytes.len() < 44
        || &bytes[..4] != b"RIFF"
        || &bytes[8..12] != b"WAVE"
        || read_u32(&bytes[4..8]).checked_add(8) != Some(bytes.len())
    {
        return false;
    }
    let canonical = wav_header(frames);
    let mut offset = 12;
    let mut format = false;
    let mut audio = false;
    while offset + 8 <= bytes.len() {
        let kind = &bytes[offset..offset + 4];
        let len = read_u32(&bytes[offset + 4..offset + 8]);
        let start = offset + 8;
        let Some(end) = start.checked_add(len).filter(|end| *end <= bytes.len()) else {
            return false;
        };
        match kind {
            b"fmt " if !format && len >= 16 => {
                let fmt = &bytes[start..end];
                let extensible_pcm = len >= 40
                    && fmt[0..2] == [0xfe, 0xff]
                    && fmt[18..20] == [16, 0]
                    && fmt[24..40]
                        == [
                            1, 0, 0, 0, 0, 0, 0x10, 0, 0x80, 0, 0, 0xaa, 0, 0x38, 0x9b, 0x71,
                        ];
                format = fmt[2..16] == canonical[22..36] && (fmt[..2] == [1, 0] || extensible_pcm);
                if !format {
                    return false;
                }
            }
            b"data" if !audio && len as u64 == frames * FRAME_BYTES => audio = true,
            b"fmt " | b"data" => return false,
            _ => {}
        }
        offset = end + len % 2;
    }
    offset == bytes.len() && format && audio
}

#[derive(Deserialize)]
struct ScoreTiming {
    title: String,
    bpm: u32,
    #[serde(rename = "tempoChanges", default)]
    tempo_changes: Vec<TempoChange>,
    meter: String,
    tracks: Vec<ScoreTrack>,
}

#[derive(Deserialize)]
struct ScoreTrack {
    id: String,
    name: String,
    muted: bool,
    #[serde(default)]
    solo: bool,
    measures: Vec<IgnoredAny>,
}

#[derive(Serialize)]
struct Source {
    score_file: &'static str,
    score_sha256: String,
    first_bar: usize,
    bar_count: usize,
    tempo_bpm: u32,
    meter_numerator: u32,
    meter_denominator: u32,
}

#[derive(Serialize)]
struct Stem {
    id: String,
    name: String,
    file: String,
    sha256: String,
}

#[derive(Serialize)]
struct Manifest {
    schema: &'static str,
    request_id: Option<String>,
    request_sha256: Option<String>,
    title: String,
    sample_rate_hz: u32,
    channels: u16,
    frames: u64,
    tracks: Vec<Stem>,
    source: Source,
}

struct TrackWrite {
    file: File,
    written: u64,
    digest: Sha256,
}

struct PendingExport {
    id: String,
    root: PathBuf,
    stage: TempDir,
    request_path: Option<PathBuf>,
    manifest: Manifest,
    next_track: usize,
    active_track: Option<TrackWrite>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportSpec {
    id: String,
    frames: u64,
}

fn write_synced(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let mut file = File::create_new(path).map_err(io_error)?;
    file.write_all(bytes).map_err(io_error)?;
    file.sync_all().map_err(io_error)
}

impl PendingExport {
    fn new(
        launch: &Launch,
        directory: Option<String>,
        score: Value,
        first_bar: usize,
        bar_count: usize,
    ) -> Result<Self, String> {
        let (root, task) = match (launch, directory) {
            (Launch::Task(task), None) => {
                unchanged(&task.path, &task.sha256)?;
                (task.root().to_path_buf(), Some(task))
            }
            (Launch::Standalone, Some(directory)) if Path::new(&directory).is_absolute() => {
                (fs::canonicalize(directory).map_err(io_error)?, None)
            }
            _ => return Err("Wave 导出目录无效".into()),
        };
        let timing = ScoreTiming::deserialize(&score).map_err(|_| "Wave 导出的乐谱无效")?;
        let (numerator, denominator) = match timing.meter.as_str() {
            "2/4" => (2, 4),
            "3/4" => (3, 4),
            "4/4" => (4, 4),
            "6/8" => (6, 8),
            _ => return Err("Wave 导出的乐谱无效".into()),
        };
        let mut ids = HashSet::new();
        let capacity = numerator * 1920 / denominator;
        let bars = timing
            .tracks
            .first()
            .map_or(0, |track| track.measures.len());
        let soloing = timing.tracks.iter().any(|track| track.solo && !track.muted);
        let audible = |track: &ScoreTrack| !track.muted && (!soloing || track.solo);
        if !(1..=MAX_BARS).contains(&bars)
            || timing.tracks.len() > 12
            || !(30..=300).contains(&timing.bpm)
            || !valid_tempo_changes(&timing.tempo_changes, bars as u32 * capacity)
            || !valid_text(&timing.title, 256)
            || bar_count == 0
            || first_bar
                .checked_add(bar_count)
                .is_none_or(|end| end > bars)
            || timing.tracks.iter().any(|track| {
                track.measures.len() != bars
                    || track.id.is_empty()
                    || (audible(track)
                        && (!valid_text(&track.id, 128) || !valid_text(&track.name, 80)))
                    || !ids.insert(&track.id)
            })
        {
            return Err("Wave 导出的乐谱无效".into());
        }
        let tracks: Vec<_> = timing
            .tracks
            .into_iter()
            .filter(audible)
            .enumerate()
            .map(|(index, track)| Stem {
                id: track.id,
                name: track.name,
                file: format!("track-{:02}.wav", index + 1),
                sha256: String::new(),
            })
            .collect();
        if tracks.is_empty() {
            return Err("没有可导出的未静音音轨".into());
        }
        // Wave places clips on an integer-millisecond timeline even for a standalone package.
        let start_tick = first_bar as u32 * capacity;
        let end_tick = start_tick + bar_count as u32 * capacity;
        let time_at = |tick| seconds_at(timing.bpm, &timing.tempo_changes, tick);
        let score_ms = ((time_at(end_tick) - time_at(start_tick)) * 1_000.0).round() as u64;
        let first_tempo = timing
            .tempo_changes
            .iter()
            .rev()
            .find(|mark| mark.tick <= start_tick)
            .map_or(timing.bpm, |mark| mark.bpm);
        let frames = task.map_or(score_ms * FRAMES_PER_MS, |task| task.frames);
        if (frames * FRAME_BYTES + RIFF_METADATA_BYTES) * tracks.len() as u64 > MAX_PACKAGE_BYTES {
            return Err("Wave 分轨包不能超过 8 GiB".into());
        }
        let snapshot = serde_json::to_vec(&json!({"version":1,"score":score,"materials":[]}))
            .map_err(|e| e.to_string())?;
        let stage = tempfile::Builder::new()
            .prefix(".rhythm-wave-")
            .tempdir_in(&root)
            .map_err(io_error)?;
        write_synced(&stage.path().join(SCORE_FILE), &snapshot)?;
        let manifest = Manifest {
            schema: "rhythm.wave-audio/1",
            request_id: task.map(|task| task.request.request_id.clone()),
            request_sha256: task.map(|task| task.sha256.clone()),
            title: timing.title,
            sample_rate_hz: SAMPLE_RATE,
            channels: CHANNELS,
            frames,
            tracks,
            source: Source {
                score_file: SCORE_FILE,
                score_sha256: hash(&snapshot),
                first_bar,
                bar_count,
                tempo_bpm: first_tempo,
                meter_numerator: numerator,
                meter_denominator: denominator,
            },
        };
        Ok(Self {
            id: Uuid::new_v4().to_string(),
            root,
            stage,
            request_path: task.map(|task| task.path.clone()),
            manifest,
            next_track: 0,
            active_track: None,
        })
    }

    fn append(&mut self, index: usize, offset: u64, bytes: &[u8]) -> Result<(), String> {
        let total = 44 + self.manifest.frames * FRAME_BYTES;
        if index != self.next_track
            || index >= self.manifest.tracks.len()
            || bytes.is_empty()
            || bytes.len() > MAX_CHUNK
            || offset
                .checked_add(bytes.len() as u64)
                .is_none_or(|end| end > total)
        {
            return Err("Wave 分轨数据不连续或大小无效".into());
        }
        if self.active_track.is_none() {
            if offset != 0 || !bytes.starts_with(&wav_header(self.manifest.frames)) {
                return Err(INVALID_AUDIO.into());
            }
            let path = self.stage.path().join(&self.manifest.tracks[index].file);
            self.active_track = Some(TrackWrite {
                file: File::create_new(path).map_err(io_error)?,
                written: 0,
                digest: Sha256::new(),
            });
        }
        let track = self.active_track.as_mut().expect("active WAV writer");
        if offset != track.written {
            return Err("Wave 分轨数据不连续或大小无效".into());
        }
        track.file.write_all(bytes).map_err(io_error)?;
        track.digest.update(bytes);
        track.written += bytes.len() as u64;
        if track.written == total {
            track.file.sync_all().map_err(io_error)?;
            let track = self.active_track.take().expect("completed WAV writer");
            self.manifest.tracks[index].sha256 = format!("{:x}", track.digest.finalize());
            self.next_track += 1;
        }
        Ok(())
    }

    fn publish(self) -> Result<String, String> {
        if self.next_track != self.manifest.tracks.len() {
            return Err("Wave 分轨包尚未写完".into());
        }
        let take = format!("take-{}", self.id);
        let manifest_path = self.root.join(&take).join(MANIFEST_FILE);
        let result = manifest_path
            .to_str()
            .ok_or("Wave 导出路径包含无法表示的字符")?
            .to_owned();
        let bytes = serde_json::to_vec_pretty(&self.manifest).map_err(|e| e.to_string())?;
        write_synced(&self.stage.path().join(MANIFEST_FILE), &bytes)?;
        let pointer = if let (Some(request), Some(digest)) =
            (&self.request_path, &self.manifest.request_sha256)
        {
            let mut file = NamedTempFile::new_in(&self.root).map_err(io_error)?;
            let bytes = serde_json::to_vec(&json!({"manifest": format!("{take}/{MANIFEST_FILE}")}))
                .map_err(|e| e.to_string())?;
            file.write_all(&bytes).map_err(io_error)?;
            file.as_file().sync_all().map_err(io_error)?;
            unchanged(request, digest)?;
            Some((file, request, digest))
        } else {
            None
        };
        fs::rename(self.stage.path(), self.root.join(take)).map_err(io_error)?;
        if let Some((pointer, request, digest)) = pointer {
            unchanged(request, digest)?;
            pointer
                .persist(self.root.join("latest.json"))
                .map_err(|e| io_error(e.error))?;
        }
        Ok(result)
    }
}

#[derive(Default)]
pub struct Exports(Arc<Mutex<Option<PendingExport>>>);

#[tauri::command]
pub async fn begin_wave_export(
    launch: State<'_, Launch>,
    exports: State<'_, Exports>,
    directory: Option<String>,
    score: Value,
    first_bar: usize,
    bar_count: usize,
) -> Result<ExportSpec, String> {
    let mut pending = exports.0.lock().map_err(|_| "Wave 导出状态不可用")?;
    if pending.is_some() {
        return Err("已有 Wave 分轨正在导出".into());
    }
    let export = PendingExport::new(launch.inner(), directory, score, first_bar, bar_count)?;
    let spec = ExportSpec {
        id: export.id.clone(),
        frames: export.manifest.frames,
    };
    *pending = Some(export);
    Ok(spec)
}

#[tauri::command]
pub async fn write_wave_chunk(
    exports: State<'_, Exports>,
    request: Request<'_>,
) -> Result<(), String> {
    let header = |name: &str| {
        request
            .headers()
            .get(name)
            .and_then(|value| value.to_str().ok())
            .ok_or("Wave 分轨数据头无效")
    };
    let id = header("x-rhythm-wave-id")?.to_owned();
    let index = header("x-rhythm-wave-track")?
        .parse()
        .map_err(|_| "Wave 分轨数据头无效")?;
    let offset = header("x-rhythm-wave-offset")?
        .parse()
        .map_err(|_| "Wave 分轨数据头无效")?;
    let bytes = match request.body() {
        InvokeBody::Raw(bytes) if bytes.len() <= MAX_CHUNK => bytes.clone(),
        _ => return Err("Wave 分轨需要二进制数据".into()),
    };
    let slot = exports.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut pending = slot.lock().map_err(|_| "Wave 导出状态不可用")?;
        let export = pending
            .as_mut()
            .filter(|export| export.id == id)
            .ok_or("Wave 导出已结束")?;
        export.append(index, offset, &bytes)
    })
    .await
    .map_err(|error| error.to_string())?
}

fn take_pending(exports: &Exports, id: &str) -> Result<PendingExport, String> {
    let mut pending = exports.0.lock().map_err(|_| "Wave 导出状态不可用")?;
    if pending.as_ref().is_none_or(|export| export.id != id) {
        return Err("Wave 导出已结束".into());
    }
    pending.take().ok_or_else(|| "Wave 导出已结束".into())
}

#[tauri::command]
pub async fn finish_wave_export(exports: State<'_, Exports>, id: String) -> Result<String, String> {
    let export = take_pending(exports.inner(), &id)?;
    tauri::async_runtime::spawn_blocking(move || export.publish())
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn abort_wave_export(exports: State<'_, Exports>, id: String) -> Result<(), String> {
    let export = take_pending(exports.inner(), &id)?;
    tauri::async_runtime::spawn_blocking(move || drop(export))
        .await
        .map_err(|error| error.to_string())
}

struct PendingMixExport {
    id: String,
    destination: PathBuf,
    file: NamedTempFile,
    written: u64,
    pcm_bytes: u64,
}

impl PendingMixExport {
    fn new(path: &Path, frames: u64) -> Result<Self, String> {
        let max_frames = MAX_BARS as u64 * 4 * 60 * u64::from(SAMPLE_RATE) / 30;
        if !(1..=max_frames).contains(&frames) {
            return Err("WAV 混音长度无效".into());
        }
        if !path.is_absolute()
            || !path
                .extension()
                .is_some_and(|ext| ext.eq_ignore_ascii_case("wav"))
        {
            return Err("请选择 WAV 文件路径".into());
        }
        let parent = path.parent().ok_or("请选择 WAV 文件路径")?;
        let name = path.file_name().ok_or("请选择 WAV 文件路径")?;
        let parent = fs::canonicalize(parent).map_err(io_error)?;
        let mut file = NamedTempFile::new_in(&parent).map_err(io_error)?;
        file.write_all(&wav_header(frames)).map_err(io_error)?;
        Ok(Self {
            id: Uuid::new_v4().to_string(),
            destination: parent.join(name),
            file,
            written: 0,
            pcm_bytes: frames * FRAME_BYTES,
        })
    }

    fn append(&mut self, offset: u64, bytes: &[u8]) -> Result<(), String> {
        let len = bytes.len() as u64;
        if offset != self.written
            || len == 0
            || len % FRAME_BYTES != 0
            || bytes.len() > MAX_CHUNK
            || len > self.pcm_bytes - self.written
        {
            return Err("WAV 混音数据不连续或大小无效".into());
        }
        self.file.write_all(bytes).map_err(io_error)?;
        self.written += len;
        Ok(())
    }

    fn publish(self) -> Result<(), String> {
        if self.written != self.pcm_bytes {
            return Err("WAV 混音尚未写完".into());
        }
        self.file.as_file().sync_all().map_err(io_error)?;
        self.file
            .persist(self.destination)
            .map_err(|error| io_error(error.error))?;
        Ok(())
    }
}

#[derive(Default)]
pub struct MixExports(Arc<Mutex<Option<PendingMixExport>>>);

#[tauri::command]
pub fn begin_mix_export(
    exports: State<'_, MixExports>,
    path: String,
    frames: u64,
) -> Result<String, String> {
    let mut slot = exports.0.lock().map_err(|_| "WAV 导出状态不可用")?;
    if slot.is_some() {
        return Err("已有 WAV 混音正在导出".into());
    }
    let export = PendingMixExport::new(Path::new(&path), frames)?;
    let id = export.id.clone();
    *slot = Some(export);
    Ok(id)
}

#[tauri::command]
pub async fn write_mix_chunk(
    exports: State<'_, MixExports>,
    request: Request<'_>,
) -> Result<(), String> {
    let header = |name: &str| {
        request
            .headers()
            .get(name)
            .and_then(|v| v.to_str().ok())
            .ok_or("WAV 混音数据头无效")
    };
    let id = header("x-rhythm-wave-id")?.to_owned();
    let offset = header("x-rhythm-wave-offset")?
        .parse()
        .map_err(|_| "WAV 混音数据头无效")?;
    let bytes = match request.body() {
        InvokeBody::Raw(bytes) if bytes.len() <= MAX_CHUNK => bytes.clone(),
        _ => return Err("WAV 混音需要二进制数据".into()),
    };
    let slot = exports.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut pending = slot.lock().map_err(|_| "WAV 导出状态不可用")?;
        pending
            .as_mut()
            .filter(|export| export.id == id)
            .ok_or("WAV 混音导出已结束")?
            .append(offset, &bytes)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn finish_mix_export(
    exports: State<'_, MixExports>,
    id: String,
    publish: bool,
) -> Result<(), String> {
    let export = {
        let mut slot = exports.0.lock().map_err(|_| "WAV 导出状态不可用")?;
        if slot.as_ref().is_none_or(|export| export.id != id) {
            return Err("WAV 混音导出已结束".into());
        }
        slot.take().ok_or("WAV 混音导出已结束")?
    };
    if publish {
        return tauri::async_runtime::spawn_blocking(move || export.publish())
            .await
            .map_err(|error| error.to_string())?;
    }
    Ok(())
}

#[cfg(test)]
#[path = "wave_audio_tests.rs"]
mod tests;
