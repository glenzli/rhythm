use crate::audio_pcm::SAMPLE_RATE;
use rustfft::{num_complex::Complex32, Fft, FftPlanner};
use serde::{Deserialize, Deserializer, Serialize, Serializer};
use serde_json::{json, Value};
use std::{f32::consts::TAU, ops::Range, sync::Arc};

const ONSET_HOP: usize = SAMPLE_RATE / 100;
const PITCH_HOP: usize = SAMPLE_RATE / 25;
const MIN_MIDI: u8 = 21;
const PITCH_COUNT: usize = 88;

pub fn rounded(value: f64) -> f64 {
    (value * 1000.0).round() / 1000.0
}

struct Spectrum {
    fft: Arc<dyn Fft<f32>>,
    window: Vec<f32>,
    buffer: Vec<Complex32>,
    scratch: Vec<Complex32>,
    magnitudes: Vec<f32>,
    scale: f32,
}

impl Spectrum {
    fn new(size: usize, window_size: usize) -> Self {
        let fft = FftPlanner::new().plan_fft_forward(size);
        let window: Vec<_> = (0..window_size)
            .map(|index| 0.5 - 0.5 * (TAU * index as f32 / window_size as f32).cos())
            .collect();
        let scale = 2.0 / window.iter().sum::<f32>();
        Self {
            scratch: vec![Complex32::default(); fft.get_inplace_scratch_len()],
            fft,
            window,
            buffer: vec![Complex32::default(); size],
            magnitudes: vec![0.0; size / 2 + 1],
            scale,
        }
    }

    fn frame(&mut self, samples: &[f32], center: usize) -> &[f32] {
        self.buffer.fill(Complex32::default());
        let start = center as isize - self.window.len() as isize / 2;
        for (index, &weight) in self.window.iter().enumerate() {
            let position = start + index as isize;
            if position >= 0 && (position as usize) < samples.len() {
                self.buffer[index].re = samples[position as usize] * weight;
            }
        }
        self.fft
            .process_with_scratch(&mut self.buffer, &mut self.scratch);
        for (magnitude, bin) in self.magnitudes.iter_mut().zip(&self.buffer) {
            *magnitude = bin.norm() * self.scale;
        }
        &self.magnitudes
    }
}

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Onset {
    pub time_seconds: f64,
    pub strength: f64,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Tempo {
    bpm: f64,
    period_seconds: f64,
    correlation: f64,
    periodic_strength: f64,
    pulse_phase_seconds: f64,
}

#[derive(Deserialize, Serialize)]
pub struct RhythmAnalysis {
    envelope: Vec<f32>,
    pub onsets: Vec<Onset>,
    tempos: Vec<Tempo>,
}

fn percentile(values: &[f32], position: f32) -> f32 {
    if values.is_empty() {
        return 0.0;
    }
    let mut ordered = values.to_vec();
    let index = (position * (ordered.len() - 1) as f32) as usize;
    ordered.select_nth_unstable_by(index, |a, b| a.total_cmp(b));
    ordered[index]
}

pub fn analyze_rhythm(samples: &[f32]) -> RhythmAnalysis {
    let mut spectrum = Spectrum::new(1024, 1024);
    let band_edges = [
        (40.0, 180.0),
        (180.0, 600.0),
        (600.0, 2000.0),
        (2000.0, 8000.0),
    ];
    let bands: Vec<Range<usize>> = band_edges
        .iter()
        .map(|&(low, high)| {
            (low * 1024.0 / SAMPLE_RATE as f32).ceil() as usize
                ..(high * 1024.0 / SAMPLE_RATE as f32).ceil() as usize
        })
        .collect();
    let frames = samples.len().div_ceil(ONSET_HOP);
    let mut flux = vec![[0.0; 4]; frames];
    let mut energy = Vec::with_capacity(frames);
    let mut previous = vec![0.0_f32; 513];
    for (frame, row) in flux.iter_mut().enumerate() {
        let center = frame * ONSET_HOP;
        let magnitudes = spectrum.frame(samples, center);
        let wave =
            &samples[center.saturating_sub(ONSET_HOP)..(center + ONSET_HOP).min(samples.len())];
        energy.push(
            wave.iter().map(|sample| sample * sample).sum::<f32>() / wave.len().max(1) as f32,
        );
        for (band, bins) in bands.iter().enumerate() {
            let mut sum = 0.0;
            for bin in bins.clone() {
                let value = (1.0 + 120.0 * magnitudes[bin]).ln();
                sum += (value - previous[bin]).max(0.0);
                previous[bin] = value;
            }
            row[band] = sum / bins.len() as f32;
        }
    }
    // Avoid amplifying tiny codec leakage in nearly steady or empty frequency
    // bands. Scale the floor with recording level so quiet recordings retain
    // useful onset evidence.
    let flux_floor = (percentile(&energy, 0.95).sqrt() * 0.07).clamp(1e-5, 0.03);
    let scales: Vec<_> = (0..bands.len())
        .map(|band| {
            percentile(&flux.iter().map(|row| row[band]).collect::<Vec<_>>(), 0.9).max(flux_floor)
        })
        .collect();
    let envelope: Vec<f32> = flux
        .iter()
        .map(|row| {
            row.iter()
                .zip(&scales)
                .map(|(&value, scale)| value / scale)
                .sum::<f32>()
                / bands.len() as f32
        })
        .collect();
    let onsets = onset_peaks(&envelope, &energy);
    let tempos = tempo_candidates(&envelope);
    RhythmAnalysis {
        envelope,
        onsets,
        tempos,
    }
}

fn onset_peaks(envelope: &[f32], energy: &[f32]) -> Vec<Onset> {
    let mut result = Vec::new();
    let reference_energy = percentile(energy, 0.95);
    for index in 0..envelope.len() {
        let value = envelope[index];
        let neighborhood = &envelope[index.saturating_sub(12)..(index + 13).min(envelope.len())];
        let local_mean = neighborhood.iter().sum::<f32>() / neighborhood.len() as f32;
        if value < (1.25 * local_mean + 0.08).max(0.22) {
            continue;
        }
        let nearby = &envelope[index.saturating_sub(3)..(index + 4).min(envelope.len())];
        if nearby.iter().any(|&other| other > value) {
            continue;
        }
        let before = &energy[index.saturating_sub(5)..index];
        let after = &energy[(index + 1).min(energy.len())..(index + 7).min(energy.len())];
        let prior_energy = before.iter().sum::<f32>() / before.len().max(1) as f32;
        let next_energy = percentile(after, 0.5);
        // An isolated note fading into silence changes the spectrum as well.
        // Suppress that clear release case without requiring every polyphonic
        // attack to increase the total mix energy.
        if prior_energy > 1e-9
            && next_energy < prior_energy * 0.35
            && next_energy < reference_energy * 0.10
        {
            continue;
        }
        let onset = Onset {
            time_seconds: index as f64 * ONSET_HOP as f64 / SAMPLE_RATE as f64,
            strength: rounded(value as f64),
        };
        if let Some(previous) = result.last_mut() {
            let previous: &mut Onset = previous;
            if onset.time_seconds - previous.time_seconds < 0.045 {
                if onset.strength > previous.strength {
                    *previous = onset;
                }
                continue;
            }
        }
        result.push(onset);
    }
    result
}

fn tempo_candidates(envelope: &[f32]) -> Vec<Tempo> {
    if envelope.len() < 250 {
        return Vec::new();
    }
    let mean = envelope.iter().sum::<f32>() / envelope.len() as f32;
    let centered: Vec<_> = envelope.iter().map(|&value| value - mean).collect();
    let energy = centered.iter().map(|value| value * value).sum::<f32>();
    if energy < 1e-6 {
        return Vec::new();
    }
    let correlation: Vec<_> = (0..=155)
        .map(|lag| {
            centered
                .iter()
                .zip(centered.iter().skip(lag))
                .map(|(a, b)| a * b)
                .sum::<f32>()
                / energy
        })
        .collect();

    // Combine onset autocorrelation with a finer spectral estimate of the
    // periodic pulse. Both retain half/double-tempo alternatives.
    let size = (centered.len() * 4).next_power_of_two().max(4096);
    let mut periodic = vec![Complex32::default(); size];
    for (index, &value) in centered.iter().enumerate() {
        let weight = 0.5 - 0.5 * (TAU * index as f32 / centered.len() as f32).cos();
        periodic[index].re = weight * value;
    }
    FftPlanner::new()
        .plan_fft_forward(size)
        .process(&mut periodic);
    let bpm_per_bin = 6000.0 / size as f64;
    let start_bin = (40.0 / bpm_per_bin).ceil() as usize;
    let end_bin = (260.0 / bpm_per_bin).floor() as usize;
    let spectral_peak = periodic[start_bin..=end_bin]
        .iter()
        .map(|bin| bin.norm())
        .fold(0.0_f32, f32::max)
        .max(1e-6);
    let mut tempos = Vec::new();
    for lag in 23..=150 {
        let value = correlation[lag];
        if value < 0.025 || value < correlation[lag - 1] || value < correlation[lag + 1] {
            continue;
        }
        let rough = 6000.0 / lag as f64;
        let radius = (rough * 0.035).max(2.0);
        let left = ((rough - radius) / bpm_per_bin)
            .ceil()
            .max(start_bin as f64) as usize;
        let right = ((rough + radius) / bpm_per_bin).floor().min(end_bin as f64) as usize;
        let Some(bin) = (left..=right)
            .max_by(|&a, &b| periodic[a].norm_sqr().total_cmp(&periodic[b].norm_sqr()))
        else {
            continue;
        };
        let bpm = bin as f64 * bpm_per_bin;
        let phase = (-f64::from(periodic[bin].arg()) / (std::f64::consts::TAU * bpm / 60.0))
            .rem_euclid(60.0 / bpm);
        tempos.push(Tempo {
            bpm: rounded(bpm),
            period_seconds: rounded(60.0 / bpm),
            correlation: rounded(value as f64),
            periodic_strength: rounded((periodic[bin].norm() / spectral_peak) as f64),
            pulse_phase_seconds: rounded(phase),
        });
    }
    tempos.sort_by(|a, b| b.correlation.total_cmp(&a.correlation));
    tempos.truncate(8);
    tempos
}

fn preferred_tempo(tempos: &[Tempo]) -> Option<&Tempo> {
    tempos
        .iter()
        .filter(|item| (70.0..=180.0).contains(&item.bpm))
        .max_by(|a, b| {
            (a.correlation + 0.35 * a.periodic_strength)
                .total_cmp(&(b.correlation + 0.35 * b.periodic_strength))
        })
        .or_else(|| tempos.first())
}

impl RhythmAnalysis {
    pub fn overview(&self, duration: f64) -> Value {
        let global = preferred_tempo(&self.tempos);
        let windows: Vec<_> = self.envelope.chunks(1500).enumerate().map(|(i, window)| {
            let from = i as f64 * 15.0;
            let until = (from + 15.0).min(duration);
            let tempos = tempo_candidates(window);
            let independent = preferred_tempo(&tempos);
            let consistent = global.and_then(|reference| tempos.iter()
                .filter(|tempo| (tempo.bpm / reference.bpm - 1.0).abs() < 0.06)
                .max_by(|a,b| a.correlation.total_cmp(&b.correlation)))
                .filter(|tempo| independent.is_none_or(|other| tempo.correlation >= 0.65 * other.correlation));
            let local = consistent.or(independent);
            json!({"startSeconds":rounded(from), "endSeconds":rounded(until),
                "pulseBpm":local.map(|tempo|tempo.bpm),
                "periodicity":local.map(|tempo|tempo.correlation),
                "independentPulseBpm":independent.map(|tempo|tempo.bpm),
                "onsetCount":self.onsets.iter().filter(|onset| onset.time_seconds >= from && onset.time_seconds < until).count()})
        }).collect();
        json!({"durationSeconds":rounded(duration), "analysisSampleRate":SAMPLE_RATE,
            "onsetCount":self.onsets.len(), "preferredPulseBpm":preferred_tempo(&self.tempos).map(|tempo|tempo.bpm),
            "tempoCandidates":self.tempos, "windows":windows,
            "interpretation":"Pulse estimates from spectral-flux autocorrelation and periodicity. Local windows prefer a well-supported pulse consistent with the global tempo; independentPulseBpm shows the independently preferred alternative. Half/double tempo and meter/downbeat ambiguity remain; pulsePhaseSeconds is the phase of the periodic pulse, not a confirmed downbeat. Times are relative to the original recording."})
    }

    pub fn onsets_in(&self, start: f64, end: f64) -> Vec<Onset> {
        self.onsets
            .iter()
            .copied()
            .filter(|onset| onset.time_seconds >= start && onset.time_seconds < end)
            .collect()
    }

    fn pulse_grid(&self, start: f64, end: f64) -> Value {
        let Some(tempo) = preferred_tempo(&self.tempos) else {
            return Value::Null;
        };
        let interval = 60.0 / tempo.bpm;
        let mut pulse = tempo.pulse_phase_seconds
            + ((start - tempo.pulse_phase_seconds) / interval).ceil() * interval;
        let mut positions = Vec::new();
        while pulse < end {
            positions.push(rounded(pulse));
            pulse += interval;
        }
        json!({"bpm":tempo.bpm,"approximatePulseSeconds":positions,"interpretation":"Absolute predicted pulse positions from global periodicity, not confirmed bar downbeats."})
    }
}

#[derive(Clone, Deserialize, Serialize)]
struct PitchFrame {
    time: f64,
    #[serde(
        serialize_with = "serialize_salience",
        deserialize_with = "deserialize_salience"
    )]
    salience: [f32; PITCH_COUNT],
}

fn serialize_salience<S: Serializer>(
    values: &[f32; PITCH_COUNT],
    serializer: S,
) -> Result<S::Ok, S::Error> {
    values.as_slice().serialize(serializer)
}

fn deserialize_salience<'de, D: Deserializer<'de>>(
    deserializer: D,
) -> Result<[f32; PITCH_COUNT], D::Error> {
    Vec::<f32>::deserialize(deserializer)?
        .try_into()
        .map_err(|_| serde::de::Error::custom("invalid pitch frame size"))
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct NoteCandidate {
    midi: u8,
    start_seconds: f64,
    end_seconds: f64,
    relative_strength: f64,
}

#[derive(Deserialize, Serialize)]
pub struct SegmentAnalysis {
    pub start: f64,
    pub end: f64,
    pub onsets: Vec<Onset>,
    pulse_grid: Value,
    frames: Vec<PitchFrame>,
    notes: Vec<NoteCandidate>,
    peak: f32,
}

fn midi_frequency(midi: u8) -> f32 {
    440.0 * 2.0_f32.powf((midi as f32 - 69.0) / 12.0)
}

fn interpolate(magnitudes: &[f32], bin: f32) -> f32 {
    let index = bin.floor() as usize;
    if index + 1 >= magnitudes.len() {
        return 0.0;
    }
    magnitudes[index] * (1.0 - bin.fract()) + magnitudes[index + 1] * bin.fract()
}

fn harmonic_magnitude(low: &[f32], high: &[f32], frequency: f32) -> f32 {
    let magnitudes = if frequency < 300.0 { low } else { high };
    let bin = frequency * ((magnitudes.len() - 1) * 2) as f32 / SAMPLE_RATE as f32;
    // Allow small tuning deviations without rounding a fundamental to the next
    // semitone. The larger bass window separates the low piano pitches.
    [0.995, 1.0, 1.005]
        .iter()
        .map(|factor| interpolate(magnitudes, bin * factor))
        .fold(0.0, f32::max)
}

fn pitch_salience(low: &[f32], high: &[f32]) -> [f32; PITCH_COUNT] {
    let mut salience = [0.0; PITCH_COUNT];
    for (index, value) in salience.iter_mut().enumerate() {
        let frequency = midi_frequency(MIN_MIDI + index as u8);
        let base = harmonic_magnitude(low, high, frequency);
        let harmonics: f32 = (2..=6)
            .map(|harmonic| {
                let magnitude = harmonic_magnitude(low, high, frequency * harmonic as f32);
                magnitude / harmonic as f32
            })
            .sum();
        // A fundamental plus attenuated harmonic evidence. This is a ranking,
        // so a partial of another instrument can still be a false candidate.
        *value = base + 0.45 * harmonics;
    }
    salience
}

fn strongest(salience: &[f32; PITCH_COUNT], floor: f32, limit: usize) -> Vec<(usize, f32)> {
    let peak = salience.iter().copied().fold(0.0, f32::max);
    if peak < floor || peak <= 1e-6 {
        return Vec::new();
    }
    let mut ranks: Vec<_> = salience
        .iter()
        .copied()
        .enumerate()
        .filter(|&(index, value)| {
            value >= floor.max(0.25 * peak)
                && (index == 0 || value >= salience[index - 1])
                && (index + 1 == PITCH_COUNT || value >= salience[index + 1])
        })
        .collect();
    ranks.sort_by(|a, b| b.1.total_cmp(&a.1));
    ranks.truncate(limit);
    ranks.iter_mut().for_each(|(_, strength)| *strength /= peak);
    ranks
}

pub fn analyze_segment(
    samples: &[f32],
    rhythm: &RhythmAnalysis,
    range: Range<usize>,
) -> SegmentAnalysis {
    let mut low = Spectrum::new(16_384, 8192);
    let mut high = Spectrum::new(8192, 3072);
    let mut frames = Vec::new();
    let mut peak = 0.0_f32;
    for center in (range.start..range.end).step_by(PITCH_HOP) {
        let salience = pitch_salience(low.frame(samples, center), high.frame(samples, center));
        peak = peak.max(salience.iter().copied().fold(0.0, f32::max));
        frames.push(PitchFrame {
            time: center as f64 / SAMPLE_RATE as f64,
            salience,
        });
    }
    let start = range.start as f64 / SAMPLE_RATE as f64;
    let end = range.end as f64 / SAMPLE_RATE as f64;
    let onsets = rhythm.onsets_in(start, end);
    let pulse_grid = rhythm.pulse_grid(start, end);
    let notes = note_candidates(&frames, peak * 0.045, end);
    SegmentAnalysis {
        start,
        end,
        onsets,
        pulse_grid,
        frames,
        notes,
        peak,
    }
}

fn note_candidates(frames: &[PitchFrame], floor: f32, end: f64) -> Vec<NoteCandidate> {
    let mut active: [Option<(f64, f64, usize)>; PITCH_COUNT] = [None; PITCH_COUNT];
    let mut result = Vec::new();
    let final_frame = PitchFrame {
        time: end,
        salience: [0.0; PITCH_COUNT],
    };
    for frame in frames.iter().chain(std::iter::once(&final_frame)) {
        let mut present = [0.0; PITCH_COUNT];
        for (index, strength) in strongest(&frame.salience, floor, 8) {
            present[index] = strength;
        }
        for (index, &strength) in present.iter().enumerate() {
            if strength > 0.0 {
                let entry = active[index].get_or_insert((frame.time, 0.0, 0));
                entry.1 += strength as f64;
                entry.2 += 1;
            } else if let Some((start, sum, count)) = active[index].take() {
                if count >= 2 && frame.time - start >= 0.055 {
                    result.push(NoteCandidate {
                        midi: MIN_MIDI + index as u8,
                        start_seconds: rounded(start),
                        end_seconds: rounded(frame.time),
                        relative_strength: rounded(sum / count as f64),
                    });
                }
            }
        }
    }
    result.sort_by(|a, b| {
        a.start_seconds
            .total_cmp(&b.start_seconds)
            .then(a.midi.cmp(&b.midi))
    });
    result
}

impl SegmentAnalysis {
    fn nearest_frame(&self, time: f64) -> Option<&PitchFrame> {
        let index = ((time - self.start) * SAMPLE_RATE as f64 / PITCH_HOP as f64)
            .round()
            .max(0.0) as usize;
        self.frames
            .get(index.min(self.frames.len().saturating_sub(1)))
    }

    pub fn relative_pitch(&self, pitch: u8, time: f64) -> f64 {
        if !(MIN_MIDI..=108).contains(&pitch) {
            return 0.0;
        }
        let Some(frame) = self.nearest_frame(time) else {
            return 0.0;
        };
        let max = frame.salience.iter().copied().fold(0.0, f32::max);
        if max < self.peak * 0.045 || max <= 1e-6 {
            return 0.0;
        }
        frame.salience[(pitch - MIN_MIDI) as usize] as f64 / max as f64
    }

    pub fn chroma(&self, time: f64) -> [f64; 12] {
        let mut chroma = [0.0; 12];
        if let Some(frame) = self.nearest_frame(time) {
            for (pitch, _) in strongest(&frame.salience, self.peak * 0.045, 8) {
                chroma[(pitch + MIN_MIDI as usize) % 12] += frame.salience[pitch] as f64;
            }
        }
        chroma
    }

    pub fn evidence(&self) -> Value {
        let attacks: Vec<_> = self
            .onsets
            .iter()
            .map(|onset| {
                let frame = self.nearest_frame((onset.time_seconds + 0.06).min(self.end));
                let pitches = frame
                    .map(|item| {
                        strongest(&item.salience, self.peak * 0.045, 6)
                            .into_iter()
                            .map(|(pitch, strength)| {
                                json!([pitch + MIN_MIDI as usize, rounded(strength as f64)])
                            })
                            .collect::<Vec<_>>()
                    })
                    .unwrap_or_default();
                json!([rounded(onset.time_seconds), onset.strength, pitches])
            })
            .collect();
        let mut chroma = [0.0; 12];
        for frame in &self.frames {
            for (pitch, value) in frame.salience.iter().enumerate() {
                chroma[(pitch + MIN_MIDI as usize) % 12] += *value as f64;
            }
        }
        let sum = chroma.iter().sum::<f64>().max(1e-9);
        let chroma: Vec<_> = chroma.iter().map(|value| rounded(value / sum)).collect();
        json!({"startSeconds":rounded(self.start),"endSeconds":rounded(self.end), "pitchFrameSeconds":0.04, "pulseGrid": self.pulse_grid,
            "onsetFields":["absoluteSeconds","relativeOnsetStrength","[[midi, relativePitchStrength]]"],
            "onsets":attacks,
            "noteCandidates":self.notes.iter().take(400).collect::<Vec<_>>(), "noteCandidateCount":self.notes.len(),
            "pitchClassOrder":["C","C#","D","D#","E","F","F#","G","G#","A","A#","B"],"chroma":chroma,
            "interpretation":"FFT harmonic-salience candidates from the mixed signal, with absolute recording times. Relative strengths rank acoustic evidence, not probabilities. Sustain estimates can merge repeated notes, and overtones or other instruments may appear as candidate pitches. If truncated, inspect a shorter interval."})
    }

    pub fn pitchgram(&self) -> Result<Vec<u8>, String> {
        let margin = 29;
        let width = margin + self.frames.len() * 2;
        let height = PITCH_COUNT * 4 + 17;
        let mut rgb = vec![16_u8; width * height * 3];
        for (column, frame) in self.frames.iter().enumerate() {
            for (index, &strength) in frame.salience.iter().enumerate() {
                let intensity = (strength / self.peak.max(1e-6)).clamp(0.0, 1.0).sqrt();
                let y = (PITCH_COUNT - 1 - index) * 4;
                for dy in 0..4 {
                    for dx in 0..2 {
                        let grid = if (index + MIN_MIDI as usize) % 12 == 0 && dy == 3 {
                            24.0
                        } else {
                            0.0
                        };
                        let time_grid = if column % 25 == 0 && dx == 0 {
                            20.0
                        } else {
                            0.0
                        };
                        let color = [
                            (15.0 + 220.0 * intensity.powi(3) + grid) as u8,
                            (20.0 + 190.0 * intensity + grid + time_grid).min(255.0) as u8,
                            (26.0 + 120.0 * intensity + grid + time_grid) as u8,
                        ];
                        paint(
                            &mut rgb,
                            width,
                            height,
                            margin + 2 * column + dx,
                            y + dy,
                            color,
                        );
                    }
                }
            }
        }
        for midi in (24..=108).step_by(12) {
            digits(
                &mut rgb,
                width,
                height,
                2,
                (108 - midi) * 4,
                &midi.to_string(),
            );
        }
        for column in (0..self.frames.len()).step_by(50) {
            let seconds = (self.start + column as f64 * 0.04).round() as usize;
            digits(
                &mut rgb,
                width,
                height,
                margin + 2 * column,
                PITCH_COUNT * 4 + 4,
                &seconds.to_string(),
            );
        }
        let mut bytes = Vec::new();
        {
            let mut encoder = png::Encoder::new(&mut bytes, width as u32, height as u32);
            encoder.set_color(png::ColorType::Rgb);
            encoder.set_depth(png::BitDepth::Eight);
            let mut writer = encoder.write_header().map_err(|error| error.to_string())?;
            writer
                .write_image_data(&rgb)
                .map_err(|error| error.to_string())?;
        }
        Ok(bytes)
    }
}

fn paint(rgb: &mut [u8], width: usize, height: usize, x: usize, y: usize, color: [u8; 3]) {
    if x < width && y < height {
        rgb[(y * width + x) * 3..(y * width + x) * 3 + 3].copy_from_slice(&color);
    }
}

fn digits(rgb: &mut [u8], width: usize, height: usize, x: usize, y: usize, text: &str) {
    const FONT: [[u8; 5]; 10] = [
        [7, 5, 5, 5, 7],
        [2, 6, 2, 2, 7],
        [7, 1, 7, 4, 7],
        [7, 1, 7, 1, 7],
        [5, 5, 7, 1, 1],
        [7, 4, 7, 1, 7],
        [7, 4, 7, 5, 7],
        [7, 1, 1, 2, 2],
        [7, 5, 7, 5, 7],
        [7, 5, 7, 1, 7],
    ];
    for (index, digit) in text.bytes().enumerate() {
        if !digit.is_ascii_digit() {
            continue;
        }
        for (row, mask) in FONT[(digit - b'0') as usize].iter().enumerate() {
            for col in 0..3 {
                if *mask & (1 << (2 - col)) != 0 {
                    for dy in 0..2 {
                        for dx in 0..2 {
                            paint(
                                rgb,
                                width,
                                height,
                                x + 8 * index + col * 2 + dx,
                                y + row * 2 + dy,
                                [210, 215, 220],
                            );
                        }
                    }
                }
            }
        }
    }
}
