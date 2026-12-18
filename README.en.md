<p align="center">
  <img src="public/icon.png" width="96" alt="Rhythm" />
</p>

# Rhythm

<p align="center">
  <a href="./README.md">简体中文</a> · <strong>English</strong>
</p>

Rhythm is a local-first AI music score co-editor. Start with a melody, recording, or demo, and collaborate with Codex to transcribe, arrange, and refine the music in an editable staff notation workspace with sample-based playback.

Inspired by [Storybook Co-Editor](https://github.com/glenzli/storybook-co-editor), the three-pane workspace places tracks and materials on the left, sheet music in the center, and the Codex conversation on the right.

![Rhythm with a two-hand piano score, instrument tracks, and an unsent editing request](docs/images/editor.png)

The screenshot uses an original example score and illustrates an editing request awaiting submission.

## Features

- **AI-assisted transcription** — Import or record audio. Codex can inspect short clips alongside pulse, onset, harmonic pitch, and pitchgram evidence computed locally.
- **Iterative score refinement** — Work from the current score, inspect the source on demand, and compare a private draft with sample-based synthesis. Review and apply the resulting structured proposal.
- **Staff editing** — Edit pitches, note values, chords, and rests, drag notes in time or pitch, select passages across piano hands, and undo or redo changes.
- **Offline playback** — Bundled piano, nylon-string guitar, and drum samples, with tempo control, looping, metronome, and track muting.
- **Project management** — Recent projects, recoverable local drafts, automatic file saves, portable `.rhythm` projects, MusicXML import/export, and MIDI export.

![Rhythm welcome screen with recent projects](docs/images/welcome.png)

## From demo to score

1. Create a score or open an existing `.rhythm` project or MusicXML file.
2. Import a recording or record a melody in the materials panel.
3. Select the recording in the conversation and tell Codex what you want to transcribe or arrange. You could send a request like this.

   > Transcribe this demo in sections. Reconstruct both piano hands and the accompaniment as closely as possible, compare the synthesized draft with the recording, and propose the corrections.

4. Check the analysis and proposal, apply the edits, and adjust the notes on the staff while listening to the result.
5. Select passages and continue the conversation to refine timing, simplify the left hand, or preserve and develop the melody. Each turn uses the latest editable score.

Rhythm's acoustic tools use Symphonia and RustFFT. Codex can request actual recording clips, examine acoustic evidence, build a private score draft, and compare it against the source. Original-audio analysis is cached by recording fingerprint and analysis version, so previously inspected intervals can be reused across sessions.

The desktop app connects to a locally authenticated Codex App Server. It prefers GPT-6.3 Astra when available in the account's model catalog. An ongoing conversation reuses the native isolated thread, and reopening a project restores context from its saved conversation, working notes, and alignment references. Projects and acoustic caches reside locally. AI conversations provide relevant score context, requests, and on-demand audio clips and evidence to the selected model service.

## Editing controls

| Action | Shortcut / gesture |
| --- | --- |
| Pointer selection | `V` or `Esc` |
| Note entry | `N`, then click the staff at the desired pitch and beat |
| Change note position or pitch | Drag horizontally or vertically |
| Toggle note / rest | `R` |
| Select a passage | `Shift`-click or drag from an empty staff area |
| Undo / redo | `⌘Z` / `⌘Shift Z` |
| Save / Save As | `⌘S` / `⌘Shift S` |

Drag a note value directly onto a rest to replace it. Rhythm fits the note to the available time and fills remaining gaps with rests. Selected passages also constrain the score modifications that Codex can propose.

## Project format and current scope

- `.rhythm` is versioned JSON containing the editable score, embedded recordings, saved conversations, editing constraints, and source alignment references.
- The score grid uses 480 ticks per quarter note and supports up to 64 measures and 12 tracks, with common meters, key signatures, note values, and chords.
- MusicXML 4.0 exchange supports two-hand piano notation, fixed meter, key and tempo, a single notation voice per staff, and conventional note values. More complex polyphony, tuplets, and cross-measure ties remain areas for expansion.
- Transcription quality depends on the recording and the model's interpretation. Overlapping instruments, harmonics, and fast attacks can introduce uncertainty. Acoustic diagnostics and synthesized comparisons support human review and correction.

## Run locally

Rhythm is primarily developed and validated on Apple Silicon macOS. Install Node.js 22.12 or newer, stable Rust, and the macOS Xcode Command Line Tools. Acoustic tool integration requires a Codex App Server supporting `isolatedDynamicTools` and audio tool responses.

```sh
git clone https://github.com/glenzli/rhythm.git
cd rhythm
npm ci
npm run desktop
```

Sign in to the local Codex CLI to use the AI conversation. Set `RHYTHM_CODEX_BIN` to an executable's absolute path when needed.

```sh
RHYTHM_CODEX_BIN=/path/to/codex npm run desktop
```

- `npm run desktop:build` creates a macOS application bundle.
- `npm run dev` starts the browser preview for manual score editing and playback. Native file operations and the local Codex connection are available in the desktop app.
- FFmpeg can decode Opus recordings in WebM/Ogg and rebuild the bundled sample assets.

## Audio sources and implementation

The selected piano and nylon-guitar samples come from Meta Open Sound. Kick, snare, and hi-hat samples come from the Versilian Community Sample Library. All bundled recordings are CC0. See the [sample sources and license](public/samples/README.md) and [source manifest](public/samples/manifest.json). Playback uses the closest sampled pitch, equal-tempered transposition, and amplitude envelopes.

- **Tauri and Rust** for native desktop integration, project files, acoustic tools, and Codex App Server connections.
- **React, TypeScript, and VexFlow** for the editor, staff rendering, and interaction.
- [Sample preparation script](scripts/fetch-samples.py) · [Icon artwork](design/rhythm-icon.svg).

## Development checks

```sh
npm test
npm run build
cargo fmt --manifest-path src-tauri/Cargo.toml -- --check
cargo test --manifest-path src-tauri/Cargo.toml
```

The following live Codex checks are ignored by default and use the authenticated local account with synthetic score and audio fixtures.

```sh
cargo test --manifest-path src-tauri/Cargo.toml live_score_turn -- --ignored --nocapture
cargo test --manifest-path src-tauri/Cargo.toml live_audio_score_turn -- --ignored --nocapture
cargo test --manifest-path src-tauri/Cargo.toml live_continuing_score_session -- --ignored --nocapture
```

Inspect the local acoustic analysis of an existing recording separately.

```sh
RHYTHM_AUDIO_FIXTURE=/path/to/recording.mp3 cargo test --manifest-path src-tauri/Cargo.toml inspect_audio_fixture -- --ignored --nocapture
```
