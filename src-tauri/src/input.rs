//! Mouse + keyboard control via enigo. All commands here are *sync* Tauri commands,
//! which Tauri runs on the main thread — required by enigo's keyboard APIs on macOS.
use enigo::{Axis, Button, Coordinate, Direction, Enigo, Key, Keyboard, Mouse, Settings};
use std::cell::RefCell;

thread_local! {
    static ENIGO: RefCell<Option<Enigo>> = const { RefCell::new(None) };
}

pub fn with_enigo<R>(f: impl FnOnce(&mut Enigo) -> Result<R, String>) -> Result<R, String> {
    ENIGO.with(|cell| {
        let mut slot = cell.borrow_mut();
        if slot.is_none() {
            *slot = Some(Enigo::new(&Settings::default()).map_err(|e| e.to_string())?);
        }
        f(slot.as_mut().unwrap())
    })
}

#[tauri::command]
pub fn mouse_move(x: f64, y: f64) -> Result<(), String> {
    with_enigo(|e| e.move_mouse(x.round() as i32, y.round() as i32, Coordinate::Abs).map_err(|e| e.to_string()))
}

#[tauri::command]
pub fn mouse_click(button: Option<String>, double: Option<bool>) -> Result<(), String> {
    let b = match button.as_deref() {
        Some("right") => Button::Right,
        Some("middle") => Button::Middle,
        _ => Button::Left,
    };
    // Real press/release with a short hold — some web pages ignore zero-duration synthetic clicks.
    let hold = std::time::Duration::from_millis(40);
    with_enigo(|e| {
        e.button(b, Direction::Press).map_err(|e| e.to_string())?;
        std::thread::sleep(hold);
        e.button(b, Direction::Release).map_err(|e| e.to_string())?;
        if double.unwrap_or(false) {
            std::thread::sleep(std::time::Duration::from_millis(60));
            e.button(b, Direction::Press).map_err(|e| e.to_string())?;
            std::thread::sleep(hold);
            e.button(b, Direction::Release).map_err(|e| e.to_string())?;
        }
        Ok(())
    })
}

#[tauri::command]
pub fn mouse_scroll(dx: i32, dy: i32) -> Result<(), String> {
    with_enigo(|e| {
        if dy != 0 {
            e.scroll(dy, Axis::Vertical).map_err(|e| e.to_string())?;
        }
        if dx != 0 {
            e.scroll(dx, Axis::Horizontal).map_err(|e| e.to_string())?;
        }
        Ok(())
    })
}

#[tauri::command]
pub fn type_text(text: String) -> Result<(), String> {
    with_enigo(|e| e.text(&text).map_err(|e| e.to_string()))
}

fn parse_key(k: &str) -> Option<Key> {
    let l = k.trim().to_lowercase();
    Some(match l.as_str() {
        "cmd" | "command" | "meta" | "super" | "win" => Key::Meta,
        "ctrl" | "control" => Key::Control,
        "alt" | "option" | "opt" => Key::Alt,
        "shift" => Key::Shift,
        "enter" | "return" => Key::Return,
        "tab" => Key::Tab,
        "space" => Key::Space,
        "esc" | "escape" => Key::Escape,
        "backspace" | "delete" => Key::Backspace,
        "left" | "arrowleft" => Key::LeftArrow,
        "right" | "arrowright" => Key::RightArrow,
        "up" | "arrowup" => Key::UpArrow,
        "down" | "arrowdown" => Key::DownArrow,
        "home" => Key::Home,
        "end" => Key::End,
        "pageup" => Key::PageUp,
        "pagedown" => Key::PageDown,
        "f1" => Key::F1, "f2" => Key::F2, "f3" => Key::F3, "f4" => Key::F4,
        "f5" => Key::F5, "f6" => Key::F6, "f7" => Key::F7, "f8" => Key::F8,
        "f9" => Key::F9, "f10" => Key::F10, "f11" => Key::F11, "f12" => Key::F12,
        s if s.chars().count() == 1 => Key::Unicode(s.chars().next().unwrap()),
        _ => return None,
    })
}

/// Press a chord like ["cmd","space"]: hold all but the last, click the last, release.
#[tauri::command]
pub fn key_combo(keys: Vec<String>) -> Result<(), String> {
    let parsed: Vec<Key> = keys
        .iter()
        .map(|k| parse_key(k).ok_or_else(|| format!("unknown key: {k}")))
        .collect::<Result<_, _>>()?;
    if parsed.is_empty() {
        return Err("no keys".into());
    }
    with_enigo(|e| {
        let (last, mods) = parsed.split_last().unwrap();
        for m in mods {
            e.key(*m, Direction::Press).map_err(|e| e.to_string())?;
        }
        let r = e.key(*last, Direction::Click).map_err(|e| e.to_string());
        for m in mods.iter().rev() {
            let _ = e.key(*m, Direction::Release);
        }
        r
    })
}

pub fn cursor_location() -> Option<(i32, i32)> {
    with_enigo(|e| e.location().map_err(|e| e.to_string())).ok()
}
