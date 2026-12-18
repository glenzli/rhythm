use base64::{engine::general_purpose::STANDARD, Engine};
use std::{fs::File, io::Cursor, path::Path, process::Command};
use symphonia::core::{
    audio::SampleBuffer,
    codecs::DecoderOptions,
    errors::Error,
    formats::FormatOptions,
    io::{MediaSource, MediaSourceStream},
    meta::MetadataOptions,
    probe::Hint,
};

pub const SAMPLE_RATE: usize = 24_000;
const MAX_SECONDS: usize = 20 * 60;

pub struct Audio {
    pub samples: Vec<f32>,
    pub source_rate: u32,
    pub source_channels: usize,
}

impl Audio {
    pub fn duration(&self) -> f64 {
        self.samples.len() as f64 / SAMPLE_RATE as f64
    }
}

fn decode(source: Box<dyn MediaSource>, extension: &str) -> Result<Audio, String> {
    let mut hint = Hint::new();
    hint.with_extension(extension);
    let stream = MediaSourceStream::new(source, Default::default());
    let mut format = symphonia::default::get_probe()
        .format(
            &hint,
            stream,
            &FormatOptions {
                enable_gapless: true,
                ..Default::default()
            },
            &MetadataOptions::default(),
        )
        .map_err(|error| error.to_string())?
        .format;
    let track = format.default_track().ok_or("音频没有可解码的声道")?;
    let track_id = track.id;
    let mut decoder = symphonia::default::get_codecs()
        .make(&track.codec_params, &DecoderOptions::default())
        .map_err(|error| error.to_string())?;
    let mut mono = Vec::new();
    let mut source_rate = 0;
    let mut source_channels = 0;
    loop {
        let packet = match format.next_packet() {
            Ok(packet) => packet,
            Err(Error::IoError(error)) if error.kind() == std::io::ErrorKind::UnexpectedEof => {
                break
            }
            Err(error) => return Err(error.to_string()),
        };
        if packet.track_id() != track_id {
            continue;
        }
        let decoded = decoder.decode(&packet).map_err(|error| error.to_string())?;
        let spec = *decoded.spec();
        let channels = spec.channels.count();
        if channels == 0 || spec.rate == 0 {
            return Err("音频采样格式无效".into());
        }
        if source_rate != 0 && (source_rate != spec.rate || source_channels != channels) {
            return Err("音频中途改变了采样格式".into());
        }
        source_rate = spec.rate;
        source_channels = channels;
        let mut buffer = SampleBuffer::<f32>::new(decoded.capacity() as u64, spec);
        buffer.copy_interleaved_ref(decoded);
        if mono.len() + buffer.samples().len() / channels > MAX_SECONDS * source_rate as usize {
            return Err("声学分析支持最长 20 分钟的单个录音".into());
        }
        for frame in buffer.samples().chunks_exact(channels) {
            mono.push(frame.iter().sum::<f32>() / channels as f32);
        }
    }
    if mono.is_empty() || source_rate == 0 {
        return Err("音频没有可分析的采样".into());
    }
    Ok(Audio {
        samples: resample(&mono, source_rate),
        source_rate,
        source_channels,
    })
}

// Opus recordings are not supported by the Symphonia codec registry. FFmpeg is
// an optional local fallback for the two specific containers that carry them.
fn decode_webm_or_ogg(path: &Path, extension: &str) -> Result<Audio, String> {
    let format = if extension == "webm" {
        "matroska"
    } else {
        "ogg"
    };
    let seconds = (MAX_SECONDS + 1).to_string();
    for binary in [
        "ffmpeg",
        "/opt/homebrew/bin/ffmpeg",
        "/usr/local/bin/ffmpeg",
    ] {
        let output = Command::new(binary)
            .args([
                "-nostdin",
                "-v",
                "error",
                "-protocol_whitelist",
                "file,pipe",
                "-f",
                format,
                "-i",
            ])
            .arg(path)
            .args([
                "-vn", "-t", &seconds, "-ac", "1", "-ar", "24000", "-f", "f32le", "pipe:1",
            ])
            .output();
        let Ok(output) = output else { continue };
        if !output.status.success() {
            continue;
        }
        if output.stdout.len() > MAX_SECONDS * SAMPLE_RATE * 4 {
            return Err("声学分析支持最长 20 分钟的单个录音".into());
        }
        let samples: Vec<_> = output
            .stdout
            .chunks_exact(4)
            .map(|bytes| f32::from_le_bytes(bytes.try_into().unwrap()))
            .collect();
        if !samples.is_empty() {
            return Ok(Audio {
                samples,
                source_rate: 0,
                source_channels: 0,
            });
        }
    }
    Err("当前录音的编码需要本机 FFmpeg 解码，也可以导入 MP3、WAV 或 M4A".into())
}

pub fn decode_file(path: &Path) -> Result<Audio, String> {
    let extension = path
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("");
    let file = File::open(path).map_err(|error| error.to_string())?;
    match decode(Box::new(file), extension) {
        Err(_) if matches!(extension, "webm" | "ogg") => decode_webm_or_ogg(path, extension),
        result => result,
    }
}

pub fn decode_bytes(bytes: Vec<u8>, extension: &str) -> Result<Audio, String> {
    decode(Box::new(Cursor::new(bytes)), extension)
}

fn resample(samples: &[f32], source_rate: u32) -> Vec<f32> {
    if source_rate as usize == SAMPLE_RATE {
        return samples.to_vec();
    }
    let ratio = source_rate as f64 / SAMPLE_RATE as f64;
    let length = (samples.len() as f64 / ratio).round() as usize;
    let last = samples.len() - 1;
    (0..length)
        .map(|index| {
            let position = index as f64 * ratio;
            if ratio <= 1.0 {
                let left = (position.floor() as usize).min(last);
                let fraction = position.fract() as f32;
                return samples[left] * (1.0 - fraction) + samples[(left + 1).min(last)] * fraction;
            }
            // Average input sample areas when reducing the sample rate, avoiding
            // the discontinuities of nearest-neighbor decimation.
            let end = (position + ratio).min(samples.len() as f64);
            let mut value = 0.0;
            for input in position.floor() as usize..end.ceil() as usize {
                let weight = (end.min(input as f64 + 1.0) - position.max(input as f64)).max(0.0);
                value += samples[input.min(last)] as f64 * weight;
            }
            (value / (end - position).max(f64::EPSILON)) as f32
        })
        .collect()
}

pub fn wav_bytes(samples: &[f32]) -> Vec<u8> {
    let length = (samples.len() * 2) as u32;
    let mut wav = Vec::with_capacity(44 + length as usize);
    wav.extend_from_slice(b"RIFF");
    wav.extend_from_slice(&(36 + length).to_le_bytes());
    wav.extend_from_slice(b"WAVEfmt ");
    wav.extend_from_slice(&16_u32.to_le_bytes());
    wav.extend_from_slice(&1_u16.to_le_bytes());
    wav.extend_from_slice(&1_u16.to_le_bytes());
    wav.extend_from_slice(&(SAMPLE_RATE as u32).to_le_bytes());
    wav.extend_from_slice(&(SAMPLE_RATE as u32 * 2).to_le_bytes());
    wav.extend_from_slice(&2_u16.to_le_bytes());
    wav.extend_from_slice(&16_u16.to_le_bytes());
    wav.extend_from_slice(b"data");
    wav.extend_from_slice(&length.to_le_bytes());
    for sample in samples {
        wav.extend_from_slice(&((sample.clamp(-1.0, 1.0) * 32_767.0) as i16).to_le_bytes());
    }
    wav
}

pub fn wav_url(samples: &[f32]) -> String {
    format!(
        "data:audio/wav;base64,{}",
        STANDARD.encode(wav_bytes(samples))
    )
}
