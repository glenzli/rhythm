#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod acoustic_cache;
mod audio_analysis;
mod audio_output;
mod audio_pcm;
mod audio_render;
mod codex;
mod codex_audio;
mod codex_music_tools;
mod midi_input;
mod project_io;
mod recording;
mod score_draft;
mod titlebar;
mod wave_audio;

use tauri::Manager;

fn main() {
    let args: Vec<_> = std::env::args_os().skip(1).collect();
    if args.iter().any(|arg| arg == "--wave-capabilities") {
        print!("{{\"wave_rhythm_cue\":1}}");
        return;
    }
    let wave = wave_audio::Launch::from_args(&args);
    let mut context = tauri::generate_context!();
    if wave.is_task() {
        for window in &mut context.config_mut().app.windows {
            // A cue opens its own nonpersistent WKWebView store, including its
            // IndexedDB drafts. Normal Rhythm instances keep their own store.
            window.incognito = true;
            window.title.push_str(" · Wave");
        }
    }
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(codex::Jobs::default())
        .manage(recording::RuntimeLocator::from_args(&args))
        .manage(midi_input::Input::default())
        .manage(wave)
        .manage(wave_audio::Exports::default())
        .manage(wave_audio::MixExports::default())
        .setup(|app| {
            audio_output::watch(app.handle());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            project_io::write_document,
            project_io::read_launch_project,
            project_io::read_project_document,
            codex::codex_models,
            codex::codex_chat,
            codex::steer_codex,
            codex::cancel_codex,
            recording::extract_recording,
            recording::prepare_voice_classifier,
            recording::release_voice_classifier,
            recording::qualify_voice_phrase,
            titlebar::align_native_titlebar,
            midi_input::midi_devices,
            midi_input::midi_connect,
            midi_input::midi_disconnect,
            midi_input::midi_mark_stop,
            wave_audio::read_wave_launch,
            wave_audio::read_wave_reference,
            wave_audio::begin_wave_export,
            wave_audio::write_wave_chunk,
            wave_audio::finish_wave_export,
            wave_audio::abort_wave_export,
            wave_audio::begin_mix_export,
            wave_audio::write_mix_chunk,
            wave_audio::finish_mix_export
        ])
        .build(context)
        .expect("Rhythm failed to start")
        .run(|app, event| {
            // On macOS Quit can bypass the window's normal close request.
            // Route a user-initiated quit through the same save-and-close path.
            if let tauri::RunEvent::ExitRequested {
                code: None, api, ..
            } = event
            {
                if let Some(window) = app.get_webview_window("main") {
                    if window.close().is_ok() {
                        api.prevent_exit();
                    }
                }
            }
        });
}
