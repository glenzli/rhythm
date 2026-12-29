use super::*;

fn score() -> Value {
    json!({"title":"Fixture", "bpm":120, "meter":"3/4", "key":"C", "composer":"", "tracks":[
        {"id":"right", "name":"Piano", "instrument":"piano", "muted":false, "measures":[[],[],[],[]]},
        {"id":"left", "name":"Guitar", "instrument":"guitar", "muted":false, "measures":[[],[],[],[]]},
        {"id":"muted", "name":"Muted", "instrument":"drums", "muted":true, "measures":[[],[],[],[]]}
    ]})
}

fn request(path: &Path, reference: Option<Value>) -> Vec<u8> {
    let mut value = json!({"schema":WAVE_REQUEST, "request_id":"c57c61bb-bc0b-4de0-9b2c-41654bf2a338",
        "title":"Scene 2", "brief":"Use the new take.", "start_ms":2300, "end_ms":2400});
    if let Some(reference) = reference {
        value["reference"] = reference;
    }
    let bytes = serde_json::to_vec_pretty(&value).unwrap();
    fs::write(path, &bytes).unwrap();
    bytes
}

fn complete(export: &mut PendingExport, level: u8) -> Vec<u8> {
    let pcm = vec![level; (export.manifest.frames * FRAME_BYTES) as usize];
    let header = wav_header(export.manifest.frames);
    for index in 0..export.manifest.tracks.len() {
        export.append(index, 0, &header).unwrap();
        export.append(index, header.len() as u64, &pcm).unwrap();
    }
    [header.as_slice(), pcm.as_slice()].concat()
}

fn read_json(path: &Path) -> Value {
    serde_json::from_slice(&fs::read(path).unwrap()).unwrap()
}

#[test]
fn exports_only_unmuted_solo_stems_and_keeps_mixer_in_the_snapshot() {
    let dir = tempfile::tempdir().unwrap();
    let mut mixed = score();
    mixed["tracks"][0]["solo"] = true.into();
    mixed["tracks"][0]["pan"] = (-100).into();
    mixed["tracks"][0]["volume"] = 44.into();
    mixed["tracks"][2]["solo"] = true.into();
    let mut export = PendingExport::new(
        &Launch::Standalone,
        Some(dir.path().to_str().unwrap().into()),
        mixed.clone(),
        0,
        4,
    )
    .unwrap();
    assert_eq!(export.manifest.tracks.len(), 1);
    assert_eq!(export.manifest.tracks[0].id, "right");
    complete(&mut export, 3);
    let manifest = PathBuf::from(export.publish().unwrap());
    assert_eq!(
        read_json(&manifest.with_file_name(SCORE_FILE))["score"],
        mixed
    );
}

#[test]
fn mixdown_writes_in_order_and_publishes_atomically() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("score.wav");
    fs::write(&path, b"previous").unwrap();
    let mut export = PendingMixExport::new(&path, 2).unwrap();
    assert!(export.append(4, &[0; 4]).is_err());
    assert!(export.append(0, &[0; 3]).is_err());
    export.append(0, &[1, 2, 3, 4]).unwrap();
    assert!(export.publish().is_err());
    assert_eq!(fs::read(&path).unwrap(), b"previous");

    let mut export = PendingMixExport::new(&path, 2).unwrap();
    export.append(0, &[1, 2, 3, 4]).unwrap();
    export.append(4, &[5, 6, 7, 8]).unwrap();
    export.publish().unwrap();
    assert_eq!(
        fs::read(&path).unwrap(),
        [wav_header(2).as_slice(), &[1, 2, 3, 4, 5, 6, 7, 8]].concat()
    );
}

#[test]
fn publishes_only_complete_takes_and_keeps_previous_versions() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("request.json");
    let bytes = request(&path, None);
    let launch = Launch::from_args(&["--wave-request".into(), path.into_os_string()]);
    assert!(launch.is_task());
    let latest = dir.path().join("latest.json");
    let mut first = PendingExport::new(&launch, None, score(), 1, 2).unwrap();
    assert!(first
        .append(1, 0, &wav_header(first.manifest.frames))
        .is_err());
    assert!(!latest.exists());
    let wav = complete(&mut first, 1);
    let first_path = PathBuf::from(first.publish().unwrap());
    let first_manifest = read_json(&first_path);
    assert_eq!(first_manifest["schema"], "rhythm.wave-audio/1");
    assert_eq!(first_manifest["request_sha256"], hash(&bytes));
    assert_eq!(
        first_manifest["request_id"],
        "c57c61bb-bc0b-4de0-9b2c-41654bf2a338"
    );
    assert_eq!(first_manifest["frames"], 4800);
    assert_eq!(first_manifest["tracks"][0]["id"], "right");
    assert_eq!(first_manifest["tracks"][0]["sha256"], hash(&wav));
    assert_eq!(first_manifest["tracks"][1]["file"], "track-02.wav");
    assert_eq!(first_manifest["tracks"].as_array().unwrap().len(), 2);
    assert_eq!(first_manifest["source"]["first_bar"], 1);
    assert_eq!(first_manifest["source"]["meter_numerator"], 3);
    let snapshot = first_path.with_file_name(SCORE_FILE);
    assert_eq!(
        first_manifest["source"]["score_sha256"],
        hash(&fs::read(&snapshot).unwrap())
    );
    assert_eq!(
        read_json(&snapshot),
        json!({"version":1,"score":score(),"materials":[]})
    );
    let saved_pointer = read_json(&latest);

    let incomplete = PendingExport::new(&launch, None, score(), 0, 1).unwrap();
    assert!(incomplete.publish().is_err());
    assert_eq!(saved_pointer, read_json(&latest));

    let mut second = PendingExport::new(&launch, None, score(), 2, 1).unwrap();
    complete(&mut second, 2);
    let second_path = PathBuf::from(second.publish().unwrap());
    let second_pointer = read_json(&latest);
    assert_ne!(first_path, second_path);
    assert_ne!(saved_pointer, second_pointer);
    assert_eq!(
        fs::canonicalize(dir.path())
            .unwrap()
            .join(second_pointer["manifest"].as_str().unwrap()),
        second_path
    );
    assert_eq!(first_manifest, read_json(&first_path));

    let mut stale = PendingExport::new(&launch, None, score(), 2, 1).unwrap();
    complete(&mut stale, 3);
    let changed = [bytes.as_slice(), b"\n"].concat();
    fs::write(dir.path().join("request.json"), changed).unwrap();
    assert_eq!(stale.publish().unwrap_err(), CHANGED);
    assert_eq!(second_pointer, read_json(&latest));
    assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 4);
}

#[test]
fn standalone_uses_the_selected_measure_length() {
    let dir = tempfile::tempdir().unwrap();
    let mut export = PendingExport::new(
        &Launch::Standalone,
        Some(dir.path().display().to_string()),
        score(),
        1,
        2,
    )
    .unwrap();
    assert_eq!(export.manifest.frames, 144_000);
    complete(&mut export, 0);
    let path = PathBuf::from(export.publish().unwrap());
    let manifest = read_json(&path);
    assert!(manifest["request_id"].is_null() && manifest["request_sha256"].is_null());
    assert!(!dir.path().join("latest.json").exists());
    let mut odd_tempo = score();
    odd_tempo["bpm"] = json!(92);
    let export = PendingExport::new(
        &Launch::Standalone,
        Some(dir.path().display().to_string()),
        odd_tempo,
        0,
        1,
    )
    .unwrap();
    assert_eq!(export.manifest.frames, 1957 * FRAMES_PER_MS);
}

#[test]
fn standalone_uses_tempo_marks_inside_the_score_span() {
    let dir = tempfile::tempdir().unwrap();
    let mut score = score();
    score["tempoChanges"] = json!([{"tick":1440,"bpm":60},{"tick":2160,"bpm":120}]);
    let export = PendingExport::new(
        &Launch::Standalone,
        Some(dir.path().display().to_string()),
        score,
        1,
        1,
    )
    .unwrap();
    assert_eq!(export.manifest.frames, 108_000);
    assert_eq!(export.manifest.source.tempo_bpm, 60);
}

#[test]
fn isolates_invalid_launches_and_checks_reference_format() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("request.json");
    let args = ["--wave-request".into(), path.clone().into_os_string()];
    request(
        &path,
        Some(json!({"file":"../other.wav", "sha256":"a".repeat(64),
        "sample_rate_hz":48000, "channels":2, "frames":4800})),
    );
    assert!(matches!(Launch::from_args(&args), Launch::Invalid(_)));
    assert!(Launch::from_args(&["--wave-request".into()]).is_task());
    assert!(!Launch::from_args(&["--project".into(), "score.rhythm".into()]).is_task());

    let mut wav = [wav_header(4800).as_slice(), &vec![0; 4800 * 4]].concat();
    wav.splice(36..36, *b"JUNK\x03\0\0\0abc\0");
    let len = wav.len() as u32 - 8;
    wav[4..8].copy_from_slice(&len.to_le_bytes());
    assert!(valid_reference_wav(&wav, 4800));
    assert!(!valid_reference_wav(&wav, 4801));
    wav[22] = 1;
    assert!(!valid_reference_wav(&wav, 4800));
}
