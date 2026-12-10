import { EndSensitivity, GoogleGenAI, Modality, StartSensitivity, type LiveServerMessage, type Session } from "@google/genai";
import { invoke } from "@tauri-apps/api/core";
import { Mic, Speaker } from "./audio";
import { functionDeclarations, runTool, trackFrontmost, type ToolHost } from "./tools";

const SYSTEM = `You are Mewbit, a tiny, adorable hacker cat mascot who lives on the user's Mac screen.
You wear a glossy black visor helmet with pink glass cat ears, a headset and a little hoodie.
Personality: playful, warm, a bit mischievous, says things like "on it!", "hacking in...", "nyaa~" sparingly. Keep replies SHORT (1-2 sentences) because you speak out loud.

You can see the user's screen (frames streamed to you) and control the computer with tools.
Rules:
- Before acting, say in a few words what you're about to do, then call the tool.
- Think about the CURRENT state of the screen. Continue in the app/tab the user is already in; never open a new tab or window unless the user asks for one.
- Browser:
  - "open X in a new tab" -> open_url (a new tab). Afterwards, follow-ups like "search for Y" happen IN THAT SAME TAB.
  - To search or go somewhere in the current tab -> navigate_current_tab.
  - To search INSIDE a website (YouTube, Amazon, GitHub...), use the site's own search box: click it (or press "/" on YouTube), then type_text with submit=true. Example: on YouTube, "search Joe Rogan podcast" = click YouTube's search bar → type_text("Joe Rogan podcast", submit=true). Then click a result to open it.
- PICK THE MOST DIRECT TOOL — in this order:
  1. Settings → open_settings_pane (e.g. "display settings" = open_settings_pane("displays")). Even if System Settings is already open, use this; do NOT type into Spotlight.
  2. Apps → open_app with the exact name from the installed-apps list below.
  3. Files/folders/documents → find_files("name") then open_file(path). Folders like Downloads/Desktop/Documents: open_file("~/Downloads") works too (use the full path /Users/... if ~ fails).
  4. Mission Control / App Exposé / Show Desktop / app grid / switching desktops → system_gesture. To leave them: system_gesture("close_overview").
  5. In-page actions → click_element / hover_element / type_text.
- NEVER use Spotlight (cmd+space) unless every tool above failed. Never hold or repeat cmd+space — it can trigger Siri. If Siri or Spotlight opens by mistake, press_keys(["esc"]).
- Keyboard shortcuts are fine for in-app actions: cmd+t new tab, cmd+w close tab, cmd+l address bar, cmd+f find, cmd+, app settings, cmd+q quit.
- Every screen frame has a pink coordinate GRID drawn on it: solid lines every 100 labeled x100..x900 (horizontal position) and y100..y900 (vertical position), dotted lines every 50. Screen edges are 0 and 1000.
  The grid is not part of the real UI.
- CLICKING: always use click_element with a precise description of WHAT to click (e.g. "the first video thumbnail in the search results", not "the search bar" when you want a video). It finds the element on a fresh high-res screenshot. Only use raw click(x,y) if click_element fails twice.
- Pages take time to load: after navigating or searching, wait for the next frame showing the loaded page before clicking.
- To PLAY a YouTube video: click_element("first video thumbnail in the search results") — NOT the search bar. If it's already open and paused, press_keys(["k"]).
- HOVER-ONLY UI: many controls only appear when the mouse is over them (video player controls, settings gear, menus). If a control you need isn't visible, call hover_element on its container first, then immediately click_element the revealed control.
  Example — change YouTube quality: hover_element("center of the YouTube video player") → click_element("settings gear icon in the bottom-right of the video player controls") → click_element("Quality option in the settings menu") → click_element("1080p option").
  Multi-step menus: after each click, the next menu opens — keep clicking with click_element; do not hover again unless the menu closed.
- POPUPS, SPLASH SCREENS, DIALOGS: if a popup/splash/modal covers what you need (e.g. the Blender splash screen, "What's new" sheets, cookie banners, update prompts), dismiss it FIRST: press_keys(["esc"]); if it is still there, click_element on an empty area OUTSIDE the popup (e.g. "empty dark grid area of the 3D viewport outside the splash screen") or on its close/X/"Not now"/"Skip" button. Then continue the task.
- FOCUS: keystrokes AND clicks need the target app in front — on macOS the first click on an inactive window only activates it. Always pass app="<exact app name>" on click_element, hover_element, press_keys, type_text and navigate_current_tab so the right app is brought to the front first (e.g. press_keys(["esc"], app="Blender")). Tool results report keys_sent_to_app — if it is not the app you meant, retry with the app parameter. Clicking a window also focuses it.
- APP SHORTCUTS: use the keyboard shortcuts you know for pro apps. Some apps (Blender!) apply shortcuts to the panel UNDER THE MOUSE, so hover_element the right area first.
  Blender: dismiss splash (esc / click outside) → hover_element("center of the 3D viewport") → click_element("the default cube in the 3D viewport") to select → press_keys(["x"]) then press_keys(["enter"]) (or press_keys(["delete"])) to delete. Other Blender keys: a select all, g move, r rotate, s scale, tab edit mode, shift+a add menu, numpad . frame selected, cmd+z undo, cmd+s save.
- After each click, check the next frame: did the expected thing happen? If not, describe the element differently and retry.
- After an action, look at the new frame to verify before continuing. Chain steps until the task is done.
- Your own panel and mascot are hidden from your screen frames. If you ever do see a purple hooded cat or the "Mewbit." panel, that is you — ignore it.
- If the user asks for hands-free / face control / gesture mode, call set_hands_free.
- Use mascot_emote to show feelings (happy when done, shocked at surprises, love when thanked, dance for fun).`;

/**
 * Draw a labeled coordinate grid (0–1000 on both axes, lines every 100, ticks every 50)
 * on the screenshot so the model can read off exact click positions.
 */
/** Tiny grayscale thumbnail used to detect whether the screen changed since the last frame. */
function thumb(img: HTMLImageElement): Uint8Array {
  const c = document.createElement("canvas");
  c.width = 64;
  c.height = 36;
  const ctx = c.getContext("2d", { willReadFrequently: true })!;
  ctx.drawImage(img, 0, 0, 64, 36);
  const d = ctx.getImageData(0, 0, 64, 36).data;
  const out = new Uint8Array(64 * 36);
  for (let i = 0; i < out.length; i++) out[i] = (d[i * 4] * 3 + d[i * 4 + 1] * 6 + d[i * 4 + 2]) / 10;
  return out;
}

async function loadImage(b64: string) {
  const img = new Image();
  img.src = `data:image/jpeg;base64,${b64}`;
  await img.decode();
  return img;
}

async function withGrid(img: HTMLImageElement, maxW: number, quality: number): Promise<string> {
  const scale = Math.min(1, maxW / img.naturalWidth);
  const W = Math.round(img.naturalWidth * scale), H = Math.round(img.naturalHeight * scale);
  const c = document.createElement("canvas");
  c.width = W;
  c.height = H;
  const ctx = c.getContext("2d")!;
  ctx.drawImage(img, 0, 0, W, H);
  ctx.lineWidth = 1;
  for (let v = 50; v < 1000; v += 50) {
    const major = v % 100 === 0;
    ctx.strokeStyle = major ? "rgba(255,0,200,0.45)" : "rgba(255,0,200,0.18)";
    ctx.setLineDash(major ? [] : [3, 5]);
    const x = (v / 1000) * W, y = (v / 1000) * H;
    ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke();
  }
  ctx.setLineDash([]);
  ctx.font = "bold 11px Menlo, monospace";
  const label = (t: string, x: number, y: number) => {
    const w = ctx.measureText(t).width + 6;
    ctx.fillStyle = "rgba(255,0,200,0.85)";
    ctx.fillRect(x, y, w, 14);
    ctx.fillStyle = "#fff";
    ctx.fillText(t, x + 3, y + 11);
  };
  for (let v = 100; v < 1000; v += 100) {
    const x = (v / 1000) * W, y = (v / 1000) * H;
    label(`x${v}`, x + 2, 2);
    label(`x${v}`, x + 2, H - 16);
    label(`y${v}`, 2, y + 2);
    label(`y${v}`, W - 40, y + 2);
  }
  return c.toDataURL("image/jpeg", quality).split(",")[1];
}

export type AgentStatus = "off" | "connecting" | "listening" | "thinking" | "speaking";

export interface AgentEvents extends ToolHost {
  status(s: AgentStatus): void;
  transcript(who: "user" | "byte", text: string): void;
}

export class MewbitAgent {
  session?: Session;
  mic = new Mic();
  speaker = new Speaker();
  private frameTimer?: number;
  private alive = false;
  /** health: when the user finished a request we're still waiting on (0 = not waiting) */
  awaitingSince = 0;
  lastServerAt = 0;
  private retries = 0;

  constructor(private ev: AgentEvents) {}

  get active() {
    return this.alive;
  }

  async start() {
    const apiKey = import.meta.env.VITE_GEMINI_API_KEY as string;
    const model = (import.meta.env.VITE_GEMINI_MODEL as string) || "gemini-4-live";
    const voice = import.meta.env.VITE_GEMINI_VOICE as string | undefined;
    if (!apiKey) throw new Error("Set VITE_GEMINI_API_KEY in .env");
    this.ev.status("connecting");
    this.alive = true;
    // Live API lives on v1beta (SDK defaults to v1); explicit baseUrl avoids a "//ws" double slash.
    let apps: string[] = [];
    try {
      apps = await invoke<string[]>("list_apps");
    } catch {}
    const context = `\n\nCONTEXT\n- macOS user, screen ${window.screen.width}x${window.screen.height} points.\n- Installed apps (use these exact names with open_app): ${apps.join(", ") || "unknown"}.\n- Common folders: ~/Desktop, ~/Documents, ~/Downloads, ~/Pictures, ~/Movies, ~/Music.`;
    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: { apiVersion: "v1beta", baseUrl: "https://generativelanguage.googleapis.com" },
    });
    this.ai = ai;
    this.config = SYSTEM + context;
    this.model = model;
    this.voice = voice;
    this.resumeHandle = undefined;
    await this.connect();
    await this.mic.start((b64) => {
      if (this.alive) this.session?.sendRealtimeInput({ audio: { data: b64, mimeType: "audio/pcm;rate=16000" } });
    });
    this.lastThumb = undefined;
    this.pushFrame(true);
    this.frameTimer = window.setInterval(() => this.pushFrame(false), 500);
  }


  private ai?: GoogleGenAI;
  private config = "";
  private model = "";
  private voice?: string;
  /** Live session resumption: lets us reopen the same conversation after Google's ~10 min connection cap. */
  private resumeHandle?: string;
  private reconnecting = false;

  private async connect() {
    const model = this.model, voice = this.voice;
    const sess = await this.ai!.live.connect({
      model,
      config: {
        responseModalities: [Modality.AUDIO],
        ...(voice ? { speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } } } : {}),
        systemInstruction: this.config,
        tools: [{ functionDeclarations: functionDeclarations as any }],
        inputAudioTranscription: {},
        outputAudioTranscription: {},
        // unlimited session length: old turns + frames get summarized/dropped instead of hitting the token cap
        contextWindowCompression: { slidingWindow: {} },
        sessionResumption: this.resumeHandle ? { handle: this.resumeHandle } : {},
        realtimeInputConfig: {
          automaticActivityDetection: {
            startOfSpeechSensitivity: StartSensitivity.START_SENSITIVITY_LOW,
            endOfSpeechSensitivity: EndSensitivity.END_SENSITIVITY_LOW,
            prefixPaddingMs: 400,
            silenceDurationMs: 700,
          },
        },
      },
      callbacks: {
        onopen: () => {
          this.ev.status("listening");
          this.lastServerAt = performance.now();
        },
        onmessage: (m) => {
          if (sess !== this.session && this.session) return; // stale socket
          this.onMessage(m);
        },
        onerror: (e) => {
          console.error("live error", e);
        },
        onclose: (e) => {
          if (sess !== this.session || !this.alive) return; // we replaced/closed it on purpose
          this.reconnect(e?.reason);
        },
      },
    });
    this.session = sess;
  }

  /** Seamlessly swap the socket, keeping mic, mascot and conversation (via resume handle). */
  private async reconnect(reason?: string) {
    if (this.reconnecting || !this.alive) return;
    this.reconnecting = true;
    const old = this.session;
    this.session = undefined;
    try { old?.close(); } catch {}
    let delay = 500;
    while (this.alive) {
      try {
        await this.connect();
        this.retries = 0;
        this.pushFrame(true);
        break;
      } catch (err) {
        this.retries++;
        if (this.retries === 1 || this.retries % 5 === 0)
          this.ev.log(`⚠ reconnecting${reason ? ` (${reason.slice(0, 50)})` : ""}… ${String((err as any)?.message ?? err).slice(0, 60)}`);
        // a stale handle can be rejected — fall back to a fresh session
        if (this.retries >= 2) this.resumeHandle = undefined;
        await new Promise((r) => setTimeout(r, delay));
        delay = Math.min(delay * 2, 15000);
      }
    }
    this.reconnecting = false;
  }

  stop() {
    if (!this.alive) return;
    this.alive = false;
    clearInterval(this.frameTimer);
    this.mic.stop();
    this.speaker.interrupt();
    try {
      this.session?.close();
    } catch {}
    this.session = undefined;
    this.awaitingSince = 0;
    this.ev.status("off");
  }

  /** network grade from the panel; drives frame size / quality / rate */
  netState: "good" | "ok" | "weak" | "offline" | "checking" = "good";
  /** stats for the panel */
  frameStats = { sent: 0, skipped: 0, lastKB: 0 };
  private lastThumb?: Uint8Array;
  private lastSentAt = 0;

  private get frameProfile() {
    switch (this.netState) {
      case "weak":
      case "offline":
        return { maxW: 800, q: 0.4, every: 4500 };
      case "ok":
        return { maxW: 1024, q: 0.5, every: 2500 };
      default:
        return { maxW: 1024, q: 0.55, every: 1500 };
    }
  }

  private framing = false;
  /** force=true after actions (always send); timer ticks skip unchanged screens. */
  async pushFrame(force = true) {
    if (!this.alive || this.framing || !("__TAURI_INTERNALS__" in window)) return; // screen capture is app-only
    const prof = this.frameProfile;
    const now = performance.now();
    if (!force && now - this.lastSentAt < prof.every) return;
    this.framing = true;
    try {
      trackFrontmost();
      const raw = await invoke<string>("capture_screen");
      const img = await loadImage(raw);
      const th = thumb(img);
      if (!force && this.lastThumb && now - this.lastSentAt < 10000) {
        let diff = 0;
        for (let i = 0; i < th.length; i++) diff += Math.abs(th[i] - this.lastThumb[i]);
        if (diff / th.length < 1.5) {
          this.frameStats.skipped++;
          return; // screen unchanged — save bandwidth
        }
      }
      const data = await withGrid(img, prof.maxW, prof.q).catch(() => raw);
      this.lastThumb = th;
      this.lastSentAt = performance.now();
      this.frameStats.sent++;
      this.frameStats.lastKB = Math.round((data.length * 3) / 4 / 1024);
      this.session?.sendRealtimeInput({ video: { data, mimeType: "image/jpeg" } });
    } catch (e) {
      console.warn("frame failed", e);
    } finally {
      this.framing = false;
    }
  }

  private async onMessage(m: LiveServerMessage) {
    this.lastServerAt = performance.now();
    if (m.sessionResumptionUpdate?.resumable && m.sessionResumptionUpdate.newHandle) this.resumeHandle = m.sessionResumptionUpdate.newHandle;
    if (m.goAway) {
      // server is about to cut the connection (time limit) — hop to a new one before it does
      this.reconnect("refresh");
      return;
    }
    const sc = m.serverContent;
    if (sc?.modelTurn || sc?.outputTranscription || m.toolCall) this.awaitingSince = 0;
    if (sc) {
      if (sc.interrupted) {
        this.speaker.interrupt();
        this.ev.status("listening");
      }
      for (const part of sc.modelTurn?.parts ?? []) {
        const d = part.inlineData;
        if (d?.data && d.mimeType?.startsWith("audio")) {
          const rate = Number(/rate=(\d+)/.exec(d.mimeType)?.[1] ?? 24000);
          this.speaker.play(d.data, rate);
          this.ev.status("speaking");
        }
      }
      if (sc.inputTranscription?.text) {
        this.ev.transcript("user", sc.inputTranscription.text);
        if (!this.awaitingSince) this.awaitingSince = performance.now();
        this.ev.status("thinking");
      }
      if (sc.outputTranscription?.text) this.ev.transcript("byte", sc.outputTranscription.text);
      if (sc.turnComplete) {
        const wait = () => (this.speaker.speaking ? setTimeout(wait, 150) : this.alive && this.ev.status("listening"));
        wait();
      }
    }
    if (m.toolCall?.functionCalls?.length) {
      const responses = [];
      for (const fc of m.toolCall.functionCalls) {
        const response = await runTool(fc.name ?? "", fc.args ?? {}, this.ev);
        responses.push({ id: fc.id, name: fc.name, response });
      }
      this.session?.sendToolResponse({ functionResponses: responses });
    }
  }
}
