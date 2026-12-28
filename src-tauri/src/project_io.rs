use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Serialize;
use std::{
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    time::UNIX_EPOCH,
};
use tauri::ipc::{InvokeBody, Request};

const MAX_DOCUMENT: u64 = 200 * 1024 * 1024;
const MAX_MIDI_BYTES: u64 = 8 * 1024 * 1024;
const CHANGED: &str = "原项目文件已在外部更改或移动，请另存为项目文件";

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectFile {
    path: String,
    revision: String,
}

#[derive(Serialize)]
pub struct OpenedDocument {
    file: ProjectFile,
    content: String,
}

fn revision(metadata: &fs::Metadata) -> Result<String, String> {
    let modified = metadata
        .modified()
        .map_err(|e| e.to_string())?
        .duration_since(UNIX_EPOCH)
        .map_err(|e| e.to_string())?;
    Ok(format!("{}:{}", metadata.len(), modified.as_nanos()))
}

fn file_revision(path: &Path) -> Result<String, String> {
    revision(&fs::metadata(path).map_err(|e| e.to_string())?)
}

fn project_file(path: PathBuf, revision: String) -> Result<ProjectFile, String> {
    Ok(ProjectFile {
        path: path
            .into_os_string()
            .into_string()
            .map_err(|_| "项目路径包含无法表示的字符")?,
        revision,
    })
}

fn read_document(path: &Path) -> Result<OpenedDocument, String> {
    let path = fs::canonicalize(path).map_err(|e| e.to_string())?;
    let extension = path
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    let midi = matches!(extension.as_str(), "mid" | "midi");
    if !midi && !matches!(extension.as_str(), "rhythm" | "json" | "musicxml" | "xml") {
        return Err("请选择 Rhythm、MusicXML 或 MIDI 文件".into());
    }
    let mut file = fs::File::open(&path).map_err(|e| e.to_string())?;
    let metadata = file.metadata().map_err(|e| e.to_string())?;
    let limit = if midi { MAX_MIDI_BYTES } else { MAX_DOCUMENT };
    let oversized = if midi {
        "MIDI 文件过大"
    } else {
        "项目文件过大"
    };
    if metadata.len() > limit {
        return Err(oversized.into());
    }
    let initial_revision = revision(&metadata)?;
    let mut input = (&mut file).take(limit + 1);
    let content = if midi {
        let mut bytes = Vec::with_capacity(metadata.len() as usize);
        input.read_to_end(&mut bytes).map_err(|e| e.to_string())?;
        if bytes.len() as u64 > limit {
            return Err(oversized.into());
        }
        STANDARD.encode(bytes)
    } else {
        let mut text = String::with_capacity(metadata.len() as usize);
        input.read_to_string(&mut text).map_err(|e| e.to_string())?;
        if text.len() as u64 > limit {
            return Err(oversized.into());
        }
        text
    };
    if revision(&file.metadata().map_err(|e| e.to_string())?)? != initial_revision
        || file_revision(&path)? != initial_revision
    {
        return Err("项目文件在读取期间发生变化，请重新打开".into());
    }
    Ok(OpenedDocument {
        file: project_file(path, initial_revision)?,
        content,
    })
}

#[tauri::command]
pub async fn read_project_document(path: String) -> Result<OpenedDocument, String> {
    tauri::async_runtime::spawn_blocking(move || read_document(Path::new(&path)))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn read_launch_project() -> Result<Option<OpenedDocument>, String> {
    let mut arguments = std::env::args_os().skip(1).collect::<Vec<_>>().into_iter();
    while let Some(argument) = arguments.next() {
        if argument == "--project" {
            let path = PathBuf::from(arguments.next().ok_or("缺少要打开的项目路径")?);
            return tauri::async_runtime::spawn_blocking(move || read_document(&path).map(Some))
                .await
                .map_err(|e| e.to_string())?;
        }
    }
    Ok(None)
}

fn check_expected(path: &Path, expected: Option<&str>) -> Result<(), String> {
    if let Some(expected) = expected {
        if file_revision(path).ok().as_deref() != Some(expected) {
            return Err(CHANGED.into());
        }
    }
    Ok(())
}

fn write_file(path: &Path, bytes: &[u8], expected: Option<&str>) -> Result<ProjectFile, String> {
    if bytes.len() as u64 > MAX_DOCUMENT {
        return Err("项目文件过大".into());
    }
    let parent = path.parent().ok_or("文件路径无效")?;
    let name = path.file_name().ok_or("文件路径无效")?;
    let parent = fs::canonicalize(parent).map_err(|e| {
        if expected.is_some() && e.kind() == std::io::ErrorKind::NotFound {
            CHANGED.into()
        } else {
            e.to_string()
        }
    })?;
    let destination = parent.join(name);
    check_expected(&destination, expected)?;
    let mut pending = tempfile::NamedTempFile::new_in(&parent).map_err(|e| e.to_string())?;
    pending.write_all(bytes).map_err(|e| e.to_string())?;
    pending.as_file().sync_all().map_err(|e| e.to_string())?;
    // Check again directly before replacing the file in case another editor saved it.
    check_expected(&destination, expected)?;
    let written = pending.persist(&destination).map_err(|e| e.to_string())?;
    let saved_revision = revision(&written.metadata().map_err(|e| e.to_string())?)?;
    check_expected(&destination, Some(&saved_revision))?;
    project_file(destination, saved_revision)
}

#[tauri::command]
pub async fn write_document(request: Request<'_>) -> Result<ProjectFile, String> {
    // The project body is sent as a single UTF-8/binary buffer, avoiding a JSON
    // number array that would expand every byte of embedded audio.
    let path = request
        .headers()
        .get("x-rhythm-path")
        .and_then(|value| value.to_str().ok())
        .ok_or("缺少保存路径")?;
    let path = String::from_utf8(STANDARD.decode(path).map_err(|_| "保存路径编码无效")?)
        .map_err(|_| "保存路径编码无效")?;
    let expected = request
        .headers()
        .get("x-rhythm-revision")
        .and_then(|value| value.to_str().ok())
        .map(str::to_owned);
    let bytes = match request.body() {
        InvokeBody::Raw(bytes) if bytes.len() as u64 <= MAX_DOCUMENT => bytes.clone(),
        InvokeBody::Raw(_) => return Err("项目文件过大".into()),
        _ => return Err("项目保存需要二进制数据".into()),
    };
    tauri::async_runtime::spawn_blocking(move || {
        write_file(Path::new(&path), &bytes, expected.as_deref())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_binary_midi_without_converting_to_utf8() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("示例.MIDI");
        let bytes =
            b"MThd\x00\x00\x00\x06\x00\x00\x00\x01\x01\xe0MTrk\x00\x00\x00\x04\x00\xff\x2f\x00";
        fs::write(&path, bytes).unwrap();
        let opened = read_document(&path).unwrap();
        assert_eq!(STANDARD.decode(opened.content).unwrap(), bytes);
        assert_eq!(opened.file.revision, file_revision(&path).unwrap());
        assert_eq!(
            opened.file.path,
            path.canonicalize().unwrap().to_str().unwrap()
        );

        fs::OpenOptions::new()
            .write(true)
            .open(&path)
            .unwrap()
            .set_len(MAX_MIDI_BYTES + 1)
            .unwrap();
        assert!(matches!(read_document(&path), Err(detail) if detail == "MIDI 文件过大"));
    }

    #[test]
    fn raw_project_buffer_is_accepted_by_the_native_ipc_handler() {
        use tauri::{
            ipc::CallbackFn,
            test::{get_ipc_response, mock_builder, mock_context, noop_assets, INVOKE_KEY},
            webview::InvokeRequest,
        };
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("测试.rhythm");
        let app = mock_builder()
            .invoke_handler(tauri::generate_handler![write_document])
            .build(mock_context(noop_assets()))
            .unwrap();
        let webview = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
            .build()
            .unwrap();
        let mut headers = tauri::http::HeaderMap::new();
        headers.insert(
            "x-rhythm-path",
            STANDARD.encode(path.to_str().unwrap()).parse().unwrap(),
        );
        let payload = "{\"title\":\"乐谱\"}".as_bytes().to_vec();
        let result: serde_json::Value = get_ipc_response(
            &webview,
            InvokeRequest {
                cmd: "write_document".into(),
                callback: CallbackFn(0),
                error: CallbackFn(1),
                url: "tauri://localhost".parse().unwrap(),
                body: InvokeBody::Raw(payload.clone()),
                headers,
                invoke_key: INVOKE_KEY.into(),
            },
        )
        .unwrap()
        .deserialize()
        .unwrap();
        assert_eq!(fs::read(&path).unwrap(), payload);
        assert!(result["revision"].as_str().is_some());
        assert!(result["path"].as_str().unwrap().ends_with("测试.rhythm"));
    }

    #[test]
    fn remembers_the_path_and_rejects_a_stale_automatic_save() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("测试乐谱.rhythm");
        let first = write_file(&path, b"initial", None).unwrap();
        let opened = read_document(&path).unwrap();
        assert_eq!(opened.file.path, first.path);
        assert_eq!(opened.file.revision, first.revision);
        let saved = write_file(&path, b"incremental edit", Some(&first.revision)).unwrap();
        fs::write(&path, b"external edit with different content").unwrap();
        assert_eq!(
            write_file(&path, b"stale", Some(&saved.revision)).unwrap_err(),
            CHANGED
        );
        assert_eq!(
            fs::read(&path).unwrap(),
            b"external edit with different content"
        );
        assert!(!write_file(
            &directory.path().join("missing.rhythm"),
            b"stale",
            Some(&first.revision)
        )
        .is_ok());
    }
}
