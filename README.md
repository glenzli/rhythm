**简体中文** · [English](README.en.md)

# Rhythm

<img src="public/icon.png" width="80" alt="Rhythm 图标">

Rhythm 是一款本地优先的乐谱编辑器。从自己的录音、Demo 或已有乐谱开始，在五线谱上编辑音符，用本地采样试听，再和 Codex 一起校对原录音。左侧管理音轨、小节和音频，中间编辑乐谱，右侧查看会话和修改方案。

[下载 macOS 版（Apple 芯片）](https://github.com/glenzli/rhythm/releases/latest)

![Rhythm 浅色界面。左侧是音轨和小节，中间是示例乐谱《晨光》，右侧是 Codex 会话。](docs/images/editor.png)

*简体中文 · 浅色外观。打开 [英文 README](README.en.md) 可查看深色界面。*

## 从录音到可编辑乐谱

1. 新建乐谱，或打开 `.rhythm`、MusicXML 或 MIDI 文件。
2. 在左侧「素材」里导入音频或录音。导入的文件会附加到右侧会话。
3. 告诉 Codex 要识别的范围。例如「按原录音转录前四小节，分别还原右手旋律和左手低音，合成对照后提交修改方案」。
4. 在提案里分别点「试听原谱」和「试听提案」。确认效果后点击「应用修改」，再在谱面上修正音高、节奏和休止符。

Codex 使用本机已登录的 App Server，通过 Rhythm 提供的工具读取音频片段、节拍、起音和音高候选。它可以在私有草稿里试改并对照原音频。后续对话基于当前谱面进行，已经分析的录音区间可以复用。

无需连接 Codex 也能手工编辑和试听。项目和声学缓存保存在本机。启用 AI 会话时，所需的乐谱上下文、用户消息和按需请求的音频片段及分析结果会发送给所选模型服务。

## 编辑与试听

- 钢琴支持双手谱表，也可以添加尼龙弦吉他和鼓组音轨。拖动音符可调整拍位和音高。「选区」面板可以单独增删和修改和弦中的音。
- 复制当前小节或连续选区，粘贴时从目标小节覆盖，空间不足时扩展谱尾。粘贴可一次撤销。
- 播放使用内置采样，谱面光标跟随当前位置。选中小节后可试听或循环该段。支持调速、音轨静音和播放时的节拍器。
- 可导出同起点、同时长的 WAV 分轨和可编辑谱面，交给 Wave 继续混音。
- 窗口右上角的「设置」可切换简体中文或 English，以及跟随系统、浅色和深色外观。
- 标题栏右侧红色圆圈 × 关闭当前项目并返回最近项目。命名项目的修改自动保存，未命名的编辑可从本机草稿恢复。

| 操作 | 快捷键或手势 |
| --- | --- |
| 鼠标选择 / 音符输入 | V 或 Esc / N |
| 改变拍位 / 改变音高 | 左右拖动 / 上下拖动 |
| 切换音符和休止符 | R |
| 选择连续小节 | Shift 点击，或从空白谱面拖选 |
| 复制 / 粘贴小节 | 谱面或小节列表中的 ⌘C / ⌘V |
| 撤销 / 重做 | ⌘Z / ⌘Shift Z |
| 保存 / 另存为 | ⌘S / ⌘Shift S |

## 项目文件

`.rhythm` 是版本化 JSON，包含可编辑乐谱、嵌入音频、会话记录和录音对齐参考。Rhythm 支持 MusicXML 和 MIDI 导入、导出。导入后可另存为 Rhythm 项目。

每份谱最多支持 64 小节和 12 音轨。MusicXML 交换覆盖固定拍号、调号和速度、双手钢琴谱表及单谱表单声部。多声部、连音组和跨小节延音尚不在支持范围内。混合录音中的泛音、重叠音符和快速装饰音需要结合原音频人工核对。

MIDI 导入支持按拍计时、固定速度、拍号和调号的 SMF 0 和 1。音符对齐到十六分音符网格，低音和高音同时响起时可按中央 C 拆分双手。导入时会提示音色映射和时值简化等调整。原始力度和控制器数据留在源 MIDI 文件里。

## 安装和本地运行

从 [GitHub Releases](https://github.com/glenzli/rhythm/releases/latest) 下载适用于 Apple 芯片的 DMG，打开后将 Rhythm 拖入「应用程序」。首版未经过 Apple 公证。

从源码运行需要 Node.js 22.12 或更新版本、稳定版 Rust 和对应平台的 Tauri 开发依赖。以下流程已在 macOS 验证，macOS 还需要 Xcode Command Line Tools。

```sh
git clone https://github.com/glenzli/rhythm.git
cd rhythm
npm ci
npm run desktop
```

AI 会话需要本机已登录、支持动态声学工具的 Codex CLI。Rhythm 在账号目录提供 GPT-6.3 Astra 时会优先选择它。可用 `RHYTHM_CODEX_BIN` 指定 CLI 的绝对路径。

- `npm run desktop:build` 构建当前平台的桌面应用包。当前公开安装包为 macOS 版。
- `npm run dev` 打开浏览器预览，可编辑和试听乐谱。
- `npm test`、`npm run build` 和 `cargo test --manifest-path src-tauri/Cargo.toml` 分别检查前端逻辑、前端构建和原生代码。
- WebM 或 Ogg 的 Opus 音频可借助本机 FFmpeg 解码。

编辑器使用 React、TypeScript 和 VexFlow。Tauri 和 Rust 负责桌面集成、文件和 Codex 会话，Symphonia 与 RustFFT 用于声学分析。内置钢琴和吉他采样来自 Meta Open Sound，鼓组来自 Versilian Community Sample Library，采样均为 CC0。[音源和许可](public/samples/README.md) · [采样清单](public/samples/manifest.json)
