mod input;
mod screen;
mod system;

use std::time::Duration;
use tauri::{Emitter, Manager};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

#[derive(Clone, serde::Serialize)]
struct CursorPos {
    x: i32,
    y: i32,
}

fn toggle_panel(app: &tauri::AppHandle) {
    if let Some(w) = app.get_webview_window("panel") {
        if w.is_visible().unwrap_or(false) {
            let _ = w.hide();
        } else {
            let _ = w.show();
            let _ = w.set_focus();
        }
    }
}

#[tauri::command]
fn hide_panel(app: tauri::AppHandle) {
    if let Some(w) = app.get_webview_window("panel") {
        let _ = w.hide();
    }
}

pub fn run() {
    tauri::Builder::default()
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, shortcut, event| {
                    if event.state() == ShortcutState::Pressed {
                        if shortcut.matches(Modifiers::ALT, Code::Space) {
                            let _ = app.emit("toggle-agent", ());
                        } else if shortcut.matches(Modifiers::ALT | Modifiers::SHIFT, Code::Space) {
                            let _ = app.emit("toggle-handsfree", ());
                        } else if shortcut.matches(Modifiers::ALT, Code::KeyM) {
                            toggle_panel(app);
                        }
                    }
                })
                .build(),
        )
        .setup(|app| {
            let gs = app.global_shortcut();
            let _ = gs.register(Shortcut::new(Some(Modifiers::ALT), Code::Space));
            let _ = gs.register(Shortcut::new(Some(Modifiers::ALT | Modifiers::SHIFT), Code::Space));
            let _ = gs.register(Shortcut::new(Some(Modifiers::ALT), Code::KeyM));

            // Panel starts hidden (only the cat is visible). Closing it just hides it — the agent keeps running.
            if let Some(panel) = app.get_webview_window("panel") {
                let p = panel.clone();
                panel.on_window_event(move |e| {
                    if let tauri::WindowEvent::CloseRequested { api, .. } = e {
                        api.prevent_close();
                        let _ = p.hide();
                    }
                });
            }

            // Hide our own windows from screen captures so the agent never sees Mewbit itself.
            for label in ["overlay", "panel"] {
                if let Some(w) = app.get_webview_window(label) {
                    let _ = w.set_content_protected(true);
                }
            }
            // Size the overlay to cover the primary monitor and make it click-through.
            if let Some(overlay) = app.get_webview_window("overlay") {
                if let Ok(Some(mon)) = overlay.primary_monitor() {
                    let _ = overlay.set_position(*mon.position());
                    let _ = overlay.set_size(*mon.size());
                }
                let _ = overlay.set_ignore_cursor_events(true);
                let _ = overlay.set_always_on_top(true);
            }

            // Poll the global cursor ~60 Hz (on the main thread) and broadcast it.
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                let mut last = (i32::MIN, i32::MIN);
                loop {
                    std::thread::sleep(Duration::from_millis(16));
                    let (tx, rx) = std::sync::mpsc::channel();
                    let _ = handle.run_on_main_thread(move || {
                        let _ = tx.send(input::cursor_location());
                    });
                    if let Ok(Some(pos)) = rx.recv_timeout(Duration::from_millis(200)) {
                        if pos != last {
                            last = pos;
                            let _ = handle.emit("cursor-pos", CursorPos { x: pos.0, y: pos.1 });
                        }
                    }
                }
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            input::mouse_move,
            input::mouse_click,
            input::mouse_scroll,
            input::type_text,
            input::key_combo,
            screen::capture_screen,
            system::system_gesture,
            system::open_app,
            system::open_url,
            system::list_apps,
            system::find_files,
            system::open_path,
            system::frontmost_app,
            system::activate_app,
            system::app_at_point,
            system::activate_pid,
            hide_panel,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Mewbit");
}
