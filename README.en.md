[简体中文](README.md) · **English**

# Rhythm

<img src="public/icon.png" width="80" alt="Rhythm icon">

Rhythm is a local-first sheet music editor. Start with your own recording, a demo, or an existing score. Edit notes on the staff, play them back with local samples, and review the recording with Codex. The left panel holds tracks, measures, and audio. The center holds the score, and the right panel shows the conversation and proposed edits.

[Download Rhythm 0.2.0 for macOS (Apple silicon)](https://github.com/glenzli/rhythm/releases/tag/v0.2.0)

![Rhythm in dark mode, with tracks on the left, the Morning Light example score in the center, and the Codex conversation on the right.](docs/images/editor-en.png)

*English · Dark appearance. See the [Chinese README](README.md) for the light appearance.*

## From recording to editable score

1. Create a score or open a `.rhythm`, MusicXML, or MIDI file.
2. Import or record audio in the left panel. Imported files are attached to the conversation.
3. Tell Codex what to transcribe. For example, ask it to transcribe the first four measures, separate the right-hand melody and left-hand bass, and compare the draft with the recording before proposing edits.
4. Open **Review by measure** to see pitch, rhythm, voice, velocity, and tie changes for each affected staff. Audition an individual measure before and after the proposal or use **Show in score** to jump to that staff. Select the measures to apply. Use **Apply full proposal** for score-wide settings and new measures.
5. After a partial acceptance, choose **Revise remaining measures** and tell Codex what to change. The composer shows the revision scope, and the editing tool accepts only pending staff and measure pairs. Accepted changes and independent manual edits stay in the current score.

Codex connects through a locally authenticated App Server. Rhythm gives it access to audio segments, tempo, onsets, and pitch candidates. It can compare a private draft with the recording and refine it before submitting a proposal. Later turns work from the current score and can reuse analysis of previously inspected sections. For long scores, Codex receives the whole-score settings and an excerpt near the target. It can read other measures from the complete draft on demand.

Manual editing and playback work without a Codex connection. Projects and acoustic caches are stored locally. An AI conversation sends relevant score context, messages, and on-demand audio segments and analysis to the selected model service.

Open **Recording alignment** in the transport, then choose a recording and a measure range. Switch between the original recording, the current score, and an AI proposal at the same score position. Click the waveform to seek, or enable looping to replay those measures. Rhythm can start from an existing acoustic alignment. Drag the start and end markers or add an interior bar marker to correct timing drift. Manual alignment is saved with the project, supports undo, and takes priority in subsequent Codex review.

## Editing and playback

- Edit two-hand acoustic or electric piano scores. Add nylon-string guitar, steel-string guitar, clean electric guitar, electric bass, cello, string ensemble, flute, warm pad, marimba, and drums. The kit includes kick, snare, open and closed hi-hat, two toms, crash, and ride. Drag notes to change timing or pitch. Add, remove, or replace individual pitches in a chord from the Selection panel.
- Edit two independent voices on the same staff. Choose Voice 1 or Voice 2 in the toolbar before entering notes, or click an existing note to select its voice. Move selected notes between voices from the Selection panel.
- Copy the current measure or a passage. Paste replaces measures at the destination, extends the score as needed, and can be undone in one step.
- Arrange shows measures from every track on one grid. Shift-click to extend a selection across tracks, or click a measure number to select all tracks. Copy, paste, repeat, or move a passage. Double-click a measure to open it on the staff.
- Adjust individual chord velocities in Selection, or transpose a passage and set an even velocity or a crescendo or decrescendo. Select a note and press T to tie it to the preceding matching pitch or remove the tie.
- Each key of the bundled upright piano has four recorded velocity layers for distinct soft and hard attacks. In Selection, press or release the sustain pedal at a beat or pedal an entire passage. Pedal marks work on acoustic and electric piano and apply to offline playback, WAV, and Wave stems.
- Edit tempo marks at individual beats in the Score panel. BPM is in quarter notes. Tempo marks follow full measures when you move or repeat a section. Whole-score Codex proposals can also include tempo marks.
- Playback uses bundled samples and a moving cursor. Drag the transport slider to resume from a different position. You can loop selected measures and toggle the metronome during playback.
- In Playback, adjust each track's volume and pan while listening. Mute or solo multiple tracks and save the settings in the `.rhythm` project. Muted tracks do not activate solo isolation.
- The master fader and room reverb apply to playback, WAV, and Wave stems. During playback, track and master meters show sample peaks. **Check clipping** scans the full WAV mixdown. Export flags samples above 0 dBFS before publishing the file.
- When clipping is detected, **Lower to safe level** adjusts the master fader to bring the sample peak to −1 dBFS or below. You can audition the adjusted mix or undo the change.
- Choose **Export → WAV mixdown** for the full score in 48 kHz stereo. Rhythm renders and writes it in blocks, with progress shown during export. Wave uses the same volume, pan, and solo settings for its aligned stems and editable score package.
- Use **Settings** in the upper-right corner to switch between Simplified Chinese and English or select the system, light, or dark appearance.
- The red circled × in the title bar closes the project and returns to Recent projects. Named projects autosave, and unsaved work can be recovered from its local draft.

| Action | Shortcut or gesture |
| --- | --- |
| Select / Enter notes | V or Esc / N |
| Change timing / Change pitch | Drag horizontally / Drag vertically |
| Convert between a note and a rest | R |
| Tie to the previous note / Remove tie | T |
| Transpose by a semitone / octave | Up or Down / Shift + Up or Down |
| Select a passage | Shift-click or drag from an empty part of the staff |
| Copy / Paste measures | ⌘C / ⌘V in the staff or measure list |
| Undo / Redo | ⌘Z / ⌘Shift Z |
| Save / Save As | ⌘S / ⌘Shift S |

## Project files

A `.rhythm` project is versioned JSON containing the editable score, embedded audio, conversation history, and source alignment references. Rhythm imports and exports MusicXML and MIDI. Save an imported score as a Rhythm project to keep editing it.

Each score supports up to 256 measures and 12 tracks, with up to two voices per staff. MusicXML exchange supports fixed meter, 15 major and 15 minor key signatures, tempo marks at individual beats, two-hand piano notation, two voices per staff, and ties between matching pitches. Review fast passages and overlapping pitches against the recording, especially when transcribing a mix.

MIDI import supports beat-based SMF types 0 and 1 with tempo changes and a fixed meter and key signature. Notes are snapped to a sixteenth-note grid. Overlapping low and high piano notes can split into two hands at middle C. Sustains and concurrent short notes within one staff can use independent voices. Import reports simplified durations when a passage exceeds two voices. Pitched sustains across barlines are written as ties, with a single attack in playback and MIDI export. MIDI and MusicXML carry the pedal presses and releases alongside the original note lengths and the effective volume and pan. MIDI import also reads initial volume and pan settings. Other controllers and later automation stay in the source file.

On macOS, open **MIDI keyboard** in the transport and connect your keyboard to hear the bundled piano samples as you play. Recording starts with the first note on beat one of the selected measure and snaps notes to sixteenths at the score’s tempo. Middle C and higher go to the right hand by default. You can change the split note. The take keeps each note’s velocity and the timing of CC64 pedal presses and releases in the project, playback, and WAV export. Add the take to a selected blank grand staff or to a new pair of staves.

## Install or run from source

Download the Apple silicon DMG from [GitHub Releases](https://github.com/glenzli/rhythm/releases/latest). Open the disk image and drag Rhythm into Applications. The app is ad hoc signed and has no Apple notarization. The release includes a SHA-256 checksum.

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

The editor uses React, TypeScript, and VexFlow. Tauri and Rust handle desktop integration, files, and Codex sessions. Symphonia and RustFFT support acoustic analysis. Offline playback uses bundled recordings and a synthesized Pad. [Sources and licenses](public/samples/README.md) · [Sample manifest](public/samples/manifest.json)
