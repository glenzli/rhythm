use crate::{
    audio_analysis::{rounded, SegmentAnalysis},
    audio_pcm::{decode_bytes, SAMPLE_RATE},
    score_draft::{Instrument, RenderNote, DEFAULT_VELOCITY},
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
    #[serde(rename = "velocityLayer")]
    velocity_layer: Option<u8>,
    #[serde(rename = "loop")]
    sustain_loop: Option<SampleLoop>,
    release: Option<f64>,
}

#[derive(Clone, Copy, Deserialize)]
struct SampleLoop {
    start: f64,
    end: f64,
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
        let filename = name.strip_prefix("piano/").unwrap_or(name);
        if Path::new(filename)
            .file_name()
            .and_then(|value| value.to_str())
            != Some(filename)
        {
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

    fn sample(
        &mut self,
        instrument: Instrument,
        midi: u8,
        layer: Option<u8>,
    ) -> Result<(Sample, &[f32]), String> {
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
            .filter(|sample| sample.instrument == instrument && sample.velocity_layer == layer)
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
        let decoded = &self.decoded[&sample.file];
        Ok((sample, decoded))
    }

    pub fn render(&mut self, notes: &[RenderNote], duration: f64) -> Result<Vec<f32>, String> {
        let mut mix = vec![0.0_f32; (duration * SAMPLE_RATE as f64).round() as usize];
        let mut closed_hats: HashMap<&str, Vec<f64>> = HashMap::new();
        for note in notes
            .iter()
            .filter(|note| note.instrument == Instrument::Drums && note.midi == 42)
        {
            closed_hats
                .entry(&note.track_id)
                .or_default()
                .push(note.start);
        }
        for times in closed_hats.values_mut() {
            times.sort_by(f64::total_cmp);
        }
        for note in notes {
            let start = (note.start * SAMPLE_RATE as f64).round() as usize;
            if start >= mix.len() {
                continue;
            }
            let instrument_level = match note.instrument {
                Instrument::Piano => 0.65,
                Instrument::ElectricPiano => 0.51,
                Instrument::Guitar => 0.43,
                Instrument::SteelGuitar => 0.48,
                Instrument::CleanGuitar => 0.49,
                Instrument::ElectricBass => 0.55,
                Instrument::Cello => 0.46,
                Instrument::Strings => 0.42,
                Instrument::Flute => 0.37,
                Instrument::Pad => 0.33,
                Instrument::Marimba => 0.52,
                Instrument::Drums => 0.4,
            };
            let mut limit = f64::INFINITY;
            if note.instrument == Instrument::Drums && note.midi == 46 {
                if let Some(times) = closed_hats.get(note.track_id.as_str()) {
                    if let Some(close) = times.get(times.partition_point(|time| *time < note.start))
                    {
                        limit = close - note.start;
                    }
                }
            }
            for (layer, weight) in velocity_mix(note.instrument, note.velocity) {
                if weight == 0.0 {
                    continue;
                }
                let (preset, sample) = self.sample(note.instrument, note.midi, layer)?;
                render_sample(
                    note,
                    &preset,
                    sample,
                    &mut mix[start..],
                    limit,
                    instrument_level * note.gain * weight,
                );
            }
        }
        let peak = mix.iter().map(|value| value.abs()).fold(0.0, f32::max);
        if peak > 0.95 {
            mix.iter_mut().for_each(|value| *value *= 0.95 / peak);
        }
        Ok(mix)
    }
}

fn velocity_mix(instrument: Instrument, velocity: u8) -> [(Option<u8>, f64); 2] {
    if instrument != Instrument::Piano {
        return [
            (None, f64::from(velocity) / f64::from(DEFAULT_VELOCITY)),
            (None, 0.0),
        ];
    }
    for (layer, split) in [(1, 32), (2, 64), (3, 96)] {
        if velocity <= split - 8 {
            return [(Some(layer), 1.0), (None, 0.0)];
        }
        if velocity < split + 7 {
            let phase = f64::from(velocity - (split - 8)) / 15.0 * std::f64::consts::FRAC_PI_2;
            return [(Some(layer), phase.cos()), (Some(layer + 1), phase.sin())];
        }
    }
    [(Some(4), 1.0), (None, 0.0)]
}

fn render_sample(
    note: &RenderNote,
    preset: &Sample,
    sample: &[f32],
    mix: &mut [f32],
    limit: f64,
    level: f64,
) {
    let rate = 2.0_f64.powf((f64::from(note.midi) - f64::from(preset.midi)) / 12.0);
    let loop_frames = preset
        .sustain_loop
        .map(|points| {
            let frame = |seconds: f64| (seconds * SAMPLE_RATE as f64).round() as usize;
            frame(points.start)..frame(points.end).min(sample.len())
        })
        .filter(|frames| !frames.is_empty());
    let mut release = preset
        .release
        .unwrap_or(if note.instrument == Instrument::Piano {
            0.19
        } else {
            0.11
        });
    let mut sounding = if note.instrument == Instrument::Drums {
        (sample.len() as f64 / SAMPLE_RATE as f64).min(2.5)
    } else {
        note.duration
    };
    if limit < sounding + release {
        release = limit.min(0.006);
        sounding = limit - release;
    }
    let length = ((sounding + release) * SAMPLE_RATE as f64).ceil() as usize;
    for (index, output) in mix.iter_mut().take(length).enumerate() {
        let time = index as f64 / SAMPLE_RATE as f64;
        let mut position = (index as f64 + note.sample_offset * SAMPLE_RATE as f64) * rate;
        if let Some(frames) = &loop_frames {
            if position >= frames.end as f64 {
                position =
                    frames.start as f64 + (position - frames.end as f64) % frames.len() as f64;
            }
        }
        let left = position as usize;
        let mut right = left + 1;
        if let Some(frames) = &loop_frames {
            if right >= frames.end {
                right = frames.start;
            }
        }
        if right >= sample.len() {
            break;
        }
        let fraction = position.fract() as f32;
        let value = sample[left] * (1.0 - fraction) + sample[right] * fraction;
        let envelope =
            (time / 0.004).min(1.0) * (1.0 - (time - sounding).max(0.0) / release).max(0.0);
        *output += value * (envelope * level * 0.75) as f32;
    }
}

pub fn compare(source: &SegmentAnalysis, notes: &[RenderNote]) -> Value {
    let duration = source.end - source.start;
    let mut planned: Vec<_> = notes
        .iter()
        .filter(|note| note.start < duration && note.sample_offset == 0.0)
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::score_draft::Draft;

    #[test]
    fn bundled_instruments_render_and_looped_notes_hold_across_bars() {
        let tracks: Vec<_> = [
            ("steel-guitar", 64),
            ("electric-bass", 40),
            ("cello", 57),
            ("flute", 69),
            ("marimba", 72),
            ("electric-piano", 61),
            ("clean-guitar", 64),
            ("strings", 64),
            ("pad", 60),
        ]
        .map(|(instrument, pitch)| {
            json!({"id": instrument, "name": instrument, "instrument": instrument, "muted": false,
                "measures": [[{"start": 0, "duration": 1920, "pitches": [pitch]}],
                    [{"start": 0, "duration": 1920, "pitches": [pitch], "tieFromPrevious": [pitch]}]]})
        })
        .into_iter()
        .collect();
        let draft = Draft::new(
            &json!({"title": "Instrument check", "composer": "", "bpm": 120,
            "meter": "4/4", "key": "C", "tracks": tracks}),
        )
        .unwrap();
        let (duration, notes) = draft.notes(0, 2).unwrap();
        assert_eq!(notes.len(), 9);
        let mut bank = SampleBank::new(None);
        for note in notes {
            assert_eq!(note.duration, 4.0);
            let instrument = note.instrument;
            let sound = bank.render(&[note], duration).unwrap();
            assert_eq!(sound.len(), SAMPLE_RATE * 4);
            assert!(sound[..SAMPLE_RATE].iter().any(|value| value.abs() > 0.01));
            if matches!(
                instrument,
                Instrument::Cello | Instrument::Flute | Instrument::Strings | Instrument::Pad
            ) {
                assert!(sound[SAMPLE_RATE * 3..]
                    .iter()
                    .any(|value| value.abs() > 0.01));
            }
        }
        for midi in [45, 49, 50, 51] {
            let note = RenderNote {
                track_id: "kit".into(),
                bar: 0,
                instrument: Instrument::Drums,
                midi,
                velocity: DEFAULT_VELOCITY,
                gain: 1.0,
                start: 0.0,
                duration: 0.25,
                sample_offset: 0.0,
            };
            let sound = bank.render(&[note], 1.0).unwrap();
            assert!(
                sound.iter().any(|value| value.abs() > 0.01),
                "silent drum {midi}"
            );
        }
    }

    #[test]
    fn a_closed_hat_chokes_the_open_hat_on_its_own_kit() {
        let note = |track: &str, midi, start, gain| RenderNote {
            track_id: track.into(),
            bar: 0,
            instrument: Instrument::Drums,
            midi,
            velocity: DEFAULT_VELOCITY,
            gain,
            start,
            duration: 0.25,
            sample_offset: 0.0,
        };
        let mut bank = SampleBank::new(None);
        let choked = bank
            .render(
                &[note("kit", 46, 0.0, 1.0), note("kit", 42, 0.12, 0.0)],
                0.6,
            )
            .unwrap();
        let ringing = bank
            .render(
                &[note("kit", 46, 0.0, 1.0), note("other", 42, 0.12, 0.0)],
                0.6,
            )
            .unwrap();
        let cutoff = SAMPLE_RATE * 12 / 100;
        assert!(choked[..cutoff].iter().any(|value| value.abs() > 0.001));
        assert!(choked[cutoff..].iter().all(|value| *value == 0.0));
        assert!(ringing[cutoff..].iter().any(|value| value.abs() > 0.001));
    }
}
