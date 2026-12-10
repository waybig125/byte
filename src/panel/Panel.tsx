import React, { useCallback, useEffect, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { AnimatePresence, motion } from "motion/react";
import { Mascot } from "../mascot/Mascot";
import { ByteAgent, type AgentStatus } from "../agent/gemini";
import { HandsFree } from "../handsfree/vision";
import { EXIT_EVENT } from "../handsfree/face";
import { on, send, type Mood } from "../lib/bus";

type Line = { who: "user" | "byte" | "sys"; text: string };

const STATUS_LABEL: Record<AgentStatus, string> = {
  off: "sleeping",
  connecting: "booting…",
  listening: "listening",
  thinking: "thinking",
  speaking: "talking",
};

/** Drag the panel window from any non-interactive spot in the header. */
function dragWindow(e: React.MouseEvent) {
  if (e.button !== 0 || (e.target as HTMLElement).closest("button,input,a")) return;
  if (!("__TAURI_INTERNALS__" in window)) return;
  e.preventDefault();
  getCurrentWindow().startDragging().catch(() => {});
}

export function Panel() {
  const [status, setStatus] = useState<AgentStatus>("off");
  const [lines, setLines] = useState<Line[]>([
    { who: "sys", text: "press ⌥Space or tap the orb to wake Byte" },
  ]);
  const [busy, setBusy] = useState(false);
  const [emote, setEmote] = useState<Mood | null>(null);
  const [handsFree, setHandsFreeState] = useState(false);
  const [hfLoading, setHfLoading] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [sens, setSens] = useState(1);
  const [mouth, setMouth] = useState({ level: 0, round: 0.5 });
  const [micLevel, setMicLevel] = useState(0);
  const [err, setErr] = useState<string | null>(null);
  const net = useNetwork();
  const [noiseFilter, setNoiseFilter] = useState(true);
  useEffect(() => {
    if (agentRef.current) agentRef.current.netState = net.state;
  }, [net.state]);
  const [health, setHealth] = useState({ micDead: false, slow: false, waitS: 0 });

  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const hfRef = useRef<HandsFree | null>(null);
  const emoteTimer = useRef<number>();
  const logRef = useRef<HTMLDivElement>(null);

  const push = useCallback((who: Line["who"], text: string) => {
    setLines((ls) => {
      const last = ls[ls.length - 1];
      if (last && last.who === who && who !== "sys") return [...ls.slice(0, -1), { who, text: last.text + text }];
      return [...ls.slice(-40), { who, text }];
    });
    send("bubble", { who, text });
  }, []);

  const doEmote = useCallback((m: Mood, ms = 2500) => {
    setEmote(m);
    clearTimeout(emoteTimer.current);
    emoteTimer.current = window.setTimeout(() => setEmote(null), ms);
  }, []);

  const showToast = useCallback((name: string) => {
    setToast(name);
    send("gesture", { name });
    setTimeout(() => setToast((t) => (t === name ? null : t)), 1400);
  }, []);

  const setHandsFree = useCallback(
    async (onOff: boolean) => {
      if (!videoRef.current || !canvasRef.current) return;
      hfRef.current ??= new HandsFree(videoRef.current, canvasRef.current, (name) => {
        showToast(name);
        if (name === EXIT_EVENT) setTimeout(() => setHandsFreeRef.current(false), 300);
      });
      if (onOff) {
        setHfLoading(true);
        try {
          hfRef.current.face.sensitivity = sens;
          await hfRef.current.start();
          setHandsFreeState(true);
          push("sys", "hands-free ON · wink to click · hand gestures · hold eyes closed 1.5s to exit");
        } catch (e) {
          setErr(`hands-free: ${String(e).split(";")[0].slice(0, 120)}`);
        } finally {
          setHfLoading(false);
        }
      } else {
        hfRef.current.stop();
        setHandsFreeState(false);
        send("face-expr", { active: false, blinkL: 0, blinkR: 0, jaw: 0, brow: 0, yaw: 0, pitch: 0 });
        push("sys", "hands-free OFF");
      }
    },
    [sens, showToast, push],
  );

  const agentRef = useRef<ByteAgent>();
  if (!agentRef.current) {
    agentRef.current = new ByteAgent({
      status: (s) => setStatus(s),
      transcript: (who, text) => push(who, text),
      setBusy,
      emote: (m, ms) => doEmote(m, ms),
      setHandsFree: (b) => setHandsFreeRef.current(b),
      pushFrame: () => agentRef.current?.pushFrame(),
      log: (l) => push("sys", l),
    });
  }
  const setHandsFreeRef = useRef(setHandsFree);
  setHandsFreeRef.current = setHandsFree;

  const toggleAgent = useCallback(async () => {
    const a = agentRef.current!;
    setErr(null);
    if (a.active) return a.stop();
    try {
      await a.start();
      doEmote("happy", 1500);
    } catch (e) {
      setErr(String((e as Error)?.message ?? e));
      a.stop();
      doEmote("error", 2000);
    }
  }, [doEmote]);

  // global shortcuts from Rust
  useEffect(() => {
    const u1 = on("toggle-agent", () => toggleAgent());
    const u2 = on("toggle-handsfree", () => setHandsFreeRef.current(!hfRef.current?.running));
    return () => {
      u1.then((f) => f());
      u2.then((f) => f());
    };
  }, [toggleAgent]);

  // mouth + mic level loop
  useEffect(() => {
    let raf = 0;
    let lastSent = -1;
    const loop = () => {
      const a = agentRef.current!;
      const m = a.speaker.mouth();
      if (Math.abs(m.level - lastSent) > 0.015 || (m.level === 0 && lastSent !== 0)) {
        lastSent = m.level < 0.02 ? 0 : m.level;
        const v = { level: lastSent, round: m.round };
        send("mouth", v);
        setMouth(v);
      }
      setMicLevel(a.mic.level);
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, []);

  // health checks: dead mic + slow responses
  useEffect(() => {
    const t = setInterval(() => {
      const a = agentRef.current!;
      const now = performance.now();
      const micDead = a.active && a.mic.lastChunkAt > 0 && now - a.mic.lastChunkAt > 2500;
      const waitMs = a.awaitingSince ? now - a.awaitingSince : 0;
      setHealth({ micDead, slow: waitMs > 8000, waitS: Math.round(waitMs / 1000) });
    }, 700);
    return () => clearInterval(t);
  }, []);

  // derived mascot mood → overlay
  const mood: Mood =
    emote ??
    (busy
      ? "hacking"
      : status === "thinking"
        ? "thinking"
        : status === "listening"
          ? "listening"
          : status === "connecting"
            ? "thinking"
            : handsFree
              ? "cool"
              : "idle");
  useEffect(() => {
    send("mascot-mood", { mood });
  }, [mood]);
  useEffect(() => {
    send("listening-led", { on: status === "listening" });
  }, [status]);

  useEffect(() => {
    logRef.current?.scrollTo({ top: 1e6, behavior: "smooth" });
  }, [lines]);

  useEffect(() => {
    if (hfRef.current) hfRef.current.face.sensitivity = sens;
  }, [sens]);

  const awake = status !== "off";
  const orbScale = 1 + Math.max(mouth.level, micLevel * 0.6) * 0.18;

  return (
    <div className="h-full flex flex-col text-[13px] max-w-[440px] mx-auto">
      {/* drag strip for the overlay title bar */}
      <div onMouseDown={dragWindow} className="h-7 shrink-0 cursor-grab" />

      {/* header (also draggable) */}
      <div onMouseDown={dragWindow} className="px-5 flex items-center gap-3 cursor-grab">
        <div className="w-11 h-11 -mt-1">
          <Mascot mood={mood} lookX={0.2} lookY={0.1} mouth={mouth.level} mouthRound={mouth.round} size={44} listeningLed={status === "listening"} />
        </div>
        <div className="flex-1">
          <div className="font-display font-bold text-[17px] tracking-tight leading-none">
            Byte<span className="text-pink">.</span>
          </div>
          <div className="font-mono text-[10.5px] text-mute mt-1">your tiny hacker cat</div>
        </div>
        <StatusPill status={status} busy={busy} />
      </div>

      {/* orb */}
      <div className="flex flex-col items-center pt-5 pb-3">
        <button
          onClick={toggleAgent}
          className="relative w-[108px] h-[108px] rounded-full outline-none cursor-pointer"
          style={{ transform: `scale(${orbScale})`, transition: "transform 60ms linear" }}
        >
          {awake && <span className="absolute inset-0 rounded-full border-2 border-pink/60" style={{ animation: "pulse-ring 1.6s ease-out infinite" }} />}
          <span
            className="absolute inset-0 rounded-full"
            style={{
              background: awake
                ? "radial-gradient(circle at 35% 30%, #ffd9f8 0%, #f7a8ee 25%, #b06ad8 60%, #2a1840 100%)"
                : "radial-gradient(circle at 35% 30%, #3a3550 0%, #1b1a28 60%, #0d0d14 100%)",
              boxShadow: awake ? "0 0 50px #b06ad877, inset 0 -8px 20px #0006" : "inset 0 -8px 20px #0008, 0 0 0 1px #2a2a3a",
            }}
          />
          <span className="absolute inset-0 flex items-center justify-center">
            <MicIcon on={awake} />
          </span>
        </button>
        <div className="font-mono text-[10.5px] text-mute mt-3">
          {awake ? "tap to sleep" : "tap to wake"} · <kbd className="text-pink">⌥ Space</kbd>
        </div>
        <HealthBar net={net} micLevel={micLevel} awake={awake} health={health} />
        <button
          onClick={() => {
            const m = agentRef.current!.mic;
            m.gateEnabled = !m.gateEnabled;
            setNoiseFilter(m.gateEnabled);
          }}
          className="mt-1.5 px-2 py-0.5 rounded-md border border-line font-mono text-[10px] text-mute hover:text-white cursor-pointer"
          title="Noise filter: blocks background noise. Turn off if Byte misses your words."
        >
          noise filter: <span style={{ color: noiseFilter ? "#39ff88" : "#8a8aa3" }}>{noiseFilter ? "on" : "off"}</span>
        </button>
        {err && <div className="mt-2 mx-5 px-3 py-1.5 rounded-lg bg-[#ff7a9a22] border border-[#ff7a9a55] text-[#ffb3c4] font-mono text-[10.5px] break-all">{err}</div>}
      </div>

      {/* transcript */}
      <div ref={logRef} className="mx-4 flex-1 min-h-[90px] overflow-y-auto rounded-2xl bg-glass/70 border border-line p-3 space-y-1.5">
        {lines.map((l, i) => (
          <div
            key={i}
            className={
              l.who === "sys"
                ? "font-mono text-[10.5px] text-term/80"
                : l.who === "user"
                  ? "text-mute"
                  : "text-[#f4e9ff]"
            }
          >
            {l.who === "user" && <span className="font-mono text-[10px] text-mute/70 mr-1.5">you</span>}
            {l.who === "byte" && <span className="font-mono text-[10px] text-pink mr-1.5">byte</span>}
            {l.text}
          </div>
        ))}
      </div>

      {/* hands-free card */}
      <div className="m-4 rounded-2xl bg-glass/70 border border-line overflow-hidden">
        <div className="flex items-center gap-3 px-3.5 py-2.5">
          <div className="flex-1">
            <div className="font-semibold text-[13px]">Hands-free</div>
            <div className="font-mono text-[10px] text-mute">face + hands → cursor & gestures · <span className="text-pink">⌥⇧Space</span></div>
          </div>
          <Toggle on={handsFree} loading={hfLoading} onClick={() => setHandsFree(!handsFree)} />
        </div>
        <div className={`relative bg-black transition-all duration-300 ${handsFree || hfLoading ? "h-[150px]" : "h-0"}`}>
          <video ref={videoRef} playsInline muted className="absolute inset-0 w-full h-full object-cover -scale-x-100 opacity-70" />
          <canvas ref={canvasRef} className="absolute inset-0 w-full h-full object-cover -scale-x-100" />
          <AnimatePresence>
            {toast && (
              <motion.div
                key={toast}
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0 }}
                className="absolute left-2 top-2 px-2.5 py-1 rounded-full bg-black/70 border border-term/50 text-term font-mono text-[11px]"
              >
                {toast}
              </motion.div>
            )}
          </AnimatePresence>
          {hfLoading && <div className="absolute inset-0 flex items-center justify-center font-mono text-[11px] text-mute">loading vision models…</div>}
          {handsFree && (
            <button
              onClick={() => hfRef.current?.face.recenter()}
              className="absolute right-2 top-2 px-2 py-0.5 rounded-md bg-black/60 border border-line font-mono text-[10px] text-mute hover:text-white"
            >
              recenter
            </button>
          )}
        </div>
        {handsFree && (
          <div className="px-3.5 py-2.5 space-y-2">
            <div className="flex items-center gap-2 font-mono text-[10px] text-mute">
              sensitivity
              <input type="range" min={0.5} max={2} step={0.05} value={sens} onChange={(e) => setSens(Number(e.target.value))} className="flex-1 accent-[#f7a8ee]" />
            </div>
            <div className="flex flex-wrap gap-1">
              {["😉 L wink click", "😜 R wink right-click", "😌 eyes shut 1.5s = exit", "🖐 swipe ←→ desktops", "🖐 ↑ mission ctrl", "🖐 ↓ app exposé", "🖐 swipe again = close", "🤏 apps", "✋ spread desktop", "☝️ point", "👌 pinch click"].map(
                (c) => (
                  <span key={c} className="px-1.5 py-0.5 rounded-md bg-ink border border-line font-mono text-[9.5px] text-mute">
                    {c}
                  </span>
                ),
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function StatusPill({ status, busy }: { status: AgentStatus; busy: boolean }) {
  const label = busy ? "hacking" : STATUS_LABEL[status];
  const color = busy ? "#39ff88" : status === "off" ? "#8a8aa3" : status === "speaking" ? "#f7a8ee" : status === "listening" ? "#39ff88" : "#c9a6ff";
  return (
    <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-full border font-mono text-[10.5px]" style={{ borderColor: color + "55", color, background: color + "12" }}>
      <span className="w-1.5 h-1.5 rounded-full" style={{ background: color, boxShadow: status !== "off" ? `0 0 8px ${color}` : undefined }} />
      {label}
    </div>
  );
}

function Toggle({ on, loading, onClick }: { on: boolean; loading: boolean; onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      disabled={loading}
      className="relative w-11 h-6 rounded-full transition-colors cursor-pointer"
      style={{ background: on ? "linear-gradient(90deg,#b06ad8,#f7a8ee)" : "#262636" }}
    >
      <span className="absolute top-0.5 w-5 h-5 rounded-full bg-white shadow transition-all" style={{ left: on ? 22 : 2, opacity: loading ? 0.5 : 1 }} />
    </button>
  );
}

function MicIcon({ on }: { on: boolean }) {
  return (
    <svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke={on ? "#1a0f24" : "#8a8aa3"} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect x="9" y="2" width="6" height="12" rx="3" />
      <path d="M5 10v1a7 7 0 0 0 14 0v-1" />
      <path d="M12 18v4" />
    </svg>
  );
}

type Net = { state: "good" | "ok" | "weak" | "offline" | "checking"; ms: number };

/** Pings Google's API every 4s (and listens for online/offline) to grade the connection. */
function useNetwork(): Net {
  const [net, setNet] = useState<Net>({ state: "checking", ms: 0 });
  useEffect(() => {
    let alive = true;
    const samples: number[] = [];
    const ping = async () => {
      if (!navigator.onLine) return alive && setNet({ state: "offline", ms: 0 });
      const t0 = performance.now();
      try {
        const ctl = new AbortController();
        const to = setTimeout(() => ctl.abort(), 4000);
        await fetch("https://generativelanguage.googleapis.com/", { method: "HEAD", mode: "no-cors", cache: "no-store", signal: ctl.signal });
        clearTimeout(to);
        samples.push(performance.now() - t0);
        if (samples.length > 3) samples.shift();
        const ms = Math.round(samples.reduce((a, b) => a + b, 0) / samples.length);
        if (alive) setNet({ state: ms < 350 ? "good" : ms < 900 ? "ok" : "weak", ms });
      } catch {
        if (alive) setNet({ state: "offline", ms: 0 });
      }
    };
    ping();
    const t = setInterval(ping, 4000);
    const on = () => ping();
    window.addEventListener("online", on);
    window.addEventListener("offline", on);
    return () => {
      alive = false;
      clearInterval(t);
      window.removeEventListener("online", on);
      window.removeEventListener("offline", on);
    };
  }, []);
  return net;
}

function HealthBar({ net, micLevel, awake, health }: { net: Net; micLevel: number; awake: boolean; health: { micDead: boolean; slow: boolean; waitS: number } }) {
  const netColor = { good: "#39ff88", ok: "#ffd166", weak: "#ff9f43", offline: "#ff5c7a", checking: "#8a8aa3" }[net.state];
  const bars = net.state === "good" ? 3 : net.state === "ok" ? 2 : net.state === "weak" ? 1 : 0;
  const warn =
    net.state === "offline"
      ? "No internet — Byte can't hear you right now"
      : health.micDead
        ? "Mic stopped sending audio — tap the orb twice to restart it"
        : health.slow
          ? `Gemini is slow to reply (${health.waitS}s)${net.state === "weak" ? " — your internet is weak" : ""}`
          : net.state === "weak" && awake
            ? "Weak internet — replies may lag"
            : null;
  return (
    <div className="mt-3 flex flex-col items-center gap-1.5">
      <div className="flex items-center gap-3 font-mono text-[10px] text-mute">
        <span className="flex items-center gap-1.5" title="connection to Gemini">
          <span className="flex items-end gap-[2px] h-3">
            {[1, 2, 3].map((i) => (
              <span key={i} className="w-[3px] rounded-sm" style={{ height: 3 + i * 3, background: i <= bars ? netColor : "#2a2a3a" }} />
            ))}
          </span>
          <span style={{ color: netColor }}>{net.state === "checking" ? "…" : net.state}</span>
          {net.ms > 0 && <span>{net.ms}ms</span>}
        </span>
        <span className="w-px h-3 bg-line" />
        <span className="flex items-center gap-1.5" title="microphone input">
          mic
          <span className="flex items-center gap-[2px] h-3">
            {[0.08, 0.2, 0.35, 0.55, 0.75].map((th, i) => (
              <span
                key={i}
                className="w-[3px] rounded-sm"
                style={{ height: 4 + i * 2, background: awake && !health.micDead && micLevel > th ? "#f7a8ee" : "#2a2a3a" }}
              />
            ))}
          </span>
          <span style={{ color: !awake ? "#8a8aa3" : health.micDead ? "#ff5c7a" : "#f7a8ee" }}>{!awake ? "off" : health.micDead ? "dead" : "live"}</span>
        </span>
      </div>
      {warn && (
        <div className="mx-5 px-2.5 py-1 rounded-md bg-[#ff9f4318] border border-[#ff9f4355] text-[#ffc58a] font-mono text-[10px] text-center">{warn}</div>
      )}
    </div>
  );
}
