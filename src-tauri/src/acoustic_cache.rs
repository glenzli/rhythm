use crate::audio_analysis::{RhythmAnalysis, SegmentAnalysis};
use crate::audio_pcm::{Audio, SAMPLE_RATE};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    fs,
    io::BufWriter,
    ops::Range,
    path::{Path, PathBuf},
};

// Bump this directory version whenever the PCM or acoustic algorithms change.
const VERSION: &str = "v1";

#[derive(Deserialize, Serialize)]
pub struct CachedRhythm {
    pub sample_count: usize,
    pub analysis: RhythmAnalysis,
    pub overview: Value,
}

impl CachedRhythm {
    pub fn new(audio: &Audio, analysis: RhythmAnalysis) -> Self {
        let mut overview = analysis.overview(audio.duration());
        overview["originalSampleRate"] =
            json!((audio.source_rate > 0).then_some(audio.source_rate));
        overview["originalChannels"] =
            json!((audio.source_channels > 0).then_some(audio.source_channels));
        Self {
            sample_count: audio.samples.len(),
            analysis,
            overview,
        }
    }
}

pub struct AcousticCache {
    directory: PathBuf,
}

impl AcousticCache {
    pub fn new(root: &Path, fingerprint: &str) -> Self {
        Self {
            directory: root.join(VERSION).join(fingerprint),
        }
    }

    fn read<T: DeserializeOwned>(&self, name: &str) -> Option<T> {
        let file = fs::File::open(self.directory.join(name)).ok()?;
        serde_json::from_reader(std::io::BufReader::new(file)).ok()
    }

    fn write(&self, name: &str, value: &impl Serialize) -> bool {
        let result = (|| -> Result<(), Box<dyn std::error::Error>> {
            fs::create_dir_all(&self.directory)?;
            let pending = tempfile::NamedTempFile::new_in(&self.directory)?;
            {
                let mut writer = BufWriter::new(pending.as_file());
                serde_json::to_writer(&mut writer, value)?;
                std::io::Write::flush(&mut writer)?;
            }
            pending.as_file().sync_all()?;
            pending.persist(self.directory.join(name))?;
            Ok(())
        })();
        if let Err(error) = result {
            eprintln!("Rhythm acoustic cache write failed: {error}");
            return false;
        }
        true
    }

    pub fn rhythm(&self) -> Option<CachedRhythm> {
        self.read::<CachedRhythm>("rhythm.json")
            .filter(|entry| entry.sample_count > 0)
    }

    pub fn save_rhythm(&self, value: &CachedRhythm) -> bool {
        self.write("rhythm.json", value)
    }

    fn segment_name(range: &Range<usize>) -> String {
        format!("segment-{}-{}.json", range.start, range.end)
    }

    pub fn segment(&self, range: &Range<usize>) -> Option<SegmentAnalysis> {
        self.read::<SegmentAnalysis>(&Self::segment_name(range))
            .filter(|entry| {
                (entry.start * SAMPLE_RATE as f64).round() as usize == range.start
                    && (entry.end * SAMPLE_RATE as f64).round() as usize == range.end
            })
    }

    pub fn save_segment(&self, range: &Range<usize>, value: &SegmentAnalysis) -> bool {
        self.write(&Self::segment_name(range), value)
    }

    pub fn inventory(&self) -> Value {
        let mut ranges: Vec<(usize, usize)> = fs::read_dir(&self.directory)
            .into_iter()
            .flatten()
            .filter_map(Result::ok)
            .filter_map(|entry| {
                let name = entry.file_name();
                let (start, end) = name
                    .to_str()?
                    .strip_prefix("segment-")?
                    .strip_suffix(".json")?
                    .split_once('-')?;
                Some((start.parse().ok()?, end.parse().ok()?))
            })
            .collect();
        ranges.sort_unstable();
        let count = ranges.len();
        let intervals: Vec<_> = ranges
            .into_iter()
            .take(256)
            .map(|(start, end)| {
                [
                    start as f64 / SAMPLE_RATE as f64,
                    end as f64 / SAMPLE_RATE as f64,
                ]
            })
            .collect();
        json!({"overviewCached":self.directory.join("rhythm.json").is_file(),
            "segmentCount":count,"segmentsSeconds":intervals})
    }
}
