import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { Mascot, type FaceMirror } from "../mascot/Mascot";
import { IN_TAURI, on, send, type Mood } from "../lib/bus";

const SIZE = 132; // mascot width in px
const H = SIZE * 1.25;
const OFFSET = { x: 6, y: 2 }; // snuggle right next to the pointer

type Ghost = { x: number; y: number; visible: boolean; clickId: number; label?: string };

export function Overlay() {
  const [mood, setMood] = useState<Mood>("idle");
  const [mouth, setMouth] = useState({ level: 0, round: 0.5 });
  const [bubble, setBubble] = useState<{ text: string; who: string } | null>(null);
  const [mirror, setMirror] = useState<FaceMirror | null>(null);
  const [led, setLed] = useState(false);
  const [ghost, setGhost] = useState<Ghost>({ x: 0, y: 0, visible: false, clickId: 0 });
  const [sleepy, setSleepy] = useState(false);
  const [gestureFx, setGestureFx] = useState<string | null>(null);

  // Physics state lives in refs; a rAF loop writes transforms directly (no React re-render per frame).
  const wrap = useRef<HTMLDivElement>(null);
  const cursor = useRef({ x: window.innerWidth / 2, y: window.innerHeight / 2 });
  const ghostRef = useRef<Ghost>(ghost);
  ghostRef.current = ghost;
  const body = useRef({ x: window.innerWidth / 2, y: window.innerHeight / 2, vx: 0, vy: 0 });
  const [look, setLook] = useState({ x: 0, y: 0, swing: 0, energy: 0 });
  const lastMove = useRef(performance.now());

  useEffect(() => {
    const uns = [
      on("cursor-pos", (p) => {
        cursor.current = p;
        lastMove.current = performance.now();
      }),
      on("mascot-mood", (p) => setMood(p.mood)),
      on("mouth", (p) => setMouth(p)),
      on("listening-led", (p) => setLed(p.on)),
      on("face-expr", (p) => setMirror(p.active ? { blinkL: p.blinkL, blinkR: p.blinkR, jaw: p.jaw, brow: p.brow } : null)),
      on("ghost", (p) =>
        setGhost((g) => ({
          x: p.x,
          y: p.y,
          visible: p.visible ?? true,
          clickId: p.click ? g.clickId + 1 : g.clickId,
          label: p.label,
        })),
      ),
      on("gesture", (p) => {
        setGestureFx(p.name);
        setTimeout(() => setGestureFx(null), 1100);
      }),
    ];
    let bubbleTimer: number;
    uns.push(
      on("bubble", (p) => {
        setBubble((b) => (b && b.who === p.who && p.who !== "sys" ? { who: p.who, text: (b.text + p.text).slice(-160) } : p));
        clearTimeout(bubbleTimer);
        bubbleTimer = window.setTimeout(() => setBubble(null), 4500);
      }),
    );
    return () => uns.forEach((u) => u.then((f) => f()));
  }, []);

  // Browser preview: real mouse stands in for the Rust cursor poller; keys preview moods.
  useEffect(() => {
    if (IN_TAURI) return;
    const moods: Mood[] = ["idle", "listening", "thinking", "hacking", "happy", "love", "shocked", "error", "cool", "dance", "sleepy"];
    const mm = (e: MouseEvent) => send("cursor-pos", { x: e.clientX, y: e.clientY });
    let talkRaf = 0;
    const kd = (e: KeyboardEvent) => {
      const i = "1234567890-".indexOf(e.key);
      if (i >= 0) setMood(moods[i]);
      if (e.key === "t") {
        cancelAnimationFrame(talkRaf);
        const t0 = performance.now();
        send("bubble", { who: "byte", text: "Hiii! I'm Mewbit, your tiny hacker cat. Say “hey Mewbit” anytime — ⌥M opens my panel. nyaa~" });
        const loop = (now: number) => {
          const t = (now - t0) / 1000;
          const syll = Math.max(0, Math.sin(t * 13) * 0.6 + Math.sin(t * 5.3) * 0.4);
          setMouth({ level: t < 3.5 ? syll : 0, round: 0.5 + Math.sin(t * 3) * 0.5 });
          if (t < 3.5) talkRaf = requestAnimationFrame(loop);
        };
        talkRaf = requestAnimationFrame(loop);
      }
      if (e.key === "l") setLed((v) => !v);
      if (e.key === "g") {
        const x = 200 + Math.random() * (window.innerWidth - 400);
        const y = 150 + Math.random() * (window.innerHeight - 300);
        setMood("hacking");
        send("ghost", { x, y, visible: true });
        setTimeout(() => send("ghost", { x, y, visible: true, click: "left" }), 500);
        setTimeout(() => {
          send("ghost", { x: 0, y: 0, visible: false });
          setMood("happy");
        }, 1800);
      }
      if (e.key === "w") send("gesture", { name: "⇢ space right" });
      if (e.key === "m") {
        // mirror demo: wink left
        send("face-expr", { active: true, blinkL: 1, blinkR: 0, jaw: 0, brow: 0.6, yaw: 0, pitch: 0 });
        setTimeout(() => send("face-expr", { active: false, blinkL: 0, blinkR: 0, jaw: 0, brow: 0, yaw: 0, pitch: 0 }), 900);
      }
    };
    window.addEventListener("mousemove", mm);
    window.addEventListener("keydown", kd);
    return () => {
      window.removeEventListener("mousemove", mm);
      window.removeEventListener("keydown", kd);
    };
  }, []);

  // Physics loop: spring-follow the target (cursor or ghost cursor), lean + squash into velocity.
  useEffect(() => {
    let raf = 0;
    let prev = performance.now();
    let lastLook = { x: 0, y: 0, swing: 0, energy: 0 };
    const tick = (now: number) => {
      const dt = Math.min(0.05, (now - prev) / 1000);
      prev = now;
      const g = ghostRef.current;
      const target = g.visible ? g : cursor.current;
      const W = window.innerWidth;
      const Hh = window.innerHeight;
      // flip to the left/top side near screen edges
      let tx = target.x + OFFSET.x;
      let ty = target.y + OFFSET.y;
      if (tx + SIZE > W - 8) tx = target.x - OFFSET.x - SIZE;
      if (ty + H > Hh - 8) ty = target.y - OFFSET.y - H;
      const b = body.current;
      const k = g.visible ? 160 : 70; // stiffer when chasing the ghost cursor
      const c = g.visible ? 20 : 13;
      const ax = k * (tx - b.x) - c * b.vx;
      const ay = k * (ty - b.y) - c * b.vy;
      b.vx += ax * dt;
      b.vy += ay * dt;
      b.x += b.vx * dt;
      b.y += b.vy * dt;

      const speed = Math.hypot(b.vx, b.vy);
      const lean = Math.max(-16, Math.min(16, b.vx * 0.018));
      const stretch = Math.min(0.12, speed / 9000);
      const bob = Math.sin(now / 480) * 4;
      if (wrap.current) {
        wrap.current.style.transform = `translate3d(${b.x}px, ${b.y + bob}px, 0) rotate(${lean}deg) scale(${1 - stretch * 0.5}, ${1 + stretch})`;
      }

      // eyes look at the pointer (or ghost) from the head center
      const hx = b.x + SIZE / 2;
      const hy = b.y + H * 0.47;
      const dx = target.x - hx;
      const dy = target.y - hy;
      const d = Math.hypot(dx, dy) || 1;
      const f = Math.min(1, d / 260);
      const energy = Math.min(1, speed / 2200);
      const nl = { x: (dx / d) * f, y: (dy / d) * f, swing: Math.max(-35, Math.min(35, -b.vx * 0.05)), energy };
      if (Math.abs(nl.x - lastLook.x) + Math.abs(nl.y - lastLook.y) + Math.abs(nl.swing - lastLook.swing) * 0.02 + Math.abs(nl.energy - lastLook.energy) > 0.02) {
        lastLook = nl;
        setLook(nl);
      }

      setSleepy(now - lastMove.current > 60000);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);

  const talking = mouth.level > 0.04;
  const effMood: Mood = sleepy && mood === "idle" ? "sleepy" : mood === "idle" && talking ? "talking" : mood;

  return (
    <div style={{ position: "fixed", inset: 0, pointerEvents: "none" }}>
      {!IN_TAURI && (
        <div style={{ position: "absolute", left: 16, bottom: 16, font: "500 12px JetBrains Mono", color: "#8a8aa3", lineHeight: 1.6 }}>
          preview keys · 1 idle 2 listen 3 think 4 hack 5 happy 6 love 7 shock 8 error 9 cool 0 dance - sleepy
          <br />t talk · g ghost-cursor click · l mic led · m face-mirror wink · w gesture toast
        </div>
      )}
      {/* AI takeover: glowing screen edge */}
      <AnimatePresence>
        {ghost.visible && (
          <motion.div
            key="edge"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            style={{
              position: "absolute",
              inset: 0,
              borderRadius: 12,
              boxShadow: "inset 0 0 0 3px #b06ad8aa, inset 0 0 60px #7b5cd666",
              animation: "edgepulse 1.6s ease-in-out infinite",
            }}
          />
        )}
      </AnimatePresence>
      {/* ghost cursor */}
      <AnimatePresence>
        {ghost.visible && (
          <motion.div
            key="ghost"
            initial={{ opacity: 0, scale: 0.4 }}
            animate={{ opacity: 1, scale: 1, x: ghost.x, y: ghost.y }}
            exit={{ opacity: 0, scale: 0.4 }}
            transition={{ x: { type: "tween", ease: [0.65, 0, 0.35, 1], duration: 0.45 }, y: { type: "tween", ease: [0.65, 0, 0.35, 1], duration: 0.45 } }}
            style={{ position: "absolute", left: 0, top: 0 }}
          >
            <GhostCursor clickId={ghost.clickId} label={ghost.label} />
          </motion.div>
        )}
      </AnimatePresence>

      {/* mascot */}
      <div ref={wrap} style={{ position: "absolute", left: 0, top: 0, width: SIZE, willChange: "transform", transformOrigin: "50% 100%" }}>
        <div style={{ animation: effMood === "dance" ? "dotbounce .35s ease-in-out infinite" : undefined }}>
          <Mascot
            mood={effMood}
            lookX={look.x}
            lookY={look.y}
            swing={look.swing}
            energy={look.energy}
            mouth={mouth.level}
            mouthRound={mouth.round}
            mirror={mirror}
            listeningLed={led}
            size={SIZE}
          />
        </div>
        {effMood === "sleepy" && (
          <div style={{ position: "absolute", right: 8, top: 4, font: "800 18px JetBrains Mono", color: "#f7a8ee", animation: "floatz 2s ease-out infinite" }}>z</div>
        )}

        {/* speech bubble */}
        <AnimatePresence>
          {bubble && bubble.text.trim() && (
            <motion.div
              key="bubble"
              initial={{ opacity: 0, y: 8, scale: 0.9 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 8, scale: 0.9 }}
              style={{
                position: "absolute",
                bottom: "100%",
                left: "50%",
                translateX: "-50%",
                marginBottom: 6,
                maxWidth: 280,
                width: "max-content",
                padding: "8px 12px",
                borderRadius: 14,
                background: bubble.who === "user" ? "rgba(20,20,31,.92)" : "linear-gradient(135deg,#2a1838f0,#14141ff0)",
                border: `1px solid ${bubble.who === "user" ? "#3a3a50" : bubble.who === "sys" ? "#39ff8866" : "#f7a8ee66"}`,
                color: bubble.who === "user" ? "#b9b9cc" : "#fff",
                font: "500 13px/1.35 'Space Grotesk', system-ui",
                boxShadow: "0 8px 24px rgba(0,0,0,.35)",
              }}
            >
              {bubble.who === "sys" ? <span style={{ fontFamily: "JetBrains Mono", color: "#39ff88" }}>{bubble.text}</span> : bubble.text}
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {/* gesture flash */}
      <AnimatePresence>
        {gestureFx && (
          <motion.div
            key={gestureFx}
            initial={{ opacity: 0, scale: 0.8 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 1.1 }}
            style={{
              position: "absolute",
              top: 40,
              left: "50%",
              translateX: "-50%",
              padding: "10px 18px",
              borderRadius: 999,
              background: "rgba(14,14,22,.9)",
              border: "1px solid #39ff8877",
              color: "#39ff88",
              font: "700 15px JetBrains Mono",
              boxShadow: "0 0 30px #39ff8833",
            }}
          >
            {gestureFx}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

function GhostCursor({ clickId, label }: { clickId: number; label?: string }) {
  return (
    <div style={{ position: "relative" }}>
    <svg width={64} height={64} viewBox="-20 -20 64 64" style={{ overflow: "visible", transform: "translate(-20px,-20px)" }}>
      <defs>
        <linearGradient id="gc" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#ffd3f7" />
          <stop offset="1" stopColor="#b06ad8" />
        </linearGradient>
        <filter id="gcg" x="-100%" y="-100%" width="300%" height="300%">
          <feGaussianBlur stdDeviation="3" result="b" />
          <feMerge>
            <feMergeNode in="b" />
            <feMergeNode in="SourceGraphic" />
          </feMerge>
        </filter>
      </defs>
      {clickId > 0 && (
        <circle key={clickId} r={4} fill="none" stroke="#f7a8ee" strokeWidth={3} style={{ animation: "ripple .55s ease-out forwards" }} />
      )}
      <path d="M0,0 L0,22 L6,16.5 L10.5,26 L14.5,24 L10,15 L18,15 Z" fill="url(#gc)" stroke="#fff" strokeWidth={1.6} strokeLinejoin="round" filter="url(#gcg)" />
      {/* tiny paw badge */}
      <g transform="translate(22,24)" fill="#fff">
        <circle r={3.6} />
        <circle cx={-4} cy={-4.5} r={1.6} />
        <circle cx={0} cy={-6} r={1.6} />
        <circle cx={4} cy={-4.5} r={1.6} />
      </g>
    </svg>
      {label && (
        <div
          style={{
            position: "absolute",
            left: 26,
            top: 30,
            whiteSpace: "nowrap",
            padding: "4px 9px 4px 7px",
            borderRadius: 999,
            background: "linear-gradient(135deg,#7b5cd6,#b06ad8)",
            color: "#fff",
            font: "700 11px JetBrains Mono, monospace",
            boxShadow: "0 4px 14px #7b5cd666, 0 0 0 1.5px #ffffff55",
            display: "flex",
            alignItems: "center",
            gap: 5,
          }}
        >
          <span style={{ width: 6, height: 6, borderRadius: 9, background: "#8dffd6", boxShadow: "0 0 8px #8dffd6", animation: "caret 1s steps(1) infinite" }} />
          BYTE · {label}
        </div>
      )}
    </div>
  );
}
