import { invoke } from "@tauri-apps/api/core";
import { on, send, sleep, type Mood } from "../lib/bus";

/** Gemini returns 0–1000 normalized coords; map to screen points (primary display). */
export function toScreen(x: number, y: number) {
  return { x: (x / 1000) * window.screen.width, y: (y / 1000) * window.screen.height };
}

const APP_PARAM = {
  type: "string",
  description: "Exact name of the app this action targets (e.g. 'Brave Browser', 'Blender'). It is brought to the front first so the click/keys land on the first try. Always pass it.",
};

const pt = (desc: string) => ({ type: "number", description: desc });

/**
 * Precise grounding: fresh screenshot -> Gemini vision "point at <description>" -> 0-1000 coords.
 * Far more accurate than having the live voice model eyeball stale, low-res video frames.
 */
async function locate(description: string): Promise<{ x: number; y: number } | null> {
  const key = import.meta.env.VITE_GEMINI_API_KEY as string;
  const model = (import.meta.env.VITE_GEMINI_VISION_MODEL as string) || "gemini-2.5-flash";
  const img = await invoke<string>("capture_screen");
  const prompt = `You are a precise UI grounding model. This is a full screenshot of a macOS desktop.
Find the UI element described as: "${description}".
Return ONLY JSON: {"point": [y, x]} with y and x normalized to 0-1000 (y from top, x from left), pointing at the CENTER of that element.
Ignore the small purple cat mascot overlay. If the element is not visible, return {"point": null}.`;
  const body: any = {
    contents: [{ parts: [{ inline_data: { mime_type: "image/jpeg", data: img } }, { text: prompt }] }],
    generationConfig: { responseMimeType: "application/json", temperature: 0 },
  };
  if (model.includes("2.5")) body.generationConfig.thinkingConfig = { thinkingBudget: 0 };
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${key}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const j = await r.json();
  const text: string = j?.candidates?.[0]?.content?.parts?.map((p: any) => p.text ?? "").join("") ?? "";
  const m = text.match(/\[\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*\]/);
  if (!m) return null;
  return { y: Number(m[1]), x: Number(m[2]) };
}

export const functionDeclarations = [
  {
    name: "hover_element",
    description:
      "Move the mouse over an element WITHOUT clicking, to reveal hover-only UI (video player controls like the YouTube settings gear, dropdown menus, tooltips). Describe it like click_element, e.g. 'the center of the YouTube video player'.",
    parametersJsonSchema: { type: "object", properties: { description: { type: "string" }, app: APP_PARAM }, required: ["description"] },
  },
  {
    name: "click_element",
    description:
      "PREFERRED way to click anything. Describe the element precisely in words (what it is + where + any visible text), e.g. 'the first video thumbnail in the YouTube search results', 'YouTube search input at the top center', 'Play button of the video player'. A vision model finds it on a fresh screenshot and clicks its center.",
    parametersJsonSchema: {
      type: "object",
      properties: {
        description: { type: "string" },
        button: { type: "string", enum: ["left", "right"] },
        double: { type: "boolean" },
        app: APP_PARAM,
      },
      required: ["description"],
    },
  },
  {
    name: "click",
    description:
      "Raw click at grid coordinates (0-1000). FALLBACK ONLY — use click_element instead unless click_element failed twice.",
    parametersJsonSchema: {
      type: "object",
      properties: {
        x: pt("0-1000 from left"),
        y: pt("0-1000 from top"),
        button: { type: "string", enum: ["left", "right"] },
        double: { type: "boolean" },
      },
      required: ["x", "y"],
    },
  },
  {
    name: "move_cursor",
    description: "Move the mouse pointer to a point (normalized 0-1000) without clicking, e.g. to point at something while explaining.",
    parametersJsonSchema: { type: "object", properties: { x: pt("0-1000"), y: pt("0-1000") }, required: ["x", "y"] },
  },
  {
    name: "scroll",
    description: "Scroll the window under the pointer.",
    parametersJsonSchema: {
      type: "object",
      properties: { direction: { type: "string", enum: ["up", "down", "left", "right"] }, amount: { type: "number", description: "1-20 notches, default 5" } },
      required: ["direction"],
    },
  },
  {
    name: "type_text",
    description: "Type text into the currently focused field. Set submit=true to press Enter afterwards (e.g. to run a search).",
    parametersJsonSchema: { type: "object", properties: { text: { type: "string" }, submit: { type: "boolean" }, app: APP_PARAM }, required: ["text"] },
  },
  {
    name: "navigate_current_tab",
    description:
      "Go to a URL or run a web search IN THE CURRENT browser tab (focuses the address bar with cmd+L, types, presses Enter). Use this instead of open_url whenever a browser tab is already open.",
    parametersJsonSchema: { type: "object", properties: { query_or_url: { type: "string" }, app: APP_PARAM }, required: ["query_or_url"] },
  },
  {
    name: "press_keys",
    description: 'Press a key or chord, e.g. ["cmd","space"], ["cmd","t"], ["enter"], ["cmd","shift","4"].',
    parametersJsonSchema: { type: "object", properties: { keys: { type: "array", items: { type: "string" } }, app: APP_PARAM }, required: ["keys"] },
  },
  {
    name: "open_app",
    description: "Open or focus a macOS application by name, e.g. Safari, Notes, Spotify, Finder, Terminal.",
    parametersJsonSchema: { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
  },
  {
    name: "open_url",
    description: "Open a URL in a NEW browser tab. Only use when the user wants a new tab or no browser is open; otherwise use navigate_current_tab.",
    parametersJsonSchema: { type: "object", properties: { url: { type: "string" } }, required: ["url"] },
  },
  {
    name: "system_gesture",
    description:
      "macOS system views: mission_control (all windows + desktops), app_expose (all windows of the current app), show_desktop, apps (app launcher grid), space_left/space_right (switch desktop), close_overview (exit Mission Control / App Exposé / Show Desktop).",
    parametersJsonSchema: {
      type: "object",
      properties: { kind: { type: "string", enum: ["space_left", "space_right", "mission_control", "app_expose", "show_desktop", "apps", "close_overview"] } },
      required: ["kind"],
    },
  },
  {
    name: "open_settings_pane",
    description:
      "Open a specific System Settings pane directly (never use Spotlight for this). pane: displays, wifi, bluetooth, network, sound, battery, keyboard, trackpad, mouse, privacy, accessibility, notifications, general, appearance, wallpaper, focus, control_center, users, software_update, storage, desktop_dock, lock_screen, screen_time, login_items.",
    parametersJsonSchema: { type: "object", properties: { pane: { type: "string" } }, required: ["pane"] },
  },
  {
    name: "find_files",
    description: "Search the user's files/folders by name (Spotlight index, home folder). Returns up to 15 full paths. Use before open_file when you don't know the exact path.",
    parametersJsonSchema: { type: "object", properties: { query: { type: "string", description: "part of the file or folder name" } }, required: ["query"] },
  },
  {
    name: "open_file",
    description: "Open a file or folder by full path with its default app (folders open in Finder). reveal=true shows it selected in Finder instead.",
    parametersJsonSchema: { type: "object", properties: { path: { type: "string" }, reveal: { type: "boolean" } }, required: ["path"] },
  },
  {
    name: "set_hands_free",
    description: "Turn hands-free mode (webcam face + hand control of the computer) on or off.",
    parametersJsonSchema: { type: "object", properties: { enabled: { type: "boolean" } }, required: ["enabled"] },
  },
  {
    name: "mascot_emote",
    description: "Make Mewbit (you) show an emotion for a few seconds. Use it often to be expressive!",
    parametersJsonSchema: {
      type: "object",
      properties: { emotion: { type: "string", enum: ["happy", "love", "shocked", "error", "cool", "dance"] } },
      required: ["emotion"],
    },
  },
];

export interface ToolHost {
  setBusy(b: boolean): void;
  emote(m: Mood, ms?: number): void;
  setHandsFree(on: boolean): void;
  pushFrame(): void;
  log(line: string): void;
}

// Track the real cursor so the takeover cursor can appear right where the user is looking.
const real = { x: window.screen.width / 2, y: window.screen.height / 2 };
on("cursor-pos", (p) => Object.assign(real, p));
const ghost = { x: real.x, y: real.y, active: false };
let hideTimer: number | undefined;

function takeover(label: string) {
  clearTimeout(hideTimer);
  if (!ghost.active) Object.assign(ghost, { x: real.x + 40, y: real.y + 40, active: true });
  send("ghost", { x: ghost.x, y: ghost.y, visible: true, label });
}

async function ghostTo(x: number, y: number, click?: "left" | "right" | "double", label = "moving") {
  clearTimeout(hideTimer);
  Object.assign(ghost, { x, y, active: true });
  send("ghost", { x, y, visible: true, label });
  await sleep(480);
  if (click) {
    send("ghost", { x, y, visible: true, click, label: click === "double" ? "double click" : "click" });
    await sleep(120);
  }
}

const SETTINGS: Record<string, string> = {
  displays: "com.apple.Displays-Settings.extension",
  display: "com.apple.Displays-Settings.extension",
  wifi: "com.apple.wifi-settings-extension",
  bluetooth: "com.apple.BluetoothSettings",
  network: "com.apple.Network-Settings.extension",
  sound: "com.apple.Sound-Settings.extension",
  battery: "com.apple.Battery-Settings.extension",
  keyboard: "com.apple.Keyboard-Settings.extension",
  trackpad: "com.apple.Trackpad-Settings.extension",
  mouse: "com.apple.Mouse-Settings.extension",
  privacy: "com.apple.settings.PrivacySecurity.extension",
  accessibility: "com.apple.Accessibility-Settings.extension",
  notifications: "com.apple.Notifications-Settings.extension",
  general: "com.apple.systempreferences.GeneralSettings",
  appearance: "com.apple.Appearance-Settings.extension",
  wallpaper: "com.apple.Wallpaper-Settings.extension",
  focus: "com.apple.Focus-Settings.extension",
  control_center: "com.apple.ControlCenter-Settings.extension",
  users: "com.apple.Users-Groups-Settings.extension",
  software_update: "com.apple.Software-Update-Settings.extension",
  storage: "com.apple.settings.Storage",
  desktop_dock: "com.apple.Desktop-Settings.extension",
  lock_screen: "com.apple.Lock-Screen-Settings.extension",
  screen_time: "com.apple.Screen-Time-Settings.extension",
  login_items: "com.apple.LoginItems-Settings.extension",
};

/** Last app the user was working in that isn't Mewbit itself — keystrokes must go there. */
let lastExternalApp = "";
const isByte = (n: string) => /^(mewbit|byte)$/i.test(n.trim());

/** Called with each screen frame so we always know the user's real working app. */
export async function trackFrontmost(): Promise<string> {
  try {
    const n = await invoke<string>("frontmost_app");
    if (n && !isByte(n)) lastExternalApp = n;
    return n;
  } catch {
    return "";
  }
}

/**
 * Make sure keystrokes go to the right app: an explicit target app if given,
 * otherwise if Mewbit's own panel is frontmost, hand focus back to the user's last app.
 */
let installedApps: string[] | null = null;
/** Map a loose name ("brave", "vs code") to an installed app name ("Brave Browser", "Visual Studio Code"). */
async function resolveApp(name: string): Promise<string> {
  if (!installedApps) installedApps = await invoke<string[]>("list_apps").catch(() => []);
  const n = name.trim().toLowerCase().replace(/\.app$/, "");
  const list = installedApps ?? [];
  return (
    list.find((a) => a.toLowerCase() === n) ??
    list.find((a) => a.toLowerCase().startsWith(n)) ??
    list.find((a) => a.toLowerCase().includes(n)) ??
    list.find((a) => n.includes(a.toLowerCase())) ??
    name
  );
}

/**
 * Make sure input goes to the right app: an explicit target app if given (loosely matched),
 * otherwise if Mewbit's own panel is frontmost, hand focus back to the user's last app.
 */
async function ensureFocus(app?: string): Promise<string> {
  if (app) {
    const real = await resolveApp(app);
    const front = await trackFrontmost();
    if (front.toLowerCase() !== real.toLowerCase()) {
      await invoke("activate_app", { name: real }).catch(() => {});
      await sleep(300);
    }
    lastExternalApp = real;
    return real;
  }
  const front = await trackFrontmost();
  if (isByte(front) && lastExternalApp) {
    await invoke("activate_app", { name: lastExternalApp }).catch(() => {});
    await sleep(250);
    return lastExternalApp;
  }
  return front;
}

/**
 * Before clicking at a point: find the app that owns the window under that point and bring it
 * to the front if it isn't already — otherwise macOS uses the first click just to activate it.
 */
/** Arrive at the target with real mouse movement so the page registers hover, then pause briefly. */
async function hoverNudge(p: { x: number; y: number }) {
  await invoke("mouse_move", { x: p.x - 8, y: p.y - 4 });
  await sleep(40);
  await invoke("mouse_move", p);
  await sleep(120);
}

async function focusAt(p: { x: number; y: number }): Promise<string> {
  try {
    const owner = await invoke<{ name: string; pid: number } | null>("app_at_point", p);
    if (!owner?.name) return "";
    const front = await invoke<string>("frontmost_app").catch(() => "");
    if (front !== owner.name) {
      await invoke("activate_pid", { pid: owner.pid }).catch(() => invoke("activate_app", { name: owner.name }));
      // activation is async — wait until macOS confirms it's frontmost (max ~1s), then let the window settle
      for (let i = 0; i < 10; i++) {
        await sleep(100);
        if ((await invoke<string>("frontmost_app").catch(() => "")) === owner.name) break;
      }
      await sleep(150);
    }
    lastExternalApp = owner.name;
    return owner.name;
  } catch {
    return "";
  }
}

const KEYBOARD_TOOLS = new Set(["press_keys", "type_text", "navigate_current_tab"]);
/** Pointer tools also need the target app active first, or macOS eats the first click to activate the window. */
const POINTER_TOOLS = new Set(["click_element", "hover_element", "click", "move_cursor", "scroll"]);

const LABELS: Record<string, (a: any) => string> = {
  type_text: (a) => `⌨ typing “${String(a.text ?? "").slice(0, 24)}”`,
  press_keys: (a) => `⌘ ${(a.keys ?? []).join(" + ")}`,
  open_app: (a) => `↗ opening ${a.name}`,
  open_url: (a) => `↗ ${String(a.url).replace(/^https?:\/\//, "").slice(0, 28)}`,
  navigate_current_tab: (a) => `⌕ ${String(a.query_or_url).slice(0, 28)}`,
  open_settings_pane: (a) => `⚙ ${a.pane} settings`,
  find_files: (a) => `🔎 finding “${String(a.query).slice(0, 22)}”`,
  open_file: (a) => `📂 ${String(a.path).split("/").pop()?.slice(0, 26)}`,
  scroll: (a) => `↕ scrolling ${a.direction}`,
  system_gesture: (a) => `✦ ${String(a.kind).replace("_", " ")}`,
};

export async function runTool(name: string, args: any, host: ToolHost): Promise<Record<string, unknown>> {
  host.log(`▸ ${name}(${JSON.stringify(args ?? {}).slice(0, 60)})`);
  const quiet = name === "mascot_emote" || name === "set_hands_free";
  if (!quiet) host.setBusy(true);
  if (LABELS[name]) {
    takeover(LABELS[name](args ?? {}));
    await sleep(250);
  }
  let focused = "";
  if (KEYBOARD_TOOLS.has(name) || POINTER_TOOLS.has(name)) focused = await ensureFocus(args?.app);
  try {
    switch (name) {
      case "hover_element": {
        takeover(`👀 looking for ${String(args.description).slice(0, 26)}`);
        const pt = await locate(String(args.description ?? ""));
        if (!pt) return { ok: false, error: "Element not found on screen." };
        const p = toScreen(pt.x, pt.y);
        await ghostTo(p.x, p.y, undefined, `🖱 hovering ${String(args.description).slice(0, 22)}`);
        focused = (await focusAt(p)) || focused;
        // a few small moves so the page registers real mouse movement (mouseenter/mousemove)
        for (const [dx, dy] of [[-12, 0], [-4, 3], [0, 0]]) {
          await invoke("mouse_move", { x: p.x + dx, y: p.y + dy });
          await sleep(60);
        }
        await sleep(400);
        host.pushFrame();
        return { ok: true, hovered_at: pt, note: "Hover UI should now be visible. Click the revealed control NOW with click_element (it may hide again after ~3s)." };
      }
      case "click_element": {
        takeover(`👀 looking for ${String(args.description).slice(0, 26)}`);
        const pt = await locate(String(args.description ?? ""));
        if (!pt) {
          host.emote("shocked", 1500);
          return { ok: false, error: "Element not found on screen. Describe it differently, scroll, or wait for the page to load." };
        }
        const p = toScreen(pt.x, pt.y);
        const kind = args.double ? "double" : args.button === "right" ? "right" : "left";
        await ghostTo(p.x, p.y, kind, `🎯 ${String(args.description).slice(0, 26)}`);
        focused = (await focusAt(p)) || focused;
        await hoverNudge(p);
        await invoke("mouse_click", { button: args.button ?? "left", double: !!args.double });
        await sleep(350);
        host.pushFrame();
        return { ok: true, clicked_at: pt, app_in_front: focused };
      }
      case "click": {
        const p = toScreen(args.x, args.y);
        const kind = args.double ? "double" : args.button === "right" ? "right" : "left";
        await ghostTo(p.x, p.y, kind);
        focused = (await focusAt(p)) || focused;
        await hoverNudge(p);
        await invoke("mouse_click", { button: args.button ?? "left", double: !!args.double });
        break;
      }
      case "move_cursor": {
        const p = toScreen(args.x, args.y);
        await ghostTo(p.x, p.y);
        await invoke("mouse_move", p);
        break;
      }
      case "scroll": {
        const a = Math.round(args.amount ?? 5);
        const d = args.direction;
        await invoke("mouse_scroll", { dx: d === "right" ? a : d === "left" ? -a : 0, dy: d === "down" ? a : d === "up" ? -a : 0 });
        break;
      }
      case "type_text":
        await sleep(150);
        await invoke("type_text", { text: String(args.text ?? "") });
        if (args.submit) {
          await sleep(120);
          await invoke("key_combo", { keys: ["enter"] });
        }
        break;
      case "navigate_current_tab":
        await invoke("key_combo", { keys: ["cmd", "l"] });
        await sleep(250);
        await invoke("type_text", { text: String(args.query_or_url ?? "") });
        await sleep(150);
        await invoke("key_combo", { keys: ["enter"] });
        break;
      case "press_keys":
        await invoke("key_combo", { keys: args.keys ?? [] });
        break;
      case "open_app":
        await invoke("open_app", { name: String(args.name) });
        break;
      case "open_url":
        await invoke("open_url", { url: String(args.url) });
        break;
      case "system_gesture":
        send("gesture", { name: String(args.kind).replace("_", " ") });
        await invoke("system_gesture", { kind: args.kind });
        break;
      case "open_settings_pane": {
        const id = SETTINGS[String(args.pane).toLowerCase().replace(/[\s-]+/g, "_")];
        await invoke("open_path", { target: id ? `x-apple.systempreferences:${id}` : "x-apple.systempreferences:" });
        if (!id) return { ok: true, note: "Unknown pane; opened System Settings home. Use click_element in its sidebar." };
        break;
      }
      case "find_files": {
        const files = await invoke<string[]>("find_files", { query: String(args.query ?? "") });
        return { ok: true, results: files, note: files.length ? "Pick the best match and call open_file." : "Nothing found; try a shorter or different name." };
      }
      case "open_file":
        await invoke("open_path", { target: String(args.path), reveal: !!args.reveal });
        break;
      case "set_hands_free":
        host.setHandsFree(!!args.enabled);
        host.emote(args.enabled ? "cool" : "happy", 2500);
        return { ok: true, handsFree: !!args.enabled };
      case "mascot_emote":
        host.emote(args.emotion as Mood, 3000);
        return { ok: true };
      default:
        return { error: `unknown tool ${name}` };
    }
    await sleep(350);
    host.pushFrame();
    return focused ? { ok: true, keys_sent_to_app: focused } : { ok: true };
  } catch (e) {
    host.emote("error", 2000);
    return { error: String(e) };
  } finally {
    if (!quiet) {
      host.setBusy(false);
      clearTimeout(hideTimer);
      hideTimer = window.setTimeout(() => {
        ghost.active = false;
        send("ghost", { x: 0, y: 0, visible: false });
      }, 1600);
    }
  }
}
