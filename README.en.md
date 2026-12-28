[简体中文](README.md) · **English**

# Rhythm

<img src="public/icon.png" width="80" alt="Rhythm icon">

Rhythm is a local-first sheet music editor. Start with your own recording, a demo, or an existing score. Edit notes on the staff, play them back with local samples, and review the recording with Codex. The left panel holds tracks, measures, and audio. The center holds the score, and the right panel shows the conversation and proposed edits.

[Download for macOS (Apple silicon)](https://github.com/glenzli/rhythm/releases/latest)

![Rhythm in dark mode, with tracks on the left, the Morning Light example score in the center, and the Codex conversation on the right.](docs/images/editor-en.png)

*English · Dark appearance. See the [Chinese README](README.md) for the light appearance.*

## From recording to editable score

1. Create a score or open a `.rhythm`, MusicXML, or MIDI file.
2. Import or record audio in the left panel. Imported files are attached to the conversation.
3. Tell Codex what to transcribe. For example, ask it to transcribe the first four measures, separate the right-hand melody and left-hand bass, and compare the draft with the recording before proposing edits.
4. Audition the original and the proposal from the proposal card. Apply the edits when they sound right, then adjust pitches, timing, and rests on the staff.

Codex connects through a locally authenticated App Server. Rhythm gives it access to audio segments, tempo, onsets, and pitch candidates. It can compare a private draft with the recording and refine it before submitting a proposal. Later turns work from the current score and can reuse analysis of previously inspected sections.

Manual editing and playback work without a Codex connection. Projects and acoustic caches are stored locally. An AI conversation sends relevant score context, messages, and on-demand audio segments and analysis to the selected model service.

## Editing and playback

- Edit a two-hand piano score or add nylon-string guitar and drum tracks. Drag notes to change timing or pitch, and add, remove, or replace individual pitches in a chord from the Selection panel.
- Copy the current measure or a passage. Paste replaces measures at the destination, extends the score as needed, and can be undone in one step.
- Playback uses bundled samples and a moving cursor. Select measures to audition them or play them on a loop. The transport also has tempo control, track muting, and a metronome.
- Export aligned WAV stems with an editable score for mixing in Wave.
- Use **Settings** in the upper-right corner to switch between Simplified Chinese and English or select the system, light, or dark appearance.
- The red circled × in the title bar closes the project and returns to Recent projects. Named projects autosave, and unsaved work can be recovered from its local draft.

| Action | Shortcut or gesture |
| --- | --- |
| Select / Enter notes | V or Esc / N |
| Change timing / Change pitch | Drag horizontally / Drag vertically |
| Convert between a note and a rest | R |
| Select a passage | Shift-click or drag from an empty part of the staff |
| Copy / Paste measures | ⌘C / ⌘V in the staff or measure list |
| Undo / Redo | ⌘Z / ⌘Shift Z |
| Save / Save As | ⌘S / ⌘Shift S |

## Project files

A `.rhythm` project is versioned JSON containing the editable score, embedded audio, conversation history, and source alignment references. Rhythm imports and exports MusicXML and MIDI. Save an imported score as a Rhythm project to keep editing it.

Each score supports up to 64 measures and 12 tracks. MusicXML exchange supports fixed meter, key, and tempo, two-hand piano notation, and one notation voice per staff. Multiple voices, tuplets, and cross-measure ties are outside the current scope. Review fast passages and overlapping pitches against the recording, especially when transcribing a mix.

MIDI import supports beat-based SMF types 0 and 1 with a fixed tempo, meter, and key signature. Notes are snapped to a sixteenth-note grid. Overlapping low and high piano notes can split into two hands at middle C. Import reports changes such as remapped sounds and simplified note lengths. The original velocities and controllers stay in the source MIDI file.

## Install or run from source

Download the Apple silicon DMG from [GitHub Releases](https://github.com/glenzli/rhythm/releases/latest). Open the disk image and drag Rhythm into Applications. The first release has no Apple notarization.

To run from source, install Node.js 22.12 or newer, stable Rust, and the Tauri development prerequisites for your platform. The steps below have been validated on macOS, which also requires Xcode Command Line Tools.

```sh
git clone https://github.com/glenzli/rhythm.git
cd rhythm
npm ci
npm run desktop
```

AI conversations require a locally authenticated Codex CLI that supports dynamic acoustic tools. Rhythm prefers GPT-6.3 Astra when it is available in the account’s catalog. Set `RHYTHM_CODEX_BIN` to override the executable path.

- `npm run desktop:build` builds the desktop application bundle for the current platform. The available public installer is for macOS.
- `npm run dev` starts the browser preview for editing and playback.
- `npm test`, `npm run build`, and `cargo test --manifest-path src-tauri/Cargo.toml` check the front-end logic, front-end build, and native code.
- A local FFmpeg installation can decode Opus audio in WebM or Ogg recordings.

The editor uses React, TypeScript, and VexFlow. Tauri and Rust handle desktop integration, files, and Codex sessions. Symphonia and RustFFT support acoustic analysis. Bundled piano and guitar samples come from Meta Open Sound, and the drum samples come from the Versilian Community Sample Library. All bundled samples are CC0. [Sources and license](public/samples/README.md) · [Sample manifest](public/samples/manifest.json)
