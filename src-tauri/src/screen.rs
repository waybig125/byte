//! Screen capture using macOS' built-in `screencapture` + `sips` (no heavy crates).
use base64::Engine;
use std::process::Command;

#[tauri::command]
pub async fn capture_screen() -> Result<String, String> {
    let path = std::env::temp_dir().join("byte_screen.jpg");
    let p = path.to_string_lossy().to_string();
    let ok = Command::new("screencapture")
        .args(["-x", "-m", "-t", "jpg", &p])
        .status()
        .map_err(|e| e.to_string())?
        .success();
    if !ok {
        return Err("screencapture failed (Screen Recording permission?)".into());
    }
    let _ = Command::new("sips")
        .args(["-Z", "1280", "-s", "formatOptions", "60", &p])
        .output();
    let bytes = std::fs::read(&path).map_err(|e| e.to_string())?;
    Ok(base64::engine::general_purpose::STANDARD.encode(bytes))
}
