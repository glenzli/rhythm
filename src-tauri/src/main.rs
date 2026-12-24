#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod acoustic_cache;
mod audio_analysis;
mod audio_output;
mod audio_pcm;
mod audio_render;
mod codex;
mod codex_audio;
mod codex_music_tools;
mod project_io;
mod score_draft;
mod titlebar;

use tauri::Manager;

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(codex::Jobs::default())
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
            codex::cancel_codex,
            titlebar::align_native_titlebar
        ])
        .build(tauri::generate_context!())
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
