//! macOS system actions: Spaces, Mission Control, Apps launcher, opening apps/URLs.
use std::process::Command;

fn osa_key(code: u8) -> Result<(), String> {
    let script = format!("tell application \"System Events\" to key code {code} using control down");
    let out = Command::new("osascript").args(["-e", &script]).output().map_err(|e| e.to_string())?;
    if out.status.success() { Ok(()) } else { Err(String::from_utf8_lossy(&out.stderr).into()) }
}

fn osa_raw(script: &str) -> Result<(), String> {
    let out = Command::new("osascript").args(["-e", script]).output().map_err(|e| e.to_string())?;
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
        "close_overview" => osa_raw("tell application \"System Events\" to key code 53"),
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

/// Names of installed apps (for the agent's system prompt).
#[tauri::command]
pub async fn list_apps() -> Vec<String> {
    let home = std::env::var("HOME").unwrap_or_default();
    let dirs = [
        "/Applications".to_string(),
        "/Applications/Utilities".to_string(),
        "/System/Applications".to_string(),
        "/System/Applications/Utilities".to_string(),
        format!("{home}/Applications"),
    ];
    let mut names: Vec<String> = dirs
        .iter()
        .filter_map(|d| std::fs::read_dir(d).ok())
        .flatten()
        .flatten()
        .filter_map(|e| e.file_name().to_str().and_then(|n| n.strip_suffix(".app")).map(String::from))
        .collect();
    names.sort();
    names.dedup();
    names
}

/// Spotlight file search in the user's home folder (name match), newest results first-ish.
#[tauri::command]
pub async fn find_files(query: String) -> Result<Vec<String>, String> {
    let home = std::env::var("HOME").unwrap_or_default();
    let out = Command::new("mdfind")
        .args(["-onlyin", &home, "-name", &query])
        .output()
        .map_err(|e| e.to_string())?;
    let list: Vec<String> = String::from_utf8_lossy(&out.stdout)
        .lines()
        .filter(|l| !l.contains("/Library/") && !l.contains("/node_modules/") && !l.contains("/.") )
        .take(15)
        .map(String::from)
        .collect();
    Ok(list)
}

/// `open <target>` — files, folders, URLs, x-apple.systempreferences: links. reveal=true shows it in Finder.
#[tauri::command]
pub async fn open_path(target: String, reveal: Option<bool>) -> Result<(), String> {
    let mut cmd = Command::new("open");
    if reveal.unwrap_or(false) {
        cmd.arg("-R");
    }
    let target = match target.strip_prefix("~") {
        Some(rest) => format!("{}{}", std::env::var("HOME").unwrap_or_default(), rest),
        None => target,
    };
    let out = cmd.arg(&target).output().map_err(|e| e.to_string())?;
    if out.status.success() { Ok(()) } else { Err(String::from_utf8_lossy(&out.stderr).trim().to_string()) }
}

/// Name of the frontmost application process (e.g. "Blender", "Brave Browser", "byte").
#[tauri::command]
pub async fn frontmost_app() -> Result<String, String> {
    let out = Command::new("osascript")
        .args(["-e", "tell application \"System Events\" to get name of first application process whose frontmost is true"])
        .output()
        .map_err(|e| e.to_string())?;
    Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
}

/// Bring an app to the front so keystrokes go to it.
#[tauri::command]
pub async fn activate_app(name: String) -> Result<(), String> {
    let script = format!("tell application \"{}\" to activate", name.replace('"', ""));
    osa_raw(&script)
}

const WIN_AT_JS: &str = r#"
ObjC.import('CoreGraphics');
function run(argv) {
  var x = parseFloat(argv[0]), y = parseFloat(argv[1]);
  var list = ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo($.kCGWindowListOptionOnScreenOnly | $.kCGWindowListExcludeDesktopElements, 0)));
  for (var i = 0; i < list.length; i++) {
    var w = list[i], b = w.kCGWindowBounds;
    if (w.kCGWindowLayer !== 0 || !b) continue;
    if (/^(mewbit|byte)$/i.test(w.kCGWindowOwnerName)) continue;
    if (x >= b.X && x <= b.X + b.Width && y >= b.Y && y <= b.Y + b.Height) return w.kCGWindowOwnerName + "\t" + w.kCGWindowOwnerPID;
  }
  return "";
}
"#;

#[derive(serde::Serialize)]
pub struct WinOwner {
    name: String,
    pid: i64,
}

/// Which app owns the topmost normal window at a screen point (points, top-left origin). Ignores Mewbit.
#[tauri::command]
pub async fn app_at_point(x: f64, y: f64) -> Result<Option<WinOwner>, String> {
    let out = Command::new("osascript")
        .args(["-l", "JavaScript", "-e", WIN_AT_JS, &x.to_string(), &y.to_string()])
        .output()
        .map_err(|e| e.to_string())?;
    let txt = String::from_utf8_lossy(&out.stdout).trim().to_string();
    Ok(txt.split_once('\t').map(|(n, p)| WinOwner { name: n.to_string(), pid: p.trim().parse().unwrap_or(0) }))
}

/// Bring a process to the front by PID (no name matching problems).
#[tauri::command]
pub async fn activate_pid(pid: i64) -> Result<(), String> {
    osa_raw(&format!("tell application \"System Events\" to set frontmost of (first process whose unix id is {pid}) to true"))
}
