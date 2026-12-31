use crate::{
    audio_pcm::{wav_bytes, wav_url, Audio, SAMPLE_RATE},
    codex_audio::{prepare_audio, AudioAttachment, PreparedFile},
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    ffi::OsString,
    fs,
    io::Write,
    ops::Range,
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};
use tauri::{AppHandle, Manager, State};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    process::{Child, ChildStdin, ChildStdout, Command},
    sync::Mutex,
    time::timeout,
};

const WINDOW_MS: u32 = 20;
const MAX_REGIONS: usize = 180;
const RUNTIME_FILE: &str = "recording-runtime.json";

pub struct RuntimeLocator {
    config: Option<PathBuf>,
    voice: Mutex<Option<(String, VoiceClassifier)>>,
}

impl RuntimeLocator {
    pub fn from_args(args: &[OsString]) -> Self {
        Self {
            config: args
                .windows(2)
                .find(|pair| pair[0] == "--recording-runtime")
                .map(|pair| PathBuf::from(&pair[1])),
            voice: Mutex::new(None),
        }
    }

    pub(crate) fn read(&self, app: &AppHandle) -> Result<PortableRuntime, String> {
        let directory = app
            .path()
            .app_data_dir()
            .ok()
            .map(|root| root.join(RUNTIME_FILE));
        let bundle = app
            .path()
            .resource_dir()
            .ok()
            .map(|root| root.join(RUNTIME_FILE));
        let file = self
            .config
            .as_ref()
            .or_else(|| directory.as_ref().filter(|path| path.is_file()))
            .or_else(|| bundle.as_ref().filter(|path| path.is_file()))
            .ok_or("通用录音模型尚未安装。")?;
        PortableRuntime::read(file)
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PortableRuntime {
    python: PathBuf,
    yamnet_model: PathBuf,
    whisper_cli: PathBuf,
    whisper_model: PathBuf,
}

impl PortableRuntime {
    fn read(file: &Path) -> Result<Self, String> {
        let text = fs::read_to_string(file).map_err(|_| "无法读取通用录音模型配置。")?;
        let mut runtime: Self =
            serde_json::from_str(&text).map_err(|_| "通用录音模型配置无效。")?;
        let root = file.parent().ok_or("通用录音模型配置无效。")?;
        for path in [
            &mut runtime.python,
            &mut runtime.yamnet_model,
            &mut runtime.whisper_cli,
            &mut runtime.whisper_model,
        ] {
            if !path.is_absolute() {
                *path = root.join(&*path);
            }
        }
        if !runtime.python.is_file()
            || !runtime.yamnet_model.exists()
            || !runtime.whisper_cli.is_file()
            || !runtime.whisper_model.is_file()
        {
            return Err("通用录音模型尚未安装。".into());
        }
        Ok(runtime)
    }

    fn classifier(&self) -> Command {
        let mut command = Command::new(&self.python);
        command
            .kill_on_drop(true)
            .args([
                "-I",
                "-B",
                "-c",
                include_str!("../native/yamnet_recording.py"),
            ])
            .arg(&self.yamnet_model);
        command
    }

    async fn classify(&self, source: &Path) -> Result<Vec<Frame>, String> {
        let output = timeout(
            Duration::from_secs(60),
            self.classifier().arg(source).output(),
        )
        .await
        .map_err(|_| "YAMNet 自动切分超时。")?
        .map_err(|_| "无法启动 YAMNet。")?;
        if !output.status.success() {
            return Err("YAMNet 自动切分失败。".into());
        }
        serde_json::from_slice(&output.stdout).map_err(|_| "YAMNet 返回了无效的分段结果。".into())
    }

    async fn transcribe(
        &self,
        audio: &Audio,
        regions: &mut [Region],
        locale: &str,
    ) -> Result<(), String> {
        let pending: Vec<_> = regions
            .iter()
            .enumerate()
            .filter_map(|(index, region)| {
                (region.kind == Kind::Speech && region.text.is_none()).then_some(index)
            })
            .collect();
        if pending.is_empty() {
            return Ok(());
        }
        let directory = tempfile::tempdir().map_err(|_| "无法暂存待转写音频。")?;
        let mut command = Command::new(&self.whisper_cli);
        let language = locale.split(['-', '_']).next().unwrap_or("en");
        command
            .kill_on_drop(true)
            .arg("-m")
            .arg(&self.whisper_model)
            .args(["-l", language, "-t", "4", "-ng", "-oj", "-np"]);
        match language {
            "zh" => {
                command.args(["--prompt", "以下是普通话的简体中文转写。常用音乐术语：主歌、副歌、和弦、小节、旋律、节拍、拍号、休止符、半拍、贝斯、延音踏板。"]);
            }
            "en" => {
                command.args(["--prompt", "Music terminology: verse, chorus, chord, measure, melody, tempo, time signature, rest, half beat, bass, sustain pedal."]);
            }
            _ => (),
        }
        for index in &pending {
            let stem = directory.path().join(index.to_string());
            let file = stem.with_extension("wav");
            fs::write(&file, wav_bytes(slice(audio, &regions[*index])))
                .map_err(|_| "无法暂存待转写音频。")?;
            command.arg("-f").arg(file).arg("-of").arg(stem);
        }
        let output = timeout(Duration::from_secs(110), command.output())
            .await
            .map_err(|_| "Whisper 本地听写超时。")?
            .map_err(|_| "无法启动 Whisper。")?;
        if !output.status.success() {
            return Err("Whisper 本地听写失败。".into());
        }
        for index in pending {
            let json = fs::read(directory.path().join(format!("{index}.json")))
                .map_err(|_| "Whisper 没有返回完整的文字。")?;
            let value: serde_json::Value =
                serde_json::from_slice(&json).map_err(|_| "Whisper 返回了无效的文字。")?;
            let text = value["transcription"]
                .as_array()
                .ok_or("Whisper 返回了无效的文字。")?
                .iter()
                .filter_map(|part| part["text"].as_str())
                .collect::<String>();
            regions[index].text = Some(text.trim().to_owned());
        }
        Ok(())
    }
}

struct VoiceClassifier {
    _child: Child,
    input: ChildStdin,
    output: BufReader<ChildStdout>,
}

impl VoiceClassifier {
    async fn start(runtime: &PortableRuntime) -> Result<Self, String> {
        let mut child = runtime
            .classifier()
            .arg("--stdio")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| "无法启动 YAMNet。")?;
        let input = child.stdin.take().ok_or("YAMNet 自动切分失败。")?;
        let output = BufReader::new(child.stdout.take().ok_or("YAMNet 自动切分失败。")?);
        let mut classifier = Self {
            _child: child,
            input,
            output,
        };
        if classifier.line().await?.trim() != "ready" {
            return Err("YAMNet 自动切分失败。".into());
        }
        Ok(classifier)
    }

    async fn line(&mut self) -> Result<String, String> {
        let mut line = String::new();
        self.output
            .read_line(&mut line)
            .await
            .map_err(|_| "YAMNet 自动切分失败。")?;
        Ok(line)
    }

    async fn classify(&mut self, source: &Path) -> Result<Vec<Frame>, String> {
        let mut request = serde_json::to_vec(source).map_err(|error| error.to_string())?;
        request.push(b'\n');
        self.input
            .write_all(&request)
            .await
            .map_err(|_| "YAMNet 自动切分失败。")?;
        let line = self.line().await?;
        serde_json::from_str(&line).map_err(|_| "YAMNet 返回了无效的分段结果。".into())
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum Kind {
    Speech,
    Melody,
    Review,
    Ignore,
}

#[derive(Clone, Debug)]
struct Region {
    start_ms: u32,
    end_ms: u32,
    kind: Kind,
    text: Option<String>,
}

#[derive(Deserialize)]
struct Frame {
    start: f64,
    end: f64,
    speech: f64,
    melody: f64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Clip {
    start_ms: u32,
    end_ms: u32,
    data_url: String,
    size: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FinishedRecording {
    pub material_id: String,
    transcript: String,
    clips: Vec<Clip>,
    warning: Option<String>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MelodyRange {
    start_ms: u32,
    end_ms: u32,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Interpretation {
    pub material_id: String,
    transcript: String,
    melody_ranges: Vec<MelodyRange>,
}

pub(crate) struct MixedRecording {
    pub material_id: String,
    audio: Audio,
    wav: tempfile::NamedTempFile,
}

fn duration(audio: &Audio) -> u32 {
    (audio.duration() * 1000.0).round() as u32
}

fn slice<'a>(audio: &'a Audio, region: &Region) -> &'a [f32] {
    let sample = |ms| (ms as usize * SAMPLE_RATE / 1_000).min(audio.samples.len());
    &audio.samples[sample(region.start_ms)..sample(region.end_ms)]
}

fn split(audio: &Audio, frames: &[Frame]) -> Vec<Region> {
    let window = SAMPLE_RATE * WINDOW_MS as usize / 1000;
    let energy: Vec<_> = audio
        .samples
        .chunks(window)
        .map(|samples| {
            (samples.iter().map(|sample| sample * sample).sum::<f32>() / samples.len() as f32)
                .sqrt()
        })
        .collect();
    let peak = energy.iter().copied().fold(0.0_f32, f32::max);
    let threshold = (peak * 0.025).max(0.0015);
    let length = duration(audio);
    let mut kinds = Vec::with_capacity(energy.len());
    for (index, level) in energy.into_iter().enumerate() {
        let start_ms = index as u32 * WINDOW_MS;
        if start_ms >= length {
            break;
        }
        let end_ms = (start_ms + WINDOW_MS).min(length);
        let center = f64::from(start_ms + (end_ms - start_ms) / 2) / 1000.0;
        let mut speech = 0.0;
        let mut melody = 0.0;
        let mut weight = 0.0;
        // The models report overlapping analysis windows. Give their middles more weight
        // and let the short RMS windows locate breathing gaps and preserve note attacks.
        for frame in frames
            .iter()
            .filter(|frame| frame.start <= center && center <= frame.end && frame.end > frame.start)
        {
            let middle = (frame.start + frame.end) * 0.5;
            let local_weight =
                (1.0 - (center - middle).abs() * 2.0 / (frame.end - frame.start)).max(0.05);
            speech += frame.speech * local_weight;
            melody += frame.melody * local_weight;
            weight += local_weight;
        }
        speech /= weight.max(f64::EPSILON);
        melody /= weight.max(f64::EPSILON);
        kinds.push(if level < threshold {
            Kind::Ignore
        } else if melody >= 0.12 && melody > speech * 1.16 {
            Kind::Melody
        } else if speech >= 0.18 && speech > melody * 1.12 {
            Kind::Speech
        } else {
            Kind::Review
        });
    }
    recover_continuous_humming(audio, &mut kinds);

    let mut regions: Vec<Region> = Vec::new();
    for (index, kind) in kinds.into_iter().enumerate() {
        let start_ms = index as u32 * WINDOW_MS;
        let end_ms = (start_ms + WINDOW_MS).min(length);
        if let Some(last) = regions.last_mut().filter(|last| last.kind == kind) {
            last.end_ms = end_ms;
        } else {
            regions.push(Region {
                start_ms,
                end_ms,
                kind,
                text: None,
            });
        }
    }
    // Keep short breaths between differently classified phrases as boundaries. Bridge
    // similarly classified fragments and keep short disagreements available for manual review.
    let mut index = 1;
    while index + 1 < regions.len() {
        let middle = &regions[index];
        let surrounding = regions[index - 1].kind;
        let gap = if surrounding == Kind::Speech && middle.kind == Kind::Ignore {
            320
        } else {
            180
        };
        if middle.end_ms - middle.start_ms <= gap && surrounding == regions[index + 1].kind {
            regions[index - 1].end_ms = regions[index + 1].end_ms;
            regions.drain(index..=index + 1);
        } else {
            index += 1;
        }
    }
    preserve_sustained_melody(audio, &mut regions);
    for region in &mut regions {
        if region.kind == Kind::Speech && region.end_ms - region.start_ms < 300 {
            region.kind = Kind::Review;
        }
    }
    if regions.len() > MAX_REGIONS {
        regions.truncate(MAX_REGIONS);
        let tail = &mut regions[MAX_REGIONS - 1];
        tail.end_ms = length;
        tail.kind = Kind::Review;
    }
    regions
}

fn estimate_period(samples: &[f32]) -> Option<usize> {
    // Work at 6 kHz. The lag range covers the fundamental of a typical spoken
    // or hummed voice. A local maximum avoids choosing a multiple of the period.
    let mut signal: Vec<_> = samples.iter().step_by(4).copied().collect();
    let mean = signal.iter().sum::<f32>() / signal.len() as f32;
    for sample in &mut signal {
        *sample -= mean;
    }
    let scores: Vec<_> = (10..=85)
        .map(|lag| {
            let (mut product, mut left, mut right) = (0.0, 0.0, 0.0);
            for (a, b) in signal.iter().zip(&signal[lag..]) {
                product += a * b;
                left += a * a;
                right += b * b;
            }
            product / (left * right).sqrt().max(f32::EPSILON)
        })
        .collect();
    let peak = scores.iter().copied().fold(0.0_f32, f32::max);
    if peak < 0.78 {
        return None;
    }
    scores
        .windows(3)
        .position(|triplet| {
            triplet[1] >= peak * 0.94 && triplet[1] >= triplet[0] && triplet[1] >= triplet[2]
        })
        .map(|index| index + 11)
}

fn sustained_pitch(samples: &[f32]) -> bool {
    let periods: Vec<_> = samples
        .chunks_exact(SAMPLE_RATE * 60 / 1000)
        .map(estimate_period)
        .collect();
    let stable = periods
        .windows(3)
        .filter(|group| stable_pitch(group))
        .count();
    stable >= 3 && stable * 5 >= periods.len() * 2
}

fn stable_pitch(group: &[Option<usize>]) -> bool {
    let [Some(a), Some(b), Some(c)] = *group else {
        return false;
    };
    let min = a.min(b).min(c);
    a.max(b).max(c) - min <= (min / 20).max(1)
}

fn supported_humming(audio: &Audio, kinds: &[Kind]) -> Vec<Range<usize>> {
    if !kinds
        .iter()
        .any(|kind| matches!(kind, Kind::Melody | Kind::Review))
    {
        return Vec::new();
    }
    let step = SAMPLE_RATE * WINDOW_MS as usize / 1_000;
    let periods: Vec<_> = audio
        .samples
        .windows(step * 3)
        .step_by(step)
        .enumerate()
        .map(|(index, samples)| {
            if kinds[index + 1] == Kind::Ignore {
                return None;
            }
            let period = estimate_period(samples)?;
            let level = samples.iter().map(|sample| sample * sample).sum::<f32>();
            let change = samples
                .windows(2)
                .map(|pair| (pair[1] - pair[0]).powi(2))
                .sum::<f32>();
            // Normalizing by pitch distinguishes a mostly tonal hum from voiced consonants and vowels.
            (change * (period * period) as f32 <= level * 2.5_f32.powi(2)).then_some(period)
        })
        .collect();
    let stable: Vec<_> = periods
        .windows(3)
        .enumerate()
        .filter_map(|(index, group)| {
            group[1]
                .filter(|_| stable_pitch(group))
                .map(|period| (index + 1, period))
        })
        .collect();
    // Follow legato pitch changes across brief unstable windows. The classifier still has
    // to support the span, and an isolated steady spoken vowel is insufficient.
    let mut spans = Vec::new();
    for run in stable.chunk_by(|left, right| right.0 - left.0 <= 5) {
        let start = run[0].0;
        let end = (run[run.len() - 1].0 + 3).min(kinds.len());
        if run.len() < 15 || end - start < 23 {
            continue;
        }
        let region = &kinds[start..end];
        let support = region
            .iter()
            .filter(|kind| matches!(kind, Kind::Melody | Kind::Review))
            .count();
        if support < 8 || support * 4 < region.len() {
            continue;
        }
        let min_period = run.iter().map(|item| item.1).min().unwrap();
        let max_period = run.iter().map(|item| item.1).max().unwrap();
        if max_period - min_period >= (min_period / 10).max(2)
            || region.iter().filter(|&&kind| kind == Kind::Melody).count() >= 6
        {
            spans.push(start..end);
        }
    }
    spans
}

fn recover_continuous_humming(audio: &Audio, kinds: &mut [Kind]) {
    for span in supported_humming(audio, kinds) {
        kinds[span].fill(Kind::Melody);
    }
}

fn preserve_sustained_melody(audio: &Audio, regions: &mut Vec<Region>) {
    let silence =
        |region: &Region| region.kind == Kind::Ignore && region.end_ms - region.start_ms >= 190;
    let mut index = 0;
    while index < regions.len() {
        if regions[index].kind == Kind::Ignore {
            index += 1;
            continue;
        }
        let end = regions[index..]
            .iter()
            .position(silence)
            .map_or(regions.len(), |offset| index + offset);
        let active = &regions[index..end];
        let region = Region {
            start_ms: active[0].start_ms,
            end_ms: active.last().unwrap().end_ms,
            kind: Kind::Melody,
            text: None,
        };
        let speech_ms: u32 = active
            .iter()
            .filter(|item| item.kind == Kind::Speech)
            .map(|item| item.end_ms - item.start_ms)
            .sum();
        if region.end_ms - region.start_ms >= 450
            && speech_ms * 3 < region.end_ms - region.start_ms
            && sustained_pitch(slice(audio, &region))
        {
            regions.splice(index..end, [region]);
            index += 1;
        } else {
            index = end;
        }
    }
}

impl MixedRecording {
    pub(crate) fn new(source: &PreparedFile, directory: Option<&Path>) -> Result<Self, String> {
        let audio = source.decode()?;
        if audio.duration() > 61.0 {
            return Err("单次共创录音最长 1 分钟。".into());
        }
        if duration(&audio) == 0 {
            return Err("没有录到音频，请重试。".into());
        }
        let mut builder = tempfile::Builder::new();
        builder.prefix("recording-").suffix(".wav");
        let mut wav = match directory {
            Some(directory) => builder.tempfile_in(directory),
            None => builder.tempfile(),
        }
        .map_err(|_| "无法暂存录音。")?;
        wav.write_all(&wav_bytes(&audio.samples))
            .map_err(|_| "无法暂存录音。")?;
        Ok(Self {
            material_id: source.id.clone(),
            audio,
            wav,
        })
    }

    pub(crate) fn input(&self) -> Value {
        json!({"type":"localAudio","path":self.wav.path().to_string_lossy()})
    }

    pub(crate) fn description(&self) -> Value {
        json!({"materialId":self.material_id,"durationMs":duration(&self.audio)})
    }

    pub(crate) fn encoded_size(&self) -> u64 {
        (44 + 2 * self.audio.samples.len()).div_ceil(3) as u64 * 4
    }

    pub(crate) async fn interpret_locally(
        &self,
        runtime: &PortableRuntime,
        locale: &str,
    ) -> Result<Interpretation, String> {
        let frames = runtime.classify(self.wav.path()).await?;
        if frames.is_empty() {
            return Err("YAMNet 没有找到可用的声音分段。".into());
        }
        let mut regions = split(&self.audio, &frames);
        runtime
            .transcribe(&self.audio, &mut regions, locale)
            .await?;
        let transcript = regions
            .iter()
            .filter(|region| region.kind == Kind::Speech)
            .filter_map(|region| region.text.as_deref())
            .filter(|text| text.chars().any(char::is_alphanumeric))
            .collect::<Vec<_>>()
            .join("\n");
        let melody_ranges = regions
            .into_iter()
            .filter(|region| region.kind == Kind::Melody)
            .map(|region| MelodyRange {
                start_ms: region.start_ms,
                end_ms: region.end_ms,
            })
            .collect();
        Ok(Interpretation {
            material_id: self.material_id.clone(),
            transcript,
            melody_ranges,
        })
    }

    pub(crate) fn refine_melody_boundaries(&self, interpretation: &mut Interpretation) {
        const SEARCH_MS: u32 = 240;
        let length = duration(&self.audio);
        let count = length.div_ceil(WINDOW_MS) as usize;
        let mut kinds = vec![Kind::Ignore; count];
        for range in &interpretation.melody_ranges {
            let start = (range.start_ms / WINDOW_MS) as usize;
            let end = range.end_ms.min(length).div_ceil(WINDOW_MS) as usize;
            if start >= end {
                continue;
            }
            let margin = (SEARCH_MS / WINDOW_MS) as usize;
            for kind in &mut kinds[start.saturating_sub(margin)..(end + margin).min(count)] {
                if *kind == Kind::Ignore {
                    *kind = Kind::Speech;
                }
            }
            kinds[start..end].fill(Kind::Melody);
        }
        let spans = supported_humming(&self.audio, &kinds);
        for range in &mut interpretation.melody_ranges {
            let end = range.end_ms.min(length);
            if end <= range.start_ms {
                continue;
            }
            // Time estimates are hints. Move a boundary only when a nearby sustained
            // phrase substantially overlaps the original estimate.
            let best = spans
                .iter()
                .filter_map(|span| {
                    let start_ms = span.start as u32 * WINDOW_MS;
                    let end_ms = (span.end as u32 * WINDOW_MS).min(length);
                    let overlap = end.min(end_ms).saturating_sub(range.start_ms.max(start_ms));
                    let extent = end.max(end_ms) - range.start_ms.min(start_ms);
                    ((overlap + WINDOW_MS) * 4 >= extent * 3
                        && range.start_ms.abs_diff(start_ms) <= SEARCH_MS
                        && end.abs_diff(end_ms) <= SEARCH_MS)
                        .then_some((overlap, start_ms, end_ms))
                })
                .max_by_key(|(overlap, _, _)| *overlap);
            if let Some((_, start_ms, end_ms)) = best {
                *range = MelodyRange { start_ms, end_ms };
            }
        }
    }

    pub(crate) fn finish(&self, interpretation: Interpretation) -> FinishedRecording {
        let length = duration(&self.audio);
        let mut ranges = interpretation.melody_ranges;
        ranges.sort_unstable_by_key(|range| (range.start_ms, range.end_ms));
        let mut valid: Vec<MelodyRange> = Vec::new();
        for range in ranges {
            let end_ms = range.end_ms.min(length);
            if end_ms <= range.start_ms {
                continue;
            }
            if let Some(previous) = valid
                .last_mut()
                .filter(|previous| range.start_ms < previous.end_ms)
            {
                previous.end_ms = previous.end_ms.max(end_ms);
            } else {
                valid.push(MelodyRange {
                    start_ms: range.start_ms,
                    end_ms,
                });
            }
        }
        let clips: Vec<_> = valid
            .into_iter()
            .take(20)
            .map(|range| {
                let samples = slice(
                    &self.audio,
                    &Region {
                        start_ms: range.start_ms,
                        end_ms: range.end_ms,
                        kind: Kind::Melody,
                        text: None,
                    },
                );
                Clip {
                    start_ms: range.start_ms,
                    end_ms: range.end_ms,
                    data_url: wav_url(samples),
                    size: 44 + 2 * samples.len(),
                }
            })
            .collect();
        let transcript = interpretation.transcript.trim().to_owned();
        let warning = (transcript.is_empty() && clips.is_empty())
            .then(|| "录音中暂未识别出讲话或哼唱。".into());
        FinishedRecording {
            material_id: self.material_id.clone(),
            transcript,
            clips,
            warning,
        }
    }

    pub(crate) fn unavailable(&self, warning: String) -> FinishedRecording {
        FinishedRecording {
            material_id: self.material_id.clone(),
            transcript: String::new(),
            clips: Vec::new(),
            warning: Some(warning),
        }
    }
}

#[tauri::command]
pub async fn extract_recording(
    app: AppHandle,
    runtime: State<'_, RuntimeLocator>,
    attachment: AudioAttachment,
    locale: String,
) -> Result<FinishedRecording, String> {
    let runtime = runtime.read(&app)?;
    let take = tokio::task::spawn_blocking(move || {
        let prepared = prepare_audio(&[attachment])?;
        let source = prepared.files.first().ok_or("没有录到音频，请重试。")?;
        MixedRecording::new(source, None)
    })
    .await
    .map_err(|error| error.to_string())??;
    let interpretation = take.interpret_locally(&runtime, &locale).await?;
    Ok(take.finish(interpretation))
}

#[tauri::command]
pub async fn prepare_voice_classifier(
    app: AppHandle,
    runtime: State<'_, RuntimeLocator>,
    session_id: String,
) -> Result<(), String> {
    let model = runtime.read(&app)?;
    let mut voice = runtime.voice.lock().await;
    let classifier = timeout(Duration::from_secs(20), VoiceClassifier::start(&model))
        .await
        .map_err(|_| "YAMNet 自动切分超时。")??;
    *voice = Some((session_id, classifier));
    Ok(())
}

#[tauri::command]
pub async fn release_voice_classifier(
    runtime: State<'_, RuntimeLocator>,
    session_id: String,
) -> Result<(), String> {
    let mut voice = runtime.voice.lock().await;
    if voice.as_ref().is_some_and(|(id, _)| id == &session_id) {
        *voice = None;
    }
    Ok(())
}

#[tauri::command]
pub async fn qualify_voice_phrase(
    runtime: State<'_, RuntimeLocator>,
    session_id: String,
    attachment: AudioAttachment,
) -> Result<bool, String> {
    let mut voice = runtime.voice.try_lock().map_err(|_| "YAMNet 尚未就绪。")?;
    let classifier = voice
        .as_mut()
        .filter(|(id, _)| id == &session_id)
        .map(|(_, classifier)| classifier)
        .ok_or("YAMNet 尚未就绪。")?;
    let (take, tonal) = tokio::task::spawn_blocking(move || {
        let prepared = prepare_audio(&[attachment])?;
        let source = prepared.files.first().ok_or("没有录到音频，请重试。")?;
        let take = MixedRecording::new(source, None)?;
        let tonal = sustained_pitch(&take.audio.samples);
        Ok::<_, String>((take, tonal))
    })
    .await
    .map_err(|error| error.to_string())??;
    // Use the warm model at a candidate pause. A timed-out worker can leave a stale
    // reply on stdout, so retire it and fall back to the microphone's pause detector.
    let frames = match timeout(
        Duration::from_millis(1500),
        classifier.classify(take.wav.path()),
    )
    .await
    {
        Ok(Ok(frames)) => frames,
        _ => {
            *voice = None;
            return Err("YAMNet 自动切分失败。".into());
        }
    };
    Ok(tonal
        || frames.is_empty()
        || frames
            .iter()
            .any(|frame| frame.speech >= 0.10 || frame.melody >= 0.08))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cuts_cover_the_original_and_follow_a_quiet_boundary() {
        let samples = [
            vec![0.2; SAMPLE_RATE],
            vec![0.0; SAMPLE_RATE / 4],
            vec![0.12; SAMPLE_RATE],
        ]
        .concat();
        let audio = Audio {
            samples,
            source_rate: SAMPLE_RATE as u32,
            source_channels: 1,
        };
        let frames = [
            Frame {
                start: 0.0,
                end: 1.1,
                speech: 0.9,
                melody: 0.0,
            },
            Frame {
                start: 1.1,
                end: 2.25,
                speech: 0.0,
                melody: 0.8,
            },
        ];
        let regions = split(&audio, &frames);
        assert_eq!(
            regions.iter().map(|region| region.kind).collect::<Vec<_>>(),
            [Kind::Speech, Kind::Ignore, Kind::Melody]
        );
        assert_eq!(regions[0].end_ms, 1000);
        assert_eq!(regions[2].start_ms, 1240);
        assert_eq!(regions.last().unwrap().end_ms, duration(&audio));
        assert!(regions
            .windows(2)
            .all(|pair| pair[0].end_ms == pair[1].start_ms));
    }

    #[test]
    fn resolves_a_tonal_phrase_between_connected_spoken_phrases() {
        let tone = |hz: f32, ms: usize| {
            (0..SAMPLE_RATE * ms / 1000).map(move |index| {
                (index as f32 * hz * std::f32::consts::TAU / SAMPLE_RATE as f32).sin()
            })
        };
        let speech: Vec<_> = tone(173.0, 800)
            .zip(tone(1200.0, 800))
            .map(|(voice, overtones)| 0.12 * voice + 0.08 * overtones)
            .collect();
        let humming: Vec<_> = tone(220.0, 360)
            .chain(tone(260.0, 390))
            .map(|sample| 0.15 * sample)
            .collect();
        let audio = Audio {
            samples: [&speech[..], &humming[..], &speech[..]].concat(),
            source_rate: SAMPLE_RATE as u32,
            source_channels: 1,
        };
        let frames = [
            Frame {
                start: 0.0,
                end: 1.03,
                speech: 0.9,
                melody: 0.0,
            },
            Frame {
                start: 1.03,
                end: 1.47,
                speech: 0.1,
                melody: 0.0,
            },
            Frame {
                start: 1.47,
                end: 2.35,
                speech: 0.9,
                melody: 0.0,
            },
        ];
        let regions = split(&audio, &frames);
        assert_eq!(
            regions.iter().map(|region| region.kind).collect::<Vec<_>>(),
            [Kind::Speech, Kind::Melody, Kind::Speech]
        );
        assert!(regions[1].start_ms.abs_diff(800) <= 2 * WINDOW_MS);
        assert!(regions[1].end_ms.abs_diff(1550) <= 2 * WINDOW_MS);
        let take = MixedRecording {
            material_id: "source".into(),
            audio,
            wav: tempfile::NamedTempFile::new().unwrap(),
        };
        let mut estimate = Interpretation {
            material_id: "source".into(),
            transcript: String::new(),
            melody_ranges: vec![MelodyRange {
                start_ms: 700,
                end_ms: 1640,
            }],
        };
        take.refine_melody_boundaries(&mut estimate);
        assert!(estimate.melody_ranges[0].start_ms.abs_diff(800) <= 2 * WINDOW_MS);
        assert!(estimate.melody_ranges[0].end_ms.abs_diff(1550) <= 2 * WINDOW_MS);
    }

    #[test]
    fn saves_only_valid_non_overlapping_ranges_from_the_original_take() {
        let take = MixedRecording {
            material_id: "source".into(),
            audio: Audio {
                samples: vec![0.2; SAMPLE_RATE],
                source_rate: SAMPLE_RATE as u32,
                source_channels: 1,
            },
            wav: tempfile::NamedTempFile::new().unwrap(),
        };
        let result = take.finish(Interpretation {
            material_id: "source".into(),
            transcript: "  延长尾音  ".into(),
            melody_ranges: vec![
                MelodyRange {
                    start_ms: 920,
                    end_ms: 1100,
                },
                MelodyRange {
                    start_ms: 200,
                    end_ms: 390,
                },
                MelodyRange {
                    start_ms: 300,
                    end_ms: 500,
                },
                MelodyRange {
                    start_ms: 1050,
                    end_ms: 1200,
                },
                MelodyRange {
                    start_ms: 650,
                    end_ms: 640,
                },
            ],
        });
        assert_eq!(result.transcript, "延长尾音");
        assert_eq!(
            result
                .clips
                .iter()
                .map(|clip| (clip.start_ms, clip.end_ms, clip.size))
                .collect::<Vec<_>>(),
            [(200, 500, 14444), (920, 1000, 3884)]
        );
    }

    #[tokio::test]
    #[ignore = "uses a local mixed WAV and provisioned YAMNet/whisper.cpp tools"]
    async fn extract_local_recording_fixture() {
        let directory = PathBuf::from(std::env::var_os("RHYTHM_RECORDING_BENCHMARK").unwrap());
        let source = directory.join("mixed-reference.wav");
        let take = MixedRecording {
            material_id: "fixture".into(),
            audio: crate::audio_pcm::decode_file(&source).unwrap(),
            wav: {
                let mut file = tempfile::NamedTempFile::new().unwrap();
                file.write_all(&fs::read(source).unwrap()).unwrap();
                file
            },
        };
        let runtime = PortableRuntime::read(&directory.join(RUNTIME_FILE)).unwrap();
        let started = std::time::Instant::now();
        let interpretation = take.interpret_locally(&runtime, "zh-CN").await.unwrap();
        let finished = take.finish(interpretation);
        let clips: Vec<_> = finished
            .clips
            .iter()
            .map(|clip| json!({"startMs":clip.start_ms,"endMs":clip.end_ms,"size":clip.size}))
            .collect();
        let refinement = fs::read(directory.join("approximate-melody-ranges.json"))
            .ok()
            .map(|bytes| {
                let mut estimate = Interpretation {
                    material_id: take.material_id.clone(),
                    transcript: String::new(),
                    melody_ranges: serde_json::from_slice(&bytes).unwrap(),
                };
                take.refine_melody_boundaries(&mut estimate);
                estimate.melody_ranges
            });
        let output = json!({"elapsedMs":started.elapsed().as_millis(),"transcript":finished.transcript,"clips":clips,"refinedRanges":refinement});
        fs::write(
            directory.join("portable-extraction.json"),
            serde_json::to_vec_pretty(&output).unwrap(),
        )
        .unwrap();
    }
}
