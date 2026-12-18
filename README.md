<p align="center">
  <img src="public/icon.png" width="96" alt="Rhythm" />
</p>

# Rhythm

<p align="center">
  <strong>简体中文</strong> · <a href="./README.en.md">English</a>
</p>

Rhythm 是一款本地优先的 AI 乐谱协作工作台。从哼唱、录音或音乐 Demo 开始，在 Codex 的协助下进行识谱、编曲和增量修正，并在五线谱上直接编辑、合成试听。

界面延续 [Storybook Co-Editor](https://github.com/glenzli/storybook-co-editor) 的工作台设计。左侧管理音轨、小节与音频素材，中间显示可编辑的五线谱，右侧通过 Codex 对话协作。

![Rhythm 的双手钢琴谱、左侧音轨及右侧待发送的改谱请求](docs/images/editor.png)

界面截图使用原创示例乐谱，右侧展示一条待发送的编辑需求。

## 主要功能

- **AI 辅助识谱** — 导入音频或直接录音，Codex 可分段听辨，并结合本地节拍、起音、谐波音高候选和音高时间谱图整理乐谱。
- **连续改谱与对照** — Codex 以当前乐谱为基线，按需分析原曲，使用私有草稿反复合成、比较并修正。用户审核后应用结构化修改提案。
- **五线谱编辑** — 钢琴双手谱表、和弦、休止符及多音轨，支持点击输入、音符拖拽、时值调整、局部选区、撤销和重做。
- **合成试听** — 本地钢琴、尼龙弦吉他与鼓组采样，支持速度调整、循环、节拍器和独立音轨静音。
- **项目管理** — 最近项目、本机恢复草稿、文件关联和后台自动保存。项目使用 `.rhythm` 格式，并支持 MusicXML 导入导出与 MIDI 导出。

![Rhythm 启动页及最近项目](docs/images/welcome.png)

## 从 Demo 到乐谱

1. 新建乐谱或打开已有的 `.rhythm` / MusicXML 文件。
2. 在**素材**中导入音频或开始录音。
3. 在右侧**会话**选中素材，并描述希望识谱或修改的内容。可以提出以下请求。

   > 请分段识别这首 Demo，尽可能还原钢琴双手和伴奏，合成对照后再提交乐谱修改方案。

4. 检查 Codex 的分析记录和提案，点击**应用修改**，然后在编辑区调整音符并试听。
5. 在谱面选中相关小节继续对话，例如要求保留主旋律、简化左手伴奏或修正某段音高。后续提案基于最新曲谱生成。

Rhythm 的声学分析使用 Symphonia 和 RustFFT。模型通过本地动态工具按需获取原曲片段和数值证据，建立临时乐谱草稿，进行采样合成对照。原曲的分析结果按录音内容指纹与分析版本持久化，后续可直接复用已分析的区间。

桌面端通过本机已登录的 Codex App Server 使用模型，模型目录中有 GPT-6.3 Astra 时优先选用。连续消息复用原生隔离线程。重启后从项目会话记录、编辑约束和原曲对齐参考恢复上下文。项目及声学缓存保存在本机，AI 对话会将相关乐谱上下文、用户要求与模型按需请求的音频片段和分析证据提供给所选模型服务。

## 编辑与快捷键

| 操作 | 快捷键 / 手势 |
| --- | --- |
| 鼠标选择工具 | `V` 或 `Esc` |
| 音符输入 | `N`，选好时值后点击谱面 |
| 音符位置与音高 | 左右 / 上下拖拽 |
| 音符与休止符互换 | `R` |
| 多小节选段 | `Shift` 点击或从空白谱面拖选 |
| 撤销 / 重做 | `⌘Z` / `⌘Shift Z` |
| 保存 / 另存为 | `⌘S` / `⌘Shift S` |

音符可从时值工具栏直接拖到休止符。可用空拍不足时自动适配时值，剩余时值重新记为休止符。选择连续小节或钢琴双手区域后，Codex 的修改范围由宿主校验。

## 项目格式与当前范围

- `.rhythm` 使用版本化 JSON，保存结构化乐谱、内嵌音频素材、会话记录、编辑约束和原曲对齐参考。
- 乐谱使用每四分音符 480 ticks。目前每份乐谱支持最多 64 小节、12 音轨，适用于常见拍号、调号、时值和和弦。
- MusicXML 4.0 用于乐谱交换，支持双手钢琴谱表、固定拍号、调号和速度、单谱表单一记谱声部及常规时值。复杂复调、连音组和跨小节延音仍需扩展。
- 音乐识谱依赖录音质量、后续听辨和模型推理。混合录音中的多乐器重叠、泛音及快速音符会带来不确定性，声学诊断和听感对照用于辅助人工修正。

## 本地开发

当前主要在 macOS Apple Silicon 上开发和验证。需要 Node.js 22.12 或更新版本、稳定版 Rust，以及 macOS Xcode Command Line Tools。音频工具会话使用支持 `isolatedDynamicTools` 和音频工具响应的 Codex App Server。

```sh
git clone https://github.com/glenzli/rhythm.git
cd rhythm
npm ci
npm run desktop
```

通过本机已登录的 Codex CLI 使用 AI 对话。可以通过 `RHYTHM_CODEX_BIN` 指定可执行文件的绝对路径。

```sh
RHYTHM_CODEX_BIN=/path/to/codex npm run desktop
```

- `npm run desktop:build` 构建 macOS 应用包。
- `npm run dev` 启动浏览器预览，可使用手工乐谱编辑和合成试听。桌面端提供本机 Codex 连接与原生文件操作。
- WebM / Ogg 中的 Opus 音频可通过本机 FFmpeg 解码。重新生成 bundled samples（下文）也需要 FFmpeg。

## 音源与技术实现

钢琴及尼龙弦吉他使用 Meta Open Sound，底鼓、军鼓与开闭镲使用 Versilian Community Sample Library，精选采样均为 CC0。详见[采样来源及许可](public/samples/README.md)和[精确来源清单](public/samples/manifest.json)。播放使用最近的记录音高、等温律移调与振幅包络。

- Tauri 和 Rust — 原生桌面应用、项目文件、声学分析及 Codex App Server 连接。
- React、TypeScript 和 VexFlow — 编辑界面、乐谱排版及交互。
- [采样准备脚本](scripts/fetch-samples.py) · [图标源文件](design/rhythm-icon.svg)。

## 开发验证

```sh
npm test
npm run build
cargo fmt --manifest-path src-tauri/Cargo.toml -- --check
cargo test --manifest-path src-tauri/Cargo.toml
```

以下真实 Codex 验收默认跳过，显式运行时使用已登录的本机账号和合成乐谱 / 录音。

```sh
cargo test --manifest-path src-tauri/Cargo.toml live_score_turn -- --ignored --nocapture
cargo test --manifest-path src-tauri/Cargo.toml live_audio_score_turn -- --ignored --nocapture
cargo test --manifest-path src-tauri/Cargo.toml live_continuing_score_session -- --ignored --nocapture
```

可另外使用自己的录音检查本地声学分析。

```sh
RHYTHM_AUDIO_FIXTURE=/path/to/recording.mp3 cargo test --manifest-path src-tauri/Cargo.toml inspect_audio_fixture -- --ignored --nocapture
```
