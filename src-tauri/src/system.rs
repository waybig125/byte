//! macOS system actions: Spaces, Mission Control, Apps launcher, opening apps/URLs.
use std::process::Command;

fn osa_key(code: u8) -> Result<(), String> {
    let script = format!("tell application \"System Events\" to key code {code} using control down");
    let out = Command::new("osascript").args(["-e", &script]).output().map_err(|e| e.to_string())?;
    if out.status.success() { Ok(()) } else { Err(String::from_utf8_lossy(&out.stderr).into()) }
}

const MC: &str = "/System/Applications/Mission Control.app/Contents/MacOS/Mission Control";

#[tauri::command]
pub async fn system_gesture(kind: String) -> Result<(), String> {
    match kind.as_str() {
        "space_left" => osa_key(123),
        "space_right" => osa_key(124),
        // `open -a` launches Mission Control regardless of keyboard-shortcut settings; fall back to Ctrl+Up.
        "mission_control" => {
            let ok = Command::new("open").args(["-a", "Mission Control"]).status().map(|s| s.success()).unwrap_or(false);
            if ok { Ok(()) } else { osa_key(126) }
        }
        // App Exposé = Ctrl+Down (default macOS shortcut).
        "app_expose" => osa_key(125),
        "show_desktop" => Command::new(MC).arg("1").spawn().map(|_| ()).map_err(|e| e.to_string()),
        "apps" => Command::new("open").args(["-a", "Apps"]).status().map(|_| ()).map_err(|e| e.to_string()),
        other => Err(format!("unknown gesture {other}")),
    }
}

#[tauri::command]
pub async fn open_app(name: String) -> Result<(), String> {
    let out = Command::new("open").args(["-a", &name]).output().map_err(|e| e.to_string())?;
    if out.status.success() { Ok(()) } else { Err(String::from_utf8_lossy(&out.stderr).trim().to_string()) }
}

#[tauri::command]
pub async fn open_url(url: String) -> Result<(), String> {
    let u = if url.contains("://") { url } else { format!("https://{url}") };
    let out = Command::new("open").arg(&u).output().map_err(|e| e.to_string())?;
    if out.status.success() { Ok(()) } else { Err(String::from_utf8_lossy(&out.stderr).trim().to_string()) }
}
