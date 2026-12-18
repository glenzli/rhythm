use crate::{
    audio_analysis::{rounded, SegmentAnalysis},
    audio_pcm::{decode_bytes, SAMPLE_RATE},
    score_draft::{Instrument, RenderNote},
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{collections::HashMap, path::Path};
use tauri::AppHandle;

#[derive(Clone, Deserialize)]
struct Sample {
    instrument: Instrument,
    midi: u8,
    file: String,
}

#[derive(Deserialize)]
struct Manifest {
    samples: Vec<Sample>,
}

pub struct SampleBank {
    app: Option<AppHandle>,
    manifest: Option<Manifest>,
    decoded: HashMap<String, Vec<f32>>,
}

impl SampleBank {
    pub fn new(app: Option<AppHandle>) -> Self {
        Self {
            app,
            manifest: None,
            decoded: HashMap::new(),
        }
    }

    fn asset(&self, name: &str) -> Result<Vec<u8>, String> {
        // Names come exclusively from the bundled manifest, never tool arguments.
        if Path::new(name).file_name().and_then(|value| value.to_str()) != Some(name) {
            return Err("Invalid instrument sample name".into());
        }
        if let Some(app) = &self.app {
            if let Some(asset) = app.asset_resolver().get(format!("samples/{name}")) {
                return Ok(asset.bytes);
            }
        }
        #[cfg(any(debug_assertions, test))]
        if let Ok(bytes) = std::fs::read(
            Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("../public/samples")
                .join(name),
        ) {
            return Ok(bytes);
        }
        Err(format!("Instrument asset unavailable: {name}"))
    }

    fn sample(&mut self, instrument: Instrument, midi: u8) -> Result<(u8, &[f32]), String> {
        if self.manifest.is_none() {
            self.manifest = Some(
                serde_json::from_slice(&self.asset("manifest.json")?)
                    .map_err(|error| error.to_string())?,
            );
        }
        let sample = self
            .manifest
            .as_ref()
            .unwrap()
            .samples
            .iter()
            .filter(|sample| sample.instrument == instrument)
            .min_by_key(|sample| sample.midi.abs_diff(midi))
            .cloned()
            .ok_or("Instrument samples unavailable")?;
        if !self.decoded.contains_key(&sample.file) {
            let bytes = self.asset(&sample.file)?;
            let extension = Path::new(&sample.file)
                .extension()
                .and_then(|value| value.to_str())
                .unwrap_or("mp3");
            self.decoded
                .insert(sample.file.clone(), decode_bytes(bytes, extension)?.samples);
        }
        Ok((sample.midi, &self.decoded[&sample.file]))
    }

    pub fn render(&mut self, notes: &[RenderNote], duration: f64) -> Result<Vec<f32>, String> {
        let mut mix = vec![0.0_f32; (duration * SAMPLE_RATE as f64).round() as usize];
        for note in notes {
            let start = (note.start * SAMPLE_RATE as f64).round() as usize;
            if start >= mix.len() {
                continue;
            }
            let (base_pitch, sample) = self.sample(note.instrument, note.midi)?;
            let rate = 2.0_f64.powf((note.midi as f64 - base_pitch as f64) / 12.0);
            let level = match note.instrument {
                Instrument::Piano => 0.65,
                Instrument::Guitar => 0.43,
                Instrument::Drums => 0.4,
            };
            let release = if note.instrument == Instrument::Piano {
                0.19
            } else {
                0.11
            };
            let sounding = if note.instrument == Instrument::Drums {
                (sample.len() as f64 / SAMPLE_RATE as f64).min(2.5)
            } else {
                note.duration
            };
            let length = ((sounding + release) * SAMPLE_RATE as f64).ceil() as usize;
            for (index, output) in mix[start..].iter_mut().take(length).enumerate() {
                let position = index as f64 * rate;
                let left = position as usize;
                if left + 1 >= sample.len() {
                    break;
                }
                let fraction = position.fract() as f32;
                let value = sample[left] * (1.0 - fraction) + sample[left + 1] * fraction;
                let time = index as f64 / SAMPLE_RATE as f64;
                let envelope =
                    (time / 0.004).min(1.0) * (1.0 - (time - sounding).max(0.0) / release).max(0.0);
                *output += value * (envelope * level * 0.75) as f32;
            }
        }
        let peak = mix.iter().map(|value| value.abs()).fold(0.0, f32::max);
        if peak > 0.95 {
            mix.iter_mut().for_each(|value| *value *= 0.95 / peak);
        }
        Ok(mix)
    }
}

pub fn compare(source: &SegmentAnalysis, notes: &[RenderNote]) -> Value {
    let duration = source.end - source.start;
    let mut planned: Vec<_> = notes
        .iter()
        .filter(|note| note.start < duration)
        .map(|note| source.start + note.start)
        .collect();
    planned.sort_by(f64::total_cmp);
    planned.dedup_by(|a, b| (*a - *b).abs() < 0.015);
    let mut used = vec![false; source.onsets.len()];
    let mut unmatched_draft = Vec::new();
    let mut errors = Vec::new();
    const TOLERANCE: f64 = 0.08;
    for &time in &planned {
        let closest = source
            .onsets
            .iter()
            .enumerate()
            .filter(|(index, onset)| {
                !used[*index] && (time - onset.time_seconds).abs() <= TOLERANCE
            })
            .min_by(|(_, a), (_, b)| {
                (a.time_seconds - time)
                    .abs()
                    .total_cmp(&(b.time_seconds - time).abs())
            });
        if let Some((index, onset)) = closest {
            used[index] = true;
            errors.push(onset.time_seconds - time);
        } else {
            unmatched_draft.push(rounded(time));
        }
    }
    let unmatched_source: Vec<_> = source
        .onsets
        .iter()
        .zip(&used)
        .filter(|(_, matched)| !**matched)
        .map(|(onset, _)| rounded(onset.time_seconds))
        .collect();

    let mut pitch_support = Vec::new();
    let mut low_support = Vec::new();
    let pitched: Vec<_> = notes
        .iter()
        .filter(|note| note.instrument != Instrument::Drums && note.start < duration)
        .collect();
    for note in &pitched {
        let length = note.duration.min(duration - note.start);
        let support = [0.03_f64, 0.065, 0.12]
            .iter()
            .map(|&offset| {
                let time = source.start + note.start + offset.min(length * 0.75);
                source.relative_pitch(note.midi, time)
            })
            .fold(0.0, f64::max);
        pitch_support.push(support);
        if support < 0.25 {
            low_support.push(json!({"trackId":note.track_id,"bar":note.bar,"midi":note.midi,
                "absoluteOnsetSeconds":rounded(source.start + note.start),"relativePitchSupport":rounded(support)}));
        }
    }

    // Compare source acoustic chroma with the active pitches specified by the
    // draft, independent of the original recording's timbre or loudness.
    let mut similarities = Vec::new();
    for frame in 0..(duration / 0.04).ceil() as usize {
        let time = frame as f64 * 0.04;
        let mut expected = [0.0_f64; 12];
        for note in &pitched {
            if time >= note.start && time < note.start + note.duration {
                expected[note.midi as usize % 12] += 1.0;
            }
        }
        let measured = source.chroma(source.start + time);
        let a = expected
            .iter()
            .map(|value| value * value)
            .sum::<f64>()
            .sqrt();
        let b = measured
            .iter()
            .map(|value| value * value)
            .sum::<f64>()
            .sqrt();
        if a > 1e-9 && b > 1e-9 {
            similarities.push(
                expected
                    .iter()
                    .zip(measured)
                    .map(|(x, y)| *x * y)
                    .sum::<f64>()
                    / (a * b),
            );
        } else if a > 1e-9 || b > 1e-9 {
            similarities.push(0.0);
        }
    }
    fn average(values: &[f64]) -> Option<f64> {
        (!values.is_empty()).then(|| rounded(values.iter().sum::<f64>() / values.len() as f64))
    }
    let matches = errors.len();
    let mean_absolute_error: Vec<_> = errors.iter().map(|value| value.abs() * 1000.0).collect();
    json!({"sourceStartSeconds":rounded(source.start),"sourceEndSeconds":rounded(source.end),
        "onsetToleranceMs":80,"draftOnsetCount":planned.len(),"sourceOnsetCount":source.onsets.len(),"matchedOnsets":matches,
        "draftOnsetMatchFraction":(!planned.is_empty()).then(|| rounded(matches as f64 / planned.len() as f64)),
        "sourceOnsetCoverage":(!source.onsets.is_empty()).then(|| rounded(matches as f64 / source.onsets.len() as f64)),
        "meanMatchedOnsetErrorMs":average(&mean_absolute_error),
        "meanMatchedSourceMinusDraftMs":average(&errors.iter().map(|value| value * 1000.0).collect::<Vec<_>>()),
        "unmatchedSourceOnsetsSeconds":unmatched_source,"unmatchedDraftOnsetsSeconds":unmatched_draft,
        "pitchedDraftNotes":pitched.len(),"meanRelativePitchSupport":average(&pitch_support),
        "lowPitchSupportCount":low_support.len(),"lowPitchSupportNotes":low_support.iter().take(160).collect::<Vec<_>>(),
        "activeChromaSimilarity":average(&similarities),
        "interpretation":"Heuristic feedback, not ground-truth transcription accuracy. The original mix can contain additional instruments, and harmonics may mask or mimic pitches. Draft rendering uses Rhythm's bundled instrument samples, note timing and approximate gain envelopes. Use the missing attacks, pitch support and the two audio clips to revise the draft; do not maximize coverage by adding unrelated instruments."})
}
