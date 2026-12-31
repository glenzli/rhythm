use crate::audio_pcm::{decode_file, Audio};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{io::Write, path::Path};

const MAX_BYTES: usize = 32 * 1024 * 1024;
const MAX_DATA_URL_BYTES: usize = 46 * 1024 * 1024;
// Twenty saved materials and one transient recording that starts a voice turn.
const MAX_ATTACHMENTS: usize = 21;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioAttachment {
    #[serde(default)]
    pub id: String,
    pub name: String,
    pub mime: String,
    pub size: usize,
    pub data_url: String,
    #[serde(default)]
    pub selected: bool,
}

pub struct PreparedAudio {
    pub encoded_bytes: u64,
    pub files: Vec<PreparedFile>,
}

pub struct PreparedFile {
    pub id: String,
    pub name: String,
    pub mime: String,
    pub fingerprint: String,
    extension: Option<&'static str>,
    size: usize,
    data_url: String,
    selected: bool,
}

impl PreparedFile {
    pub fn metadata(&self, index: usize) -> Value {
        let usable = self.extension.is_some()
            && self.size > 0
            && self
                .data_url
                .split_once(',')
                .is_some_and(|(_, payload)| payload.len() == self.size.div_ceil(3) * 4);
        json!({"materialId":self.id,"name":self.name,"mime":self.mime,"size":self.size,
            "audioIndex":index,"selected":self.selected,"sourceFingerprint":self.fingerprint,
            "analysisAvailable":usable,"delivery":"onDemandSegments"})
    }

    fn bytes(&self) -> Result<Vec<u8>, String> {
        if self.size == 0 {
            return Err(format!("音频 {} 为空", self.name));
        }
        let payload = self.data_url.split_once(',').ok_or("Invalid audio data")?.1;
        let bytes = STANDARD
            .decode(payload)
            .map_err(|_| format!("无法读取音频 {}", self.name))?;
        if bytes.len() != self.size {
            return Err(format!("音频 {} 的数据大小与文件记录不符", self.name));
        }
        Ok(bytes)
    }

    pub fn decode(&self) -> Result<Audio, String> {
        let extension = self.extension.ok_or_else(|| {
            format!(
                "{} 的音频格式暂不支持，请使用 MP3、WAV、M4A、FLAC、AIFF、WebM 或 Ogg 音频",
                self.name
            )
        })?;
        let mut pending = tempfile::Builder::new()
            .prefix("rhythm-audio-")
            .suffix(&format!(".{extension}"))
            .tempfile()
            .map_err(|error| format!("无法暂存音频 {}：{error}", self.name))?;
        pending
            .write_all(&self.bytes()?)
            .map_err(|error| format!("无法暂存音频 {}：{error}", self.name))?;
        decode_file(pending.path())
    }

    pub fn fallback_audio(&self) -> Option<String> {
        if !matches!(
            self.mime.as_str(),
            "audio/mpeg" | "audio/wav" | "audio/mp4" | "audio/webm" | "audio/ogg"
        ) {
            return None;
        }
        self.bytes().ok()?;
        let (_, payload) = self.data_url.split_once(',')?;
        Some(format!("data:{};base64,{}", self.mime, payload))
    }
}

fn audio_format(name: &str, mime: &str, data_mime: &str) -> Option<(&'static str, &'static str)> {
    let extension = Path::new(name)
        .extension()
        .and_then(|extension| extension.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    let format = match extension.as_str() {
        "mp3" | "mpga" => Some(("mp3", "audio/mpeg")),
        "wav" | "wave" => Some(("wav", "audio/wav")),
        "m4a" => Some(("m4a", "audio/mp4")),
        "aac" => Some(("aac", "audio/aac")),
        "flac" => Some(("flac", "audio/flac")),
        "aif" | "aiff" | "aifc" => Some(("aiff", "audio/aiff")),
        "webm" => Some(("webm", "audio/webm")),
        "ogg" | "oga" | "opus" => Some(("ogg", "audio/ogg")),
        _ => None,
    };
    format.or_else(|| {
        [mime, data_mime].into_iter().find_map(|value| {
            let mime = value
                .split(';')
                .next()
                .unwrap_or_default()
                .trim()
                .to_ascii_lowercase();
            match mime.as_str() {
                "audio/mpeg" | "audio/mp3" | "audio/x-mpeg" => Some(("mp3", "audio/mpeg")),
                "audio/wav" | "audio/x-wav" | "audio/wave" | "audio/vnd.wave" => {
                    Some(("wav", "audio/wav"))
                }
                "audio/mp4" | "audio/m4a" | "audio/x-m4a" => Some(("m4a", "audio/mp4")),
                "audio/aac" => Some(("aac", "audio/aac")),
                "audio/flac" | "audio/x-flac" => Some(("flac", "audio/flac")),
                "audio/aiff" | "audio/x-aiff" => Some(("aiff", "audio/aiff")),
                "audio/webm" | "video/webm" => Some(("webm", "audio/webm")),
                "audio/ogg" | "application/ogg" | "audio/opus" => Some(("ogg", "audio/ogg")),
                _ => None,
            }
        })
    })
}

pub fn prepare_audio(attachments: &[AudioAttachment]) -> Result<PreparedAudio, String> {
    if attachments.len() > MAX_ATTACHMENTS {
        return Err("音频附件数量超出项目素材上限".into());
    }
    let mut prepared = PreparedAudio {
        encoded_bytes: 0,
        files: Vec::new(),
    };
    for (index, attachment) in attachments.iter().enumerate() {
        if attachment.size > MAX_BYTES || attachment.data_url.len() > MAX_DATA_URL_BYTES {
            return Err(format!("音频 {} 超过项目素材大小上限", attachment.name));
        }
        let (header, payload) = attachment
            .data_url
            .split_once(',')
            .ok_or_else(|| format!("音频 {} 的数据无效", attachment.name))?;
        let data_mime = header
            .strip_prefix("data:")
            .and_then(|value| value.strip_suffix(";base64"))
            .ok_or_else(|| format!("音频 {} 的数据格式无效", attachment.name))?;
        let format = audio_format(&attachment.name, &attachment.mime, data_mime);
        let extension = format.map(|(extension, _)| extension);
        let mime = format.map(|(_, mime)| mime).unwrap_or(data_mime);
        // The project stores canonical base64. Hash the source and decoding format
        // independently of its filename, project, selection and conversation.
        let mut hash = Sha256::new();
        hash.update(mime.as_bytes());
        hash.update([0]);
        hash.update(payload.as_bytes());
        prepared.files.push(PreparedFile {
            id: if attachment.id.is_empty() {
                format!("audio-{}", index + 1)
            } else {
                attachment.id.clone()
            },
            name: attachment.name.clone(),
            mime: mime.into(),
            fingerprint: format!("{:x}", hash.finalize()),
            extension,
            size: attachment.size,
            data_url: attachment.data_url.clone(),
            selected: attachment.selected,
        });
        prepared.encoded_bytes = prepared.encoded_bytes.max(attachment.data_url.len() as u64);
    }
    Ok(prepared)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn catalogs_audio_lazily_and_fingerprints_the_source() {
        let bytes = b"ID3 audio fixture";
        let attachment = AudioAttachment {
            id: "demo".into(),
            name: "../demo.MP3".into(),
            mime: "application/octet-stream".into(),
            size: bytes.len(),
            data_url: format!(
                "data:application/octet-stream;base64,{}",
                STANDARD.encode(bytes)
            ),
            selected: false,
        };
        let prepared = prepare_audio(&[attachment]).unwrap();
        let file = &prepared.files[0];
        assert_eq!(file.bytes().unwrap(), bytes);
        assert_eq!(file.metadata(1)["mime"], "audio/mpeg");
        assert_eq!(file.metadata(1)["materialId"], "demo");
        assert_eq!(file.metadata(1)["selected"], false);
        assert_eq!(file.fingerprint.len(), 64);
    }

    #[test]
    fn unsupported_material_does_not_block_score_only_edits() {
        let mut attachment = AudioAttachment {
            id: "unknown".into(),
            name: "demo.raw".into(),
            mime: "audio/x-raw".into(),
            size: 3,
            data_url: "data:audio/x-raw;base64,YWJj".into(),
            selected: false,
        };
        let audio = prepare_audio(std::slice::from_ref(&attachment)).unwrap();
        assert!(audio.files[0].decode().is_err());
        assert_eq!(audio.files[0].metadata(1)["analysisAvailable"], false);
        attachment.name = "demo.mp3".into();
        attachment.mime = "audio/mpeg".into();
        attachment.size = 2;
        assert!(prepare_audio(&[attachment]).unwrap().files[0]
            .bytes()
            .is_err());
    }
}
