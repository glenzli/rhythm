use crate::codex_audio::{prepare_audio, AudioAttachment};
use crate::{
    codex_music_tools::{self, Workspace},
    score_draft::proposal_schema,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    process::Stdio,
    sync::Mutex,
    time::Duration,
};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    process::{Child, ChildStdin, ChildStdout, Command},
    sync::oneshot,
    time::timeout,
};

const TIMEOUT: Duration = Duration::from_secs(240);
const AUDIO_TIMEOUT: Duration = Duration::from_secs(1800);
const MAX_MESSAGE: u64 = 8 * 1024 * 1024;
const INLINE_SCORE_BYTES: usize = 24 * 1024;
const EXCERPT_BARS: usize = 8;
const INSTRUCTIONS: &str = r#"You are Rhythm's music score co-editor. Reply in the user's language. If it is ambiguous, use scoreContext.interfaceLanguage when present.
Each user turn supplies the authoritative CURRENT editable score (including applied proposals and manual edits), the current selection, available project recordings, and the latest userRequest. This is a continuation of the same composition. Historical scores, private drafts and unaccepted proposals in the thread or restored conversation are context only. Preserve current musical content and user requirements. The latest explicit user instruction takes precedence when requirements change.
When scoreContext.scoreExcerpt is present, score contains the current whole-score metadata and track IDs, and scoreExcerpt contains the current measures for its zero-based startBar and barCount. Read other bars with rhythm_read_draft before making note-specific edits there. The private draft always starts from the complete current score. The excerpt does not constrain which bars a tool can read.
Interpret the user's intent before choosing tools. For ordinary score edits, simplification, arrangement, harmony or style changes, start from the existing score and work on the requested notes, tracks or bars. Selecting a recording makes it available as a reference; it does not request transcription. Inspect the source only when the request needs its acoustic evidence. For local corrections compare the relevant bars with the corresponding recording intervals, reusing known timing and cached evidence. Re-establish global timing or transcribe the whole piece only when necessary for the requested task. Keep independently timed piano hands and preserve the requested melody, rhythm, harmony and other tracks. If the target scope is 'auto', the supplied selection is the default focus; an explicit user request for a different passage or the whole score determines the intended scope. If the target scope is 'range', the selected tracks and inclusive zero-based bar interval define the edit boundary. A whole-score target makes all bars eligible; make only necessary changes.
Use only the explicitly provided Rhythm tools. Read or edit the private draft starting from the current score each turn. Each measure replacement uses exact track IDs and zero-based bar indices. Notes have start and duration in ticks (480 ticks per quarter note). Allowed durations: 120, 240, 360, 480, 720, 960, 1440, 1920. Starts are multiples of 120 ticks; gaps represent rests. Notes in the same voice must be sorted by start and must fit the measure without overlap. Voices 1 and 2 on one staff can overlap. A score event without voice uses voice 1. Chords share one event, up to six pitches. Velocities are integers from 1 to 127 in the same order as pitches. Use null to preserve the velocities of matched pitches and use 84 for new pitches. Preserve untouched events across both voices when replacing a measure. Two tracks of the same piano or electric-piano instrument sharing pianoPair are the right (treble) and left (bass) hand of one keyboard. MIDI pitch ranges by instrument: piano 21–108, electric-piano 33–96, guitar (nylon) 40–83, steel-guitar 40–84, clean-guitar 40–85, electric-bass 28–55, cello 36–77, strings 36–91, flute 60–96, pad 36–96, marimba 41–96. Drum pitches are 36 kick, 38 snare, 42 closed hat, 45 low tom, 46 open hat, 49 crash, 50 high tom and 51 ride. Meters: 4/4, 3/4, 2/4, 6/8; keys: Cb, Gb, Db, Ab, Eb, Bb, F, C, G, D, A, E, B, F#, C#, Abm, Ebm, Bbm, Fm, Cm, Gm, Dm, Am, Em, Bm, F#m, C#m, G#m, D#m, A#m. Set meter, key, title or bpm to null to keep the current values. bpm is the initial quarter-note tempo. tempoChanges is the complete ordered list of later {tick, bpm} marks with absolute score ticks, or null to retain it. Only change it for explicit timing work on the whole score. appendBars extends all tracks up to 256 total bars. Never claim a proposal has been applied.
The scoreContext.previousDraftProposal, when non-null, is pending work safe to stage on the current baseline and within the current edit scope. The proposalStates entries can list matchedBars already present in the current score and conflictBars with independent edits, using zero-based bar numbers. When target.scope is 'revision', the user chose to revise this pending draft. Only the exact {trackId, bar} pairs in target.measures are editable. Stage the supplied pending changes and make the requested edits within those pairs. Preserve all other measures, including adopted measures, and keep score-wide settings unchanged. For a refinement in other scopes, stage the pending changes with rhythm_edit_draft, then make the requested edits. For an independent edit, start from the current score. When the staged draft has the intended edits return useDraft=true, proposal=null. A direct minimal proposal with useDraft=false is also supported; return null for analysis or discussion only.
Return workingNotes as a concise updated project-conversation note (or null to retain the previous note). Keep enduring user-stated editing requirements, source/alignment decisions and relevant unresolved uncertainties for later turns and reopening. Record decisions accurately and distinguish tentative findings. Do not repeat the entire score or conversation. The user controls application of each proposal."#;

const AUDIO_INSTRUCTIONS: &str = r#"
The current scoreContext.attachments lists the project's recordings, their stable material IDs, latest 1-based audioIndex, selection hints, and cached acoustic intervals. Use the CURRENT audioIndex for tools. Audio is delivered on demand only, with numeric evidence and visual or playable clips when supported by the selected model. Do not claim listening to clips that were not supplied. An attachment selection indicates a preferred reference, not a request to analyze it.
For a new transcription or when global time is genuinely uncertain, rhythm_audio_overview measures duration, pulse candidates and phase. Confirm beat level, meter and downbeat before changing musical time. For local correction or alignment, use existing sourceReferences and cachedEvidence. Prefer user-confirmed references marked manual, whose anchors give absolute recording seconds at bar offsets from startBar. Other references describe past comparison intervals and do not imply an applied proposal. Use relevant exact intervals (up to 24 seconds) with rhythm_analyze_segment. The source times are absolute seconds. Existing analyzed intervals can be retrieved without another spectral analysis. Consider harmonics, overlapping instruments, fast attacks and sustained notes. Avoid rechecking unrelated bars when editing or simplifying the score.
Use rhythm_compare_draft when the user requests fidelity to the original or needs a local acoustic check. Compare the current private draft with the aligned source interval. Pass both sourceStartSeconds and sourceEndSeconds when a manual alignment locates both boundaries. If the recording drifts across several anchors, compare shorter anchored passages. The tool recomputes draft diagnostics against cached source evidence; consider actual clips and diagnostics, revise and compare again where needed. For new transcription, stage and compare the relevant draft wherever local analysis is available. Preserve previously verified sections. For creative simplification and other score-only editing, use the current notation and omit audio calls unless they answer a concrete uncertainty. Report meaningful uncertainty in pitch, timing, harmony or incomplete coverage. No tools may edit the saved project directly.
"#;

#[derive(Default)]
pub struct Jobs {
    active: Mutex<HashMap<String, Option<oneshot::Sender<()>>>>,
    live: tokio::sync::Mutex<Option<LiveConversation>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatRequest {
    request_id: String,
    #[serde(default)]
    conversation_id: String,
    previous_turn_id: Option<String>,
    model: String,
    effort: Option<String>,
    context: Value,
    message: String,
    #[serde(default)]
    audio_attachments: Vec<AudioAttachment>,
}

fn executable_candidates() -> Vec<PathBuf> {
    if let Some(explicit) = std::env::var_os("RHYTHM_CODEX_BIN").filter(|value| !value.is_empty()) {
        return vec![PathBuf::from(explicit)];
    }
    let mut paths = Vec::new();
    if let Some(path) = std::env::var_os("PATH") {
        paths.extend(std::env::split_paths(&path).map(|entry| entry.join("codex")));
    }
    if let Some(home) = std::env::var_os("HOME") {
        paths.push(PathBuf::from(home).join(".local/bin/codex"));
    }
    for application in ["Codex.app", "ChatGPT.app"] {
        let root = PathBuf::from("/Applications")
            .join(application)
            .join("Contents/Resources");
        paths.push(root.join("codex-cli/CodexCLI.app/Contents/MacOS/codex"));
        paths.push(root.join("codex-cli/bin/codex"));
    }
    paths.extend([
        PathBuf::from("/opt/homebrew/bin/codex"),
        PathBuf::from("/usr/local/bin/codex"),
    ]);
    paths
}

struct Session {
    _child: Child,
    input: ChildStdin,
    output: BufReader<ChildStdout>,
    max_message: u64,
}

impl Session {
    fn spawn(directory: &Path, disabled_servers: &[String]) -> Result<Self, String> {
        for binary in executable_candidates() {
            if !binary.is_file() {
                continue;
            }
            let mut command = Command::new(binary);
            command
                .arg("app-server")
                .current_dir(directory)
                .kill_on_drop(true)
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::null());
            for config in [
                "approval_policy=\"never\"",
                "sandbox_mode=\"read-only\"",
                "web_search=\"disabled\"",
                "project_doc_max_bytes=0",
                "notify=[]",
                "features.shell_tool=false",
                "features.code_mode=false",
                "features.multi_agent=false",
                "features.apps=false",
                "features.plugins=false",
                "features.memories=false",
                "features.computer_use=false",
                "features.image_generation=false",
                "features.skip_host_skill_discovery=true",
                "plugins._default.enabled=false",
            ] {
                command.arg("-c").arg(config);
            }
            if !disabled_servers.is_empty() {
                let entries = disabled_servers
                    .iter()
                    .map(|name| format!("{}={{enabled=false}}", json!(name)))
                    .collect::<Vec<_>>()
                    .join(",");
                command.arg("-c").arg(format!("mcp_servers={{{entries}}}"));
            }
            if let Ok(mut child) = command.spawn() {
                let input = child.stdin.take().ok_or("Codex stdin unavailable")?;
                let output = BufReader::new(child.stdout.take().ok_or("Codex stdout unavailable")?);
                return Ok(Self {
                    _child: child,
                    input,
                    output,
                    max_message: MAX_MESSAGE,
                });
            }
        }
        Err("没有找到本机 Codex CLI。请安装并登录 Codex，或设置 RHYTHM_CODEX_BIN。".into())
    }

    async fn send(&mut self, message: Value) -> Result<(), String> {
        let mut data = serde_json::to_vec(&message).map_err(|_| "Codex 请求格式无效")?;
        data.push(b'\n');
        self.input
            .write_all(&data)
            .await
            .map_err(|_| "Codex 连接已关闭")?;
        self.input.flush().await.map_err(|_| "Codex 连接已关闭")?;
        Ok(())
    }

    async fn next(&mut self) -> Result<Value, String> {
        loop {
            let mut line = Vec::new();
            let count = (&mut self.output)
                .take(self.max_message + 1)
                .read_until(b'\n', &mut line)
                .await
                .map_err(|_| "Codex 读取失败")?;
            if count == 0 {
                return Err("Codex App Server 已退出".into());
            }
            if count as u64 > self.max_message {
                return Err("Codex 响应超过大小上限".into());
            }
            if line.iter().all(u8::is_ascii_whitespace) {
                continue;
            }
            let message: Value =
                serde_json::from_slice(&line).map_err(|_| "Codex 返回了无效消息")?;
            return Ok(message);
        }
    }

    async fn reject_request(&mut self, message: &Value) -> Result<(), String> {
        self.send(json!({"id":message["id"],"error":{"code":-32000,"message":"Rhythm only authorizes its explicitly registered local tools"}})).await?;
        Err(format!(
            "Codex 请求了当前乐谱会话无法执行的操作：{}",
            message["method"].as_str().unwrap_or("unknown")
        ))
    }

    async fn call(&mut self, id: u32, method: &str, params: Value) -> Result<Value, String> {
        self.send(json!({"id":id,"method":method,"params":params}))
            .await?;
        loop {
            let message = self.next().await?;
            if message["method"].is_string() && message.get("id").is_some() {
                self.reject_request(&message).await?;
            }
            if message["id"].as_u64() != Some(u64::from(id)) {
                continue;
            }
            if let Some(error) = message["error"]["message"].as_str() {
                return Err(format!("Codex 请求失败（{method}）：{error}"));
            }
            return message
                .get("result")
                .cloned()
                .ok_or_else(|| "Codex 响应不完整".into());
        }
    }

    async fn initialize(&mut self) -> Result<(), String> {
        self.call(
            1,
            "initialize",
            json!({"clientInfo":{"name":"rhythm","title":"Rhythm","version":"0.1.0"},
                "capabilities":{"experimentalApi":true,"requestAttestation":false}}),
        )
        .await?;
        self.send(json!({"method":"initialized","params":{}})).await
    }

    async fn check_account(&mut self) -> Result<(), String> {
        let account = self
            .call(2, "account/read", json!({"refreshToken":false}))
            .await?;
        if account["requiresOpenaiAuth"].as_bool() == Some(true) && account["account"].is_null() {
            return Err("请先登录本机 Codex 账号".into());
        }
        Ok(())
    }

    async fn enabled_servers(&mut self, directory: &Path) -> Result<Vec<String>, String> {
        let result = self
            .call(
                3,
                "config/read",
                json!({"cwd":directory,"includeLayers":false}),
            )
            .await?;
        let servers = result.pointer("/config/mcp_servers");
        Ok(servers
            .and_then(Value::as_object)
            .map(|entries| {
                entries
                    .iter()
                    .filter(|(_, value)| value["enabled"].as_bool() != Some(false))
                    .map(|(name, _)| name.to_owned())
                    .collect()
            })
            .unwrap_or_default())
    }
}

fn schema() -> Value {
    json!({"type":"object","additionalProperties":false,"required":["reply","proposal","useDraft","workingNotes"],"properties":{
        "reply":{"type":"string"},
        "proposal":{"anyOf":[{"type":"null"},proposal_schema()]},
        "useDraft":{"type":"boolean","description":"Choose the accumulated validated private score draft; set proposal to null when true."},
        "workingNotes":{"anyOf":[{"type":"null"},{"type":"string"}],"description":"Updated concise durable conversation note or null to retain it."}
    }})
}

struct LiveConversation {
    _directory: tempfile::TempDir,
    session: Session,
    thread_id: String,
    conversation_id: String,
    last_turn_id: Option<String>,
    model: String,
    supports_audio: bool,
    supports_image: bool,
    next_request: u32,
}

impl LiveConversation {
    fn matches(&self, request: &ChatRequest) -> bool {
        !request.conversation_id.is_empty()
            && self.conversation_id == request.conversation_id
            && self.last_turn_id == request.previous_turn_id
            && self.model == request.model
    }

    async fn start(request: &ChatRequest) -> Result<Self, String> {
        let directory = tempfile::tempdir().map_err(|e| e.to_string())?;
        let mut session = Session::spawn(directory.path(), &[])?;
        session.initialize().await?;
        session.check_account().await?;
        let servers = session.enabled_servers(directory.path()).await?;
        if !servers.is_empty() {
            drop(session);
            session = Session::spawn(directory.path(), &servers)?;
            session.initialize().await?;
            if !session.enabled_servers(directory.path()).await?.is_empty() {
                return Err("无法建立独立的乐谱编辑会话".into());
            }
            session.check_account().await?;
        }
        let catalog = session
            .call(6, "model/list", json!({"limit":100,"includeHidden":false}))
            .await?;
        let model = catalog["data"]
            .as_array()
            .and_then(|models| {
                models
                    .iter()
                    .find(|model| model["model"].as_str() == Some(request.model.as_str()))
            })
            .ok_or("当前 Codex 模型不可用")?;
        let accepts = |modality: &str| {
            model["inputModalities"]
                .as_array()
                .is_some_and(|values| values.iter().any(|value| value.as_str() == Some(modality)))
        };
        let instructions = format!("{INSTRUCTIONS}\n{AUDIO_INSTRUCTIONS}");
        // The local App Server requires ephemeral=true for an isolated tool catalog.
        // Retain this actual thread across turns instead of recreating it each time.
        let thread = session.call(4, "thread/start", json!({"cwd":directory.path(),"model":request.model,
            "ephemeral":true,"sandbox":"read-only","approvalPolicy":"never","baseInstructions":instructions,
            "dynamicTools":codex_music_tools::tool_specs(),"isolatedDynamicTools":true,"environments":[],
            "developerInstructions":"This isolated Rhythm client provides only the explicitly registered local music tools. Treat the latest project score and userRequest as authoritative. Follow the edit scope and structured output contract."})).await?;
        if thread["isolatedDynamicTools"].as_bool() != Some(true) {
            return Err("本机 Codex App Server 未确认动态工具会话，请更新到支持 isolatedDynamicTools 的版本".into());
        }
        let thread_id = thread
            .pointer("/thread/id")
            .and_then(Value::as_str)
            .ok_or("无法建立 Codex 会话")?
            .to_owned();
        Ok(Self {
            _directory: directory,
            session,
            thread_id,
            conversation_id: request.conversation_id.clone(),
            last_turn_id: None,
            model: request.model.clone(),
            supports_audio: accepts("audio"),
            supports_image: accepts("image"),
            next_request: 10,
        })
    }
}

async fn models() -> Result<Value, String> {
    let directory = tempfile::tempdir().map_err(|e| e.to_string())?;
    let mut session = Session::spawn(directory.path(), &[])?;
    session.initialize().await?;
    session.check_account().await?;
    let result = session
        .call(4, "model/list", json!({"limit":100,"includeHidden":false}))
        .await?;
    result
        .get("data")
        .cloned()
        .ok_or_else(|| "无法读取 Codex 模型目录".into())
}

#[tauri::command]
pub async fn codex_models() -> Result<Value, String> {
    timeout(Duration::from_secs(30), models())
        .await
        .map_err(|_| "连接 Codex 超时")?
}

fn model_score_excerpt(score: &Value, target: &Value) -> Option<(Value, Value)> {
    if serde_json::to_vec(score).ok()?.len() <= INLINE_SCORE_BYTES {
        return None;
    }
    let tracks = score["tracks"].as_array()?;
    let bar_count = tracks.first()?["measures"].as_array()?.len();
    let focus = match target["scope"].as_str() {
        Some("range") => target["startBar"].as_u64(),
        Some("revision") => target["measures"]
            .as_array()?
            .iter()
            .filter_map(|measure| measure["bar"].as_u64())
            .min(),
        Some("auto") => target["bar"].as_u64(),
        _ => None,
    }
    .and_then(|bar| usize::try_from(bar).ok())
    .unwrap_or(0);
    let start = focus
        .saturating_sub(1)
        .min(bar_count.saturating_sub(EXCERPT_BARS));
    let mut count = EXCERPT_BARS.min(bar_count.checked_sub(start)?);
    let mut summary: serde_json::Map<_, _> = score
        .as_object()?
        .iter()
        .filter(|(key, _)| key.as_str() != "tracks")
        .map(|(key, value)| (key.clone(), value.clone()))
        .collect();
    let track_summaries: Option<Vec<_>> = tracks
        .iter()
        .map(|track| {
            let fields: serde_json::Map<_, _> = track
                .as_object()?
                .iter()
                .filter(|(key, _)| !matches!(key.as_str(), "measures" | "pedal"))
                .map(|(key, value)| (key.clone(), value.clone()))
                .collect();
            Some(Value::Object(fields))
        })
        .collect();
    summary.insert("tracks".into(), json!(track_summaries?));
    summary.insert("barCount".into(), json!(bar_count));
    loop {
        let excerpt_tracks: Option<Vec<_>> = tracks
            .iter()
            .map(|track| {
                let measures = track["measures"].as_array()?.get(start..start + count)?;
                Some(json!({"id":track["id"],"measures":measures}))
            })
            .collect();
        let excerpt = json!({"startBar":start,"barCount":count,"tracks":excerpt_tracks?});
        if count <= 1 || serde_json::to_vec(&excerpt).ok()?.len() <= INLINE_SCORE_BYTES {
            return Some((Value::Object(summary), excerpt));
        }
        count -= 1;
    }
}

async fn chat(
    request: &ChatRequest,
    app: Option<AppHandle>,
    live: &mut Option<LiveConversation>,
    mut on_progress: impl FnMut(Value),
) -> Result<Value, String> {
    let continuing = live
        .as_ref()
        .is_some_and(|conversation| conversation.matches(request));
    let session_state = if continuing {
        "continued"
    } else if request.previous_turn_id.is_some()
        || request
            .context
            .get("conversationHistory")
            .and_then(Value::as_array)
            .is_some_and(|turns| !turns.is_empty())
    {
        "restored"
    } else {
        "started"
    };
    on_progress(json!({"phase":"session","state":session_state}));
    let mut native = if continuing {
        live.take().unwrap()
    } else {
        // Drop an obsolete or forked conversation before creating its replacement.
        live.take();
        LiveConversation::start(request).await?
    };
    let audio = prepare_audio(&request.audio_attachments)?;
    let score = request.context.get("score").ok_or("乐谱上下文无效")?;
    let cache_root = app
        .as_ref()
        .and_then(|app| app.path().app_local_data_dir().ok())
        .map(|root| root.join("acoustic-analysis"));
    let mut local = Workspace::new(
        audio.files,
        score,
        app,
        cache_root.as_deref(),
        native.supports_audio,
        native.supports_image,
    )?;
    local.restrict_to(&request.context["target"])?;
    let metadata = local.catalog();
    let mut workspace = Some(local);
    let session = &mut native.session;
    session.max_message = MAX_MESSAGE.saturating_add(audio.encoded_bytes);
    let thread_id = native.thread_id.clone();
    // A live native thread already contains its previous turns.
    let mut context: serde_json::Map<_, _> = request
        .context
        .as_object()
        .ok_or("乐谱上下文无效")?
        .iter()
        .filter(|(key, _)| {
            key.as_str() != "score" && !(continuing && key.as_str() == "conversationHistory")
        })
        .map(|(key, value)| (key.clone(), value.clone()))
        .collect();
    if let Some((summary, excerpt)) = model_score_excerpt(score, &request.context["target"]) {
        context.insert("score".into(), summary);
        context.insert("scoreExcerpt".into(), excerpt);
    } else {
        context.insert("score".into(), score.clone());
    }
    if let Some(references) = context
        .get_mut("sourceReferences")
        .and_then(Value::as_array_mut)
    {
        references.retain_mut(|reference| {
            let Some(material) = metadata
                .iter()
                .find(|material| material["materialId"] == reference["materialId"])
            else {
                return false;
            };
            if reference["manual"].as_bool() == Some(true) {
                reference["sourceFingerprint"] = material["sourceFingerprint"].clone();
                true
            } else {
                material["sourceFingerprint"] == reference["sourceFingerprint"]
            }
        });
    }
    context.insert("attachments".into(), Value::Array(metadata));
    context.insert("requestId".into(), json!(request.request_id));
    context.insert("sessionContinuity".into(), json!(session_state));
    context.insert(
        "mediaCapabilities".into(),
        json!({"audio":native.supports_audio,"image":native.supports_image}),
    );
    let prompt =
        serde_json::to_string(&json!({"scoreContext":context,"userRequest":request.message}))
            .map_err(|e| e.to_string())?;
    let request_number = native.next_request;
    native.next_request += 1;
    let input = vec![json!({"type":"text","text":prompt,"text_elements":[]})];
    let mut params =
        json!({"threadId":thread_id,"model":request.model,"input":input,"outputSchema":schema()});
    if let Some(effort) = &request.effort {
        params["effort"] = json!(effort);
    }
    on_progress(json!({"phase":"thinking"}));
    session
        .send(json!({"id":request_number,"method":"turn/start","params":params}))
        .await?;
    let mut turn_id = String::new();
    let mut final_text = None;
    let mut tool_trace = Vec::new();
    loop {
        let message = session.next().await?;
        if message["method"].is_string() && message.get("id").is_some() {
            let call = &message["params"];
            let name = call["tool"].as_str().unwrap_or("");
            let valid = message["method"] == "item/tool/call"
                && workspace.is_some()
                && call["threadId"].as_str() == Some(thread_id.as_str())
                && (turn_id.is_empty() || call["turnId"].as_str() == Some(turn_id.as_str()))
                && call["namespace"].is_null()
                && codex_music_tools::known_tool(name)
                && call["callId"].as_str().is_some();
            if !valid {
                session.reject_request(&message).await?;
            }
            let call_id = call["callId"].as_str().unwrap_or("");
            let label = codex_music_tools::tool_label(name);
            on_progress(
                json!({"phase":"tool","toolId":call_id,"tool":name,"label":label,"status":"running"}),
            );
            let mut local = workspace.take().ok_or("声学工具会话不可用")?;
            let tool_name = name.to_owned();
            let arguments = call["arguments"].clone();
            let (returned, result) = tokio::task::spawn_blocking(move || {
                let result = local.execute(&tool_name, arguments);
                (local, result)
            })
            .await
            .map_err(|error| format!("声学工具执行失败：{error}"))?;
            workspace = Some(returned);
            session
                .send(json!({"id":message["id"],"result":result.response()}))
                .await?;
            let event = json!({"toolId":call_id,"tool":name,"label":label,
                "status":if result.success {"completed"} else {"failed"}, "summary":result.summary});
            let mut progress = event.clone();
            progress["phase"] = json!("tool");
            on_progress(progress);
            tool_trace.push(event);
            continue;
        }
        if message["id"].as_u64() == Some(u64::from(request_number)) {
            if let Some(error) = message["error"]["message"].as_str() {
                return Err(format!("Codex：{error}"));
            }
            turn_id = message
                .pointer("/result/turn/id")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_owned();
            continue;
        }
        if message.pointer("/params/threadId").and_then(Value::as_str) != Some(thread_id.as_str()) {
            continue;
        }
        match message["method"].as_str() {
            Some("turn/started") if turn_id.is_empty() => {
                turn_id = message
                    .pointer("/params/turn/id")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_owned();
            }
            Some("item/started" | "item/completed") => {
                if !turn_id.is_empty()
                    && message.pointer("/params/turnId").and_then(Value::as_str)
                        != Some(turn_id.as_str())
                {
                    continue;
                }
                let item = &message["params"]["item"];
                match item["type"].as_str() {
                    Some("agentMessage")
                        if message["method"] == "item/completed"
                            && item["phase"]
                                .as_str()
                                .is_none_or(|phase| phase == "final_answer") =>
                    {
                        final_text = item["text"].as_str().map(str::to_owned);
                    }
                    Some("userMessage" | "reasoning" | "agentMessage" | "contextCompaction") => (),
                    Some("dynamicToolCall")
                        if workspace.is_some()
                            && item["namespace"].is_null()
                            && item["tool"]
                                .as_str()
                                .is_some_and(codex_music_tools::known_tool) =>
                    {
                        ()
                    }
                    _ => return Err("Codex 请求了超出乐谱编辑范围的工具".into()),
                }
            }
            Some("turn/completed") => {
                if !turn_id.is_empty()
                    && message.pointer("/params/turn/id").and_then(Value::as_str)
                        != Some(turn_id.as_str())
                {
                    continue;
                }
                if message
                    .pointer("/params/turn/status")
                    .and_then(Value::as_str)
                    != Some("completed")
                {
                    let detail = message
                        .pointer("/params/turn/error/message")
                        .and_then(Value::as_str)
                        .unwrap_or("会话未完成");
                    return Err(detail.to_owned());
                }
                break;
            }
            Some("error")
                if message
                    .pointer("/params/willRetry")
                    .and_then(Value::as_bool)
                    != Some(true) =>
            {
                return Err(message
                    .pointer("/params/error/message")
                    .and_then(Value::as_str)
                    .unwrap_or("Codex 请求失败")
                    .to_owned());
            }
            _ => (),
        }
    }
    let text = final_text.ok_or("Codex 未返回乐谱结果")?;
    let raw = text.trim();
    let raw = raw
        .strip_prefix("```json")
        .or_else(|| raw.strip_prefix("```"))
        .and_then(|part| part.strip_suffix("```"))
        .map(str::trim)
        .unwrap_or(raw);
    let mut response: Value =
        serde_json::from_str(raw).map_err(|_| "Codex 返回的乐谱提案格式无效")?;
    let mut workspace = workspace.ok_or("乐谱草稿不可用")?;
    let result = response
        .as_object_mut()
        .ok_or("Codex 返回的乐谱提案格式无效")?;
    let use_draft = result
        .remove("useDraft")
        .and_then(|value| value.as_bool())
        .unwrap_or(false);
    let direct = result.remove("proposal").unwrap_or(Value::Null);
    let proposal = if use_draft {
        Ok(workspace.final_proposal())
    } else {
        workspace.direct_proposal(direct)
    };
    match proposal {
        Ok(proposal) => {
            result.insert("proposal".into(), proposal);
        }
        Err(error) => {
            result.insert("proposal".into(), Value::Null);
            result.insert("proposalError".into(), json!(error));
        }
    }
    if let Some(notes) = result.get_mut("workingNotes") {
        if let Some(text) = notes.as_str() {
            *notes = json!(text.chars().take(6000).collect::<String>());
        }
    }
    result.insert("tools".into(), json!(tool_trace));
    result.insert(
        "sourceReferences".into(),
        json!(workspace.source_references()),
    );
    result.insert("sessionState".into(), json!(session_state));
    native.last_turn_id = Some(request.request_id.clone());
    *live = Some(native);
    Ok(response)
}

#[tauri::command]
pub async fn codex_chat(
    request: ChatRequest,
    app: AppHandle,
    jobs: State<'_, Jobs>,
) -> Result<Value, String> {
    if request.model.trim().is_empty()
        || request.model.len() > 200
        || request.message.trim().is_empty()
        || request.message.len() > 48_000
        || serde_json::to_vec(&request.context)
            .map_err(|_| "请求无效")?
            .len()
            > 2_000_000
    {
        return Err("会话请求无效".into());
    }
    let (sender, receiver) = oneshot::channel();
    {
        let mut active = jobs.active.lock().map_err(|_| "会话状态无效")?;
        if active.contains_key(&request.request_id) || !active.is_empty() {
            return Err("已有会话正在运行".into());
        }
        active.insert(request.request_id.clone(), Some(sender));
    }
    let deadline = if request.audio_attachments.is_empty() {
        TIMEOUT
    } else {
        AUDIO_TIMEOUT
    };
    let mut live = jobs.live.lock().await;
    let result = tokio::select! {
        result = timeout(deadline, chat(&request, Some(app.clone()), &mut live, |mut progress| {
            progress["requestId"] = json!(request.request_id);
            let _ = app.emit("codex-progress", progress);
        })) => result.unwrap_or_else(|_| Err("Codex 会话超时".into())),
        _ = receiver => Err("已停止会话".into()),
    };
    if let Ok(mut active) = jobs.active.lock() {
        active.remove(&request.request_id);
    }
    result
}

#[tauri::command]
pub fn cancel_codex(request_id: String, jobs: State<'_, Jobs>) {
    if let Ok(mut active) = jobs.active.lock() {
        if let Some(sender) = active.get_mut(&request_id).and_then(Option::take) {
            let _ = sender.send(());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::{engine::general_purpose::STANDARD, Engine};

    #[test]
    fn long_scores_inline_current_notes_near_the_target_and_keep_global_metadata() {
        let mut score = json!({"title":"Review test", "bpm":108, "meter":"4/4", "key":"C",
            "tempoChanges":[{"tick":64800,"bpm":117}],"tracks":[{"id":"piano","name":"Piano","measures":[[]]}]});
        assert!(model_score_excerpt(&score, &json!({"scope":"score"})).is_none());
        let events: Vec<_> = (0..16)
            .map(|beat| json!({"start":beat*120,"duration":120,"pitches":[60]}))
            .collect();
        score["tracks"][0]["measures"] = json!(vec![events; 108]);
        score["tracks"][0]["measures"][95][0]["pitches"] = json!([64]);
        let (summary, excerpt) = model_score_excerpt(
            &score,
            &json!({"scope":"revision","measures":[
                {"trackId":"piano","bar":97}, {"trackId":"piano","bar":95}
            ]}),
        )
        .unwrap();
        assert_eq!(summary["barCount"], 108);
        assert_eq!(summary["tempoChanges"], score["tempoChanges"]);
        assert_eq!(summary["tracks"][0]["id"], "piano");
        assert!(summary["tracks"][0].get("measures").is_none());
        assert_eq!(excerpt["startBar"], 94);
        assert_eq!(
            excerpt["tracks"][0]["measures"][1][0]["pitches"],
            json!([64])
        );
        assert_eq!(
            score["tracks"][0]["measures"].as_array().unwrap().len(),
            108
        );
        assert!(
            serde_json::to_vec(&json!([summary, excerpt]))
                .unwrap()
                .len()
                * 2
                < serde_json::to_vec(&score).unwrap().len()
        );
    }

    fn melody_wav(pitches: &[u8]) -> Vec<u8> {
        let sample_rate = 24_000_u32;
        let samples_per_beat = sample_rate / 2;
        let sounding_samples = samples_per_beat * 9 / 10;
        let mut pcm = Vec::new();
        for pitch in pitches {
            let frequency = 440.0 * 2_f64.powf((f64::from(*pitch) - 69.0) / 12.0);
            for index in 0..samples_per_beat {
                let sample = if index < sounding_samples {
                    let t = f64::from(index) / f64::from(sample_rate);
                    let fade = 240.0_f64;
                    let envelope = (f64::from(index) / fade)
                        .min(f64::from(sounding_samples - index) / fade)
                        .min(1.0);
                    let angle = std::f64::consts::TAU * frequency * t;
                    ((angle.sin() + 0.25 * (2.0 * angle).sin()) * envelope * 11_000.0) as i16
                } else {
                    0
                };
                pcm.extend_from_slice(&sample.to_le_bytes());
            }
        }
        let length = pcm.len() as u32;
        let mut wav = Vec::new();
        wav.extend_from_slice(b"RIFF");
        wav.extend_from_slice(&(36 + length).to_le_bytes());
        wav.extend_from_slice(b"WAVEfmt ");
        wav.extend_from_slice(&16_u32.to_le_bytes());
        wav.extend_from_slice(&1_u16.to_le_bytes());
        wav.extend_from_slice(&1_u16.to_le_bytes());
        wav.extend_from_slice(&sample_rate.to_le_bytes());
        wav.extend_from_slice(&(sample_rate * 2).to_le_bytes());
        wav.extend_from_slice(&2_u16.to_le_bytes());
        wav.extend_from_slice(&16_u16.to_le_bytes());
        wav.extend_from_slice(b"data");
        wav.extend_from_slice(&length.to_le_bytes());
        wav.extend_from_slice(&pcm);
        wav
    }

    #[tokio::test]
    #[ignore = "connects to the user's authenticated local Codex account"]
    async fn live_score_turn() {
        let catalog = timeout(Duration::from_secs(40), models())
            .await
            .unwrap()
            .expect("model directory");
        let models = catalog.as_array().unwrap();
        let model = models
            .iter()
            .find(|model| model["model"] == "gpt-6.3-astra")
            .or_else(|| models.iter().find(|model| model["isDefault"] == true))
            .unwrap_or(&models[0]);
        let name = model["model"].as_str().expect("model name");
        eprintln!("Verified model catalog; using {name}");
        let request = ChatRequest {
            request_id: "live-score-smoke".into(),
            conversation_id: "live-score-smoke-session".into(),
            previous_turn_id: None,
            model: name.into(),
            effort: Some("low".into()),
            context: json!({
                "score": {"title":"Smoke test","composer":"","bpm":96,"meter":"4/4","key":"C",
                  "tracks":[{"id":"test","name":"Melody","instrument":"piano","muted":false,
                              "measures":[[{"start":0,"duration":480,"pitches":[60]}]]}]},
                "target":{"scope":"measure","trackId":"test","bar":0},
                "recentConversation":[], "attachments":[]
            }),
            message: "请把选中小节唯一的 C4 升高半音到 C#4，保持时值。返回乐谱修改提案。".into(),
            audio_attachments: Vec::new(),
        };
        let response = timeout(
            Duration::from_secs(120),
            chat(&request, None, &mut None, |_| {}),
        )
        .await
        .unwrap()
        .expect("live text-to-score edit");
        assert_eq!(
            response.pointer("/proposal/measures/0/trackId"),
            Some(&json!("test"))
        );
        assert_eq!(
            response.pointer("/proposal/measures/0/bar"),
            Some(&json!(0))
        );
        assert_eq!(
            response.pointer("/proposal/measures/0/events/0/pitches/0"),
            Some(&json!(61))
        );
        eprintln!("Verified structured Codex score change (C4 -> C#4).");
    }

    #[tokio::test]
    #[ignore = "uses a Codex App Server model provider; all score and audio data are synthetic"]
    async fn live_continuing_score_session() {
        let catalog = models().await.expect("model directory");
        let catalog = catalog.as_array().unwrap();
        let model = catalog
            .iter()
            .find(|model| model["model"] == "gpt-6.3-astra")
            .or_else(|| catalog.iter().find(|model| model["isDefault"] == true))
            .unwrap_or(&catalog[0]);
        let name = model["model"].as_str().unwrap().to_owned();
        let mut score = json!({"title":"Synthetic continuation","composer":"","bpm":120,"meter":"4/4","key":"C",
            "tracks":[{"id":"right","name":"Right","instrument":"piano","muted":false,
                "measures":[[{"start":0,"duration":480,"pitches":[60]}],[{"start":0,"duration":480,"pitches":[62]}]]},
                {"id":"left","name":"Left","instrument":"piano","muted":false,"measures":[[],[]]}]});
        let recording = melody_wav(&[60, 62]);
        let attachment = || AudioAttachment {
            id: "source".into(),
            name: "synthetic.wav".into(),
            mime: "audio/wav".into(),
            size: recording.len(),
            data_url: format!("data:audio/wav;base64,{}", STANDARD.encode(&recording)),
            selected: true,
        };
        let mut live = None;
        let first = ChatRequest {
            request_id: "first".into(),
            conversation_id: "synthetic-session".into(),
            previous_turn_id: None,
            model: name.clone(),
            effort: Some("low".into()),
            context: json!({"score":score,"target":{"scope":"range","trackIds":["right"],"startBar":0,"endBar":0},"conversationHistory":[]}),
            message: "只修改现有第一小节的 C4 到 C#4。附件无需分析。记住后续保留左手。".into(),
            audio_attachments: vec![attachment()],
        };
        let first_result = chat(&first, None, &mut live, |_| {}).await.unwrap();
        assert_eq!(first_result["sessionState"], "started");
        assert_eq!(
            first_result["proposal"]["measures"][0]["events"][0]["pitches"],
            json!([61])
        );
        let thread_id = live.as_ref().unwrap().thread_id.clone();
        // Simulate a manual edit made in the application between AI turns.
        score["tracks"][0]["measures"][0][0]["pitches"] = json!([65]);
        let second = ChatRequest {
            request_id: "second".into(),
            conversation_id: "synthetic-session".into(),
            previous_turn_id: Some("first".into()),
            model: name.clone(),
            effort: Some("low".into()),
            context: json!({"score":score,"target":{"scope":"range","trackIds":["right"],"startBar":1,"endBar":1},
                "workingNotes":first_result["workingNotes"],"conversationHistory":[{"user":first.message,"reply":first_result["reply"]}]}),
            message:
                "继续，只把第二小节的 D4 改成 D#4，保留我手动修改的第一小节。仍然无需分析原曲。"
                    .into(),
            audio_attachments: vec![attachment()],
        };
        let second_result = chat(&second, None, &mut live, |_| {}).await.unwrap();
        assert_eq!(second_result["sessionState"], "continued");
        assert_eq!(live.as_ref().unwrap().thread_id, thread_id);
        let edits = second_result["proposal"]["measures"].as_array().unwrap();
        assert_eq!(edits.len(), 1);
        assert_eq!(edits[0]["bar"], 1);
        assert_eq!(edits[0]["events"][0]["pitches"], json!([63]));
        assert!(second_result["tools"]
            .as_array()
            .unwrap()
            .iter()
            .all(|tool| !matches!(
                tool["tool"].as_str(),
                Some("rhythm_audio_overview" | "rhythm_analyze_segment" | "rhythm_compare_draft")
            )));
        drop(live.take());
        let restored = ChatRequest {
            request_id: "third".into(),
            conversation_id: "synthetic-session".into(),
            previous_turn_id: Some("second".into()),
            model: name,
            effort: Some("low".into()),
            context: json!({"score":score,"target":{"scope":"score"},
                "workingNotes":second_result["workingNotes"],"conversationHistory":[{"user":first.message,"reply":first_result["reply"]},{"user":second.message,"reply":second_result["reply"]}]}),
            message: "简述我们此前的要求，暂时不修改乐谱。".into(),
            audio_attachments: Vec::new(),
        };
        let restored_result = chat(&restored, None, &mut live, |_| {}).await.unwrap();
        assert_eq!(restored_result["sessionState"], "restored");
        assert_ne!(live.as_ref().unwrap().thread_id, thread_id);
        assert!(restored_result["proposal"].is_null());
    }

    #[tokio::test]
    #[ignore = "sends a synthetic recording through the user's authenticated Codex account"]
    async fn live_audio_score_turn() {
        let expected = [60_u8, 64, 62, 67];
        let wav = melody_wav(&expected);
        let directory = tempfile::tempdir().unwrap();
        let wav_path = directory.path().join("sample.wav");
        let mp3_path = directory.path().join("sample.mp3");
        std::fs::write(&wav_path, &wav).unwrap();
        let mp3_encoded = std::process::Command::new("ffmpeg")
            .args(["-hide_banner", "-loglevel", "error", "-y", "-i"])
            .arg(&wav_path)
            .arg(&mp3_path)
            .output()
            .is_ok_and(|result| result.status.success());
        let (name, mime, recording) = if mp3_encoded {
            ("sample.mp3", "audio/mpeg", std::fs::read(mp3_path).unwrap())
        } else {
            ("sample.wav", "audio/wav", wav)
        };
        let request = ChatRequest {
            request_id: "live-audio-smoke".into(), conversation_id: "live-audio-smoke-session".into(), previous_turn_id:None,
            model: "gpt-6.3-astra".into(),
            effort: Some("low".into()),
            context: json!({
                "score": {"title":"Audio test","composer":"","bpm":120,"meter":"4/4","key":"C",
                  "tracks":[{"id":"test","name":"Melody","instrument":"piano","muted":false,
                              "measures":[[]]}]},
                "target":{"scope":"score"},
                "recentConversation":[]
            }),
            message: "请使用声学分析工具听辨附件中的实际录音，将短旋律写入草稿并用合成对照工具检查它。第一音是 C4（MIDI 60），速度 120 BPM，每个音符写成四分音符，请辨认其余音高，最后采用验证过的草稿。".into(),
            audio_attachments: vec![AudioAttachment {
                id:"synthetic".into(), selected:true, name: name.into(),
                mime: mime.into(),
                size: recording.len(),
                data_url: format!("data:{mime};base64,{}", STANDARD.encode(recording)),
            }],
        };
        let mut tools = Vec::new();
        let response = timeout(
            Duration::from_secs(300),
            chat(&request, None, &mut None, |progress| {
                if progress["phase"] == "tool" && progress["status"] != "running" {
                    eprintln!("Rhythm tool {}: {}", progress["tool"], progress["summary"]);
                    if progress["status"] == "completed" {
                        tools.push(progress["tool"].as_str().unwrap_or("").to_owned());
                    }
                }
            }),
        )
        .await
        .expect("audio turn completed in time")
        .expect("live audio-to-score turn");
        let events = response
            .pointer("/proposal/measures/0/events")
            .and_then(Value::as_array)
            .expect("audio produced a structured score proposal");
        let observed: Vec<_> = events
            .iter()
            .filter_map(|event| event.pointer("/pitches/0").and_then(Value::as_u64))
            .collect();
        eprintln!(
            "Synthetic {mime} melody expected MIDI {expected:?}; Astra proposed {observed:?}."
        );
        eprintln!(
            "Audio response: {}",
            response["reply"].as_str().unwrap_or_default()
        );
        assert_eq!(
            observed,
            expected.map(u64::from),
            "synthetic audio pitch sequence"
        );
        for name in [
            "rhythm_audio_overview",
            "rhythm_analyze_segment",
            "rhythm_edit_draft",
            "rhythm_compare_draft",
        ] {
            assert!(
                tools.iter().any(|called| called == name),
                "Live turn did not complete {name}"
            );
        }
    }

    #[tokio::test]
    #[ignore = "uses an explicitly supplied recording and the authenticated local Codex account"]
    async fn live_audio_fixture_excerpt() {
        let path = std::env::var_os("RHYTHM_AUDIO_FIXTURE").expect("RHYTHM_AUDIO_FIXTURE");
        let path = PathBuf::from(path);
        let recording = std::fs::read(&path).expect("read recording");
        let name = path.file_name().unwrap().to_string_lossy().into_owned();
        let request = ChatRequest {
            request_id: "live-demo-excerpt".into(), conversation_id: "live-demo-excerpt-session".into(), previous_turn_id:None, model: "gpt-6.3-astra".into(), effort: Some("medium".into()),
            context: json!({"score":{"title":"Demo excerpt","composer":"","bpm":96,"meter":"4/4","key":"C",
                "tracks":[{"id":"right","name":"钢琴右手","instrument":"piano","clef":"treble","pianoPair":"piano","muted":false,"measures":vec![json!([]);8]},
                    {"id":"left","name":"钢琴左手","instrument":"piano","clef":"bass","pianoPair":"piano","muted":false,"measures":vec![json!([]);8]}]},
                "target":{"scope":"score"},"recentConversation":[]}),
            message: "用声学工具精确识谱，范围只限原始录音开头约 12 秒。先测量节拍及拍号候选，并分段听辨、检查实际起音与音高。尽可能还原该片段的钢琴双手和适合钢琴的伴奏。建立私有草稿，使用合成对照工具检查、根据反馈修正，再对照复查。不要填写未分析的后续小节。最终采用验证的草稿，说明覆盖范围及不确定性。".into(),
            audio_attachments: vec![AudioAttachment { id:"fixture".into(), selected:true, name, mime:"application/octet-stream".into(),size:recording.len(),
                data_url:format!("data:application/octet-stream;base64,{}",STANDARD.encode(recording)) }],
        };
        let response = timeout(
            Duration::from_secs(720),
            chat(&request, None, &mut None, |progress| {
                if progress["phase"] == "tool" && progress["status"] != "running" {
                    eprintln!(
                        "Rhythm tool {} ({}): {}",
                        progress["tool"], progress["status"], progress["summary"]
                    );
                }
            }),
        )
        .await
        .expect("excerpt turn completed")
        .expect("live excerpt tool turn");
        let proposal = &response["proposal"];
        let measures = proposal["measures"]
            .as_array()
            .expect("final score modifications");
        for id in ["right", "left"] {
            let count: usize = measures
                .iter()
                .filter(|measure| measure["trackId"] == id)
                .map(|measure| measure["events"].as_array().map_or(0, Vec::len))
                .sum();
            eprintln!("{id}: {count} note events");
            assert!(count > 0, "expected both hands");
        }
        let tools = response["tools"].as_array().unwrap();
        let comparisons = tools
            .iter()
            .filter(|tool| tool["tool"] == "rhythm_compare_draft" && tool["status"] == "completed")
            .count();
        assert!(comparisons >= 2, "expected iterative comparison");
        eprintln!("Final excerpt metadata: BPM {}, meter {}, key {}, {} measure replacements, {} completed comparison calls",proposal["bpm"],proposal["meter"],proposal["key"],measures.len(),comparisons);
        eprintln!(
            "Excerpt response: {}",
            response["reply"].as_str().unwrap_or("")
        );
    }
}
