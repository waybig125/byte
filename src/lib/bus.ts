import { emit, listen, type UnlistenFn } from "@tauri-apps/api/event";

export type Mood =
  | "idle"
  | "listening"
  | "thinking"
  | "talking"
  | "hacking"
  | "happy"
  | "love"
  | "shocked"
  | "error"
  | "cool"
  | "sleepy"
  | "dance";

export interface Events {
  "cursor-pos": { x: number; y: number };
  "mascot-mood": { mood: Mood };
  mouth: { level: number; round: number };
  bubble: { text: string; who: "user" | "byte" | "sys" };
  ghost: { x: number; y: number; click?: "left" | "right" | "double"; visible?: boolean; label?: string };
  "face-expr": { active: boolean; blinkL: number; blinkR: number; jaw: number; brow: number; yaw: number; pitch: number };
  gesture: { name: string };
  "listening-led": { on: boolean };
  "toggle-agent": null;
  "toggle-handsfree": null;
}

/** True inside the Tauri webview; false in a plain browser (dev preview). */
export const IN_TAURI = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

// Browser fallback: BroadcastChannel links the panel tab and overlay tab; local listeners cover same-tab.
const chan = !IN_TAURI && typeof BroadcastChannel !== "undefined" ? new BroadcastChannel("byte-bus") : null;
const local = new EventTarget();
chan?.addEventListener("message", (e) => local.dispatchEvent(new CustomEvent(e.data.name, { detail: e.data.payload })));

export function send<K extends keyof Events>(name: K, payload: Events[K]) {
  if (IN_TAURI) return emit(name, payload).catch(() => {});
  chan?.postMessage({ name, payload });
  local.dispatchEvent(new CustomEvent(name, { detail: payload }));
  return Promise.resolve();
}

export function on<K extends keyof Events>(name: K, cb: (p: Events[K]) => void): Promise<UnlistenFn> {
  if (IN_TAURI) return listen<Events[K]>(name, (e) => cb(e.payload));
  const h = (e: Event) => cb((e as CustomEvent).detail);
  local.addEventListener(name, h);
  return Promise.resolve(() => local.removeEventListener(name, h));
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
