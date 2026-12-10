import { memo, useEffect, useRef, useState } from "react";
import type { Mood } from "../lib/bus";

/**
 * Mewbit v2 — original design: a chubby kitten in an oversized violet hoodie whose hood has
 * felt cat ears; the face is a glossy little LED screen inside the hood; it hugs a tiny laptop
 * and has a USB-cable tail that wags. Reacts to cursor speed (energy), moods, voice, your face.
 */
export interface FaceMirror {
  blinkL: number;
  blinkR: number;
  jaw: number;
  brow: number;
}

export interface MascotProps {
  mood: Mood;
  lookX: number;
  lookY: number;
  mouth: number;
  mouthRound: number;
  swing?: number;
  /** 0..1 cursor speed — makes Mewbit excited / dizzy */
  energy?: number;
  mirror?: FaceMirror | null;
  listeningLed?: boolean;
  size?: number;
}

const MINT = "#8dffd6";
const GREEN = "#39ff88";
const PINK = "#ff9be6";

function useBlink(enabled: boolean) {
  const [closed, setClosed] = useState(false);
  useEffect(() => {
    if (!enabled) return;
    let t: number;
    const loop = () => {
      t = window.setTimeout(() => {
        setClosed(true);
        window.setTimeout(() => {
          setClosed(false);
          if (Math.random() < 0.3) {
            window.setTimeout(() => setClosed(true), 140);
            window.setTimeout(() => setClosed(false), 230);
          }
        }, 110);
        loop();
      }, 1600 + Math.random() * 3800);
    };
    loop();
    return () => clearTimeout(t);
  }, [enabled]);
  return closed;
}

function useTwitch() {
  const [tw, setTw] = useState<"l" | "r" | null>(null);
  useEffect(() => {
    let t: number;
    const loop = () => {
      t = window.setTimeout(() => {
        setTw(Math.random() < 0.5 ? "l" : "r");
        window.setTimeout(() => setTw(null), 200);
        loop();
      }, 2500 + Math.random() * 5000);
    };
    loop();
    return () => clearTimeout(t);
  }, []);
  return tw;
}

const heart = "M0,4 C-7,-2 -9,-8 -4.5,-9.5 C-2,-10.3 0,-8 0,-6 C0,-8 2,-10.3 4.5,-9.5 C9,-8 7,-2 0,4 Z";

type EyeKind = Mood | "excited";

function Eye({ side, kind, closed, mirrorBlink, big, color }: { side: "l" | "r"; kind: EyeKind; closed: boolean; mirrorBlink?: number; big: number; color: string }) {
  const s = { fill: "none", stroke: color, strokeWidth: 4.5, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };
  switch (kind) {
    case "happy":
    case "dance":
      return <path d="M-8,3 Q0,-8 8,3" {...s} />;
    case "excited":
      return side === "l" ? <path d="M-6,-6 L4,0 L-6,6" {...s} /> : <path d="M6,-6 L-4,0 L6,6" {...s} />;
    case "love":
      return <path d={heart} transform="scale(1.3)" fill={PINK} />;
    case "shocked":
      return <circle r={9} fill="none" stroke={color} strokeWidth={4} />;
    case "error":
      return (
        <g stroke="#ff7a9a" strokeWidth={4.5} strokeLinecap="round">
          <line x1={-6} y1={-6} x2={6} y2={6} />
          <line x1={6} y1={-6} x2={-6} y2={6} />
        </g>
      );
    case "sleepy":
      return <path d="M-8,1 Q0,5 8,1" {...s} />;
    case "hacking":
      return side === "l" ? (
        <path d="M-6,-7 L4,0 L-6,7" {...s} stroke={GREEN} />
      ) : (
        <rect x={-8} y={4} width={16} height={4.5} rx={2} fill={GREEN} style={{ animation: "caret 0.9s steps(1) infinite" }} />
      );
    default: {
      const b = mirrorBlink ?? (closed ? 1 : 0);
      if (b > 0.6) return <path d="M-8,1 Q0,4 8,1" {...s} />;
      const h = 20 * big * (1 - b * 0.8);
      const w = 15 * big;
      return (
        <g>
          <rect x={-w / 2} y={-h / 2} width={w} height={h} rx={w / 2} fill={color} />
          {/* sparkles */}
          {h > 8 && <circle cx={2.4 * big} cy={-h / 2 + 5} r={2.8 * big} fill="#0c0b14" opacity={0.9} />}
          {h > 8 && <circle cx={-2.6 * big} cy={h / 2 - 4.5} r={1.4 * big} fill="#0c0b14" opacity={0.75} />}
        </g>
      );
    }
  }
}

function Mouth({ mood, mouth, round, mirrorJaw, color }: { mood: Mood; mouth: number; round: number; mirrorJaw?: number; color: string }) {
  const open = Math.max(mouth, mirrorJaw ?? 0);
  if (open > 0.05) {
    const ry = 1.8 + open * 7;
    const rx = 5 + (1 - round) * 4 - round * 1;
    return (
      <g>
        <ellipse rx={rx} ry={ry} fill={color} />
        <ellipse rx={rx * 0.55} ry={ry * 0.4} cy={ry * 0.4} fill={PINK} opacity={0.9} />
      </g>
    );
  }
  const s = { fill: "none", stroke: color, strokeWidth: 3.5, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };
  switch (mood) {
    case "shocked":
      return <ellipse rx={3.5} ry={4.5} {...s} strokeWidth={3} />;
    case "error":
      return <path d="M-7,2 Q-3.5,-2 0,2 Q3.5,6 7,2" {...s} stroke="#ff7a9a" />;
    case "sleepy":
      return <ellipse rx={2.5} ry={2} fill={color} opacity={0.8} />;
    case "hacking":
      return <path d="M-4,0 L4,0" {...s} stroke={GREEN} />;
    case "happy":
    case "love":
    case "dance":
      return <path d="M-8,-2 Q0,9 8,-2 Z" fill={color} />;
    default:
      // kitty "w" mouth
      return <path d="M-7,-1 Q-3.5,4 0,-1 Q3.5,4 7,-1" {...s} />;
  }
}

function CodeRain({ color }: { color: string }) {
  const cols = [56, 68, 80, 92, 104, 116, 128, 140];
  return (
    <g opacity={0.22} fontFamily="JetBrains Mono, monospace" fontSize={8} fill={color}>
      {cols.map((x, i) => (
        <g key={x} style={{ animation: `rain ${1.4 + (i % 3) * 0.5}s linear infinite`, animationDelay: `${-i * 0.37}s`, transformBox: "fill-box" }}>
          {Array.from({ length: 24 }).map((_, j) => (
            <text key={j} x={x} y={j * 9}>
              {(i * 7 + j * 3) % 5 < 2 ? "1" : "0"}
            </text>
          ))}
        </g>
      ))}
    </g>
  );
}

function MascotImpl({ mood, lookX, lookY, mouth, mouthRound, swing = 0, energy = 0, mirror, listeningLed, size = 180 }: MascotProps) {
  const closed = useBlink(!mirror);
  const twitch = useTwitch();
  const uid = useRef(Math.random().toString(36).slice(2, 8)).current;
  const id = (n: string) => `${n}-${uid}`;

  const hacking = mood === "hacking";
  const talking = mouth > 0.05;
  const excited = energy > 0.65 && (mood === "idle" || mood === "talking");
  const eyeKind: EyeKind = excited ? "excited" : mood;
  const face = hacking ? GREEN : mood === "love" ? PINK : MINT;
  const ex = lookX * 8;
  const ey = lookY * 6;
  const perk = mood === "listening" ? -8 : talking ? Math.sin(Date.now() / 90) * 3 : 0;
  const big = mood === "listening" ? 1.15 : 1;
  const browLift = mirror ? -mirror.brow * 4 : 0;
  const blush = ["happy", "love", "dance"].includes(mood) || excited || talking;
  const wagDur = Math.max(0.25, 1.4 - energy * 1.2 - (talking ? 0.4 : 0));
  // paws type while hacking, wave when happy
  const pawAnim = hacking ? "type" : mood === "happy" || mood === "dance" ? "wave" : "";

  return (
    <svg
      viewBox="0 0 200 250"
      width={size}
      height={size * 1.25}
      style={{
        overflow: "visible",
        filter: hacking ? `drop-shadow(0 0 14px ${GREEN}88)` : "drop-shadow(0 10px 16px rgba(0,0,0,.4))",
        transition: "filter .3s",
      }}
    >
      <style>{`
        @keyframes wag-${uid} { 0%,100% { transform: rotate(-14deg) } 50% { transform: rotate(16deg) } }
        @keyframes type-${uid} { 0%,100% { transform: translateY(0) } 50% { transform: translateY(-4px) } }
        @keyframes wave-${uid} { 0%,100% { transform: rotate(0) } 50% { transform: rotate(-28deg) } }
        @keyframes breathe-${uid} { 0%,100% { transform: scale(1,1) } 50% { transform: scale(1.015,0.985) } }
        @keyframes rise-${uid} { 0% { transform: translate(0,0) scale(.6); opacity: 0 } 15% { opacity: 1 } 100% { transform: translate(var(--dx),-46px) scale(1.1); opacity: 0 } }
        @keyframes twinkle-${uid} { 0%,100% { transform: scale(.3) rotate(0); opacity: 0 } 50% { transform: scale(1) rotate(45deg); opacity: 1 } }
        @keyframes glint-${uid} { 0%, 80% { transform: translateX(-80px) } 100% { transform: translateX(120px) } }
      `}</style>
      <defs>
        <linearGradient id={id("hood")} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#7b5cd6" />
          <stop offset="1" stopColor="#4a3496" />
        </linearGradient>
        <linearGradient id={id("hoodDark")} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#3e2a7e" />
          <stop offset="1" stopColor="#2a1c5a" />
        </linearGradient>
        <radialGradient id={id("screen")} cx="0.35" cy="0.25" r="0.9">
          <stop offset="0" stopColor="#22203a" />
          <stop offset="0.6" stopColor="#0e0d1a" />
          <stop offset="1" stopColor="#06060c" />
        </radialGradient>
        <linearGradient id={id("laptop")} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#e9e7f2" />
          <stop offset="1" stopColor="#b4b0c8" />
        </linearGradient>
        <filter id={id("glow")} x="-50%" y="-50%" width="200%" height="200%">
          <feGaussianBlur stdDeviation="1.8" result="b1" />
          <feGaussianBlur stdDeviation="5" result="b2" />
          <feMerge>
            <feMergeNode in="b2" />
            <feMergeNode in="b1" />
            <feMergeNode in="SourceGraphic" />
          </feMerge>
        </filter>
        <filter id={id("soft")}>
          <feGaussianBlur stdDeviation="3" />
        </filter>
        <clipPath id={id("screenClip")}>
          <rect x={52} y={70} width={96} height={78} rx={30} />
        </clipPath>
      </defs>

      {/* floor shadow */}
      <ellipse cx={100} cy={246} rx={58} ry={6} fill="#000" opacity={0.25} filter={`url(#${id("soft")})`} />

      <g style={{ transformOrigin: "100px 246px", animation: `breathe-${uid} 3.4s ease-in-out infinite` }}>
      {/* USB-cable tail */}
      <g style={{ transformOrigin: "150px 220px", animation: `wag-${uid} ${wagDur}s ease-in-out infinite` }}>
        <path d="M150,220 C182,222 186,192 174,176 C166,165 176,152 186,150" fill="none" stroke="#3e2a7e" strokeWidth={7} strokeLinecap="round" />
        <rect x={181} y={138} width={12} height={14} rx={2.5} fill="#cfcbe0" stroke="#8d88a6" strokeWidth={1} transform="rotate(12 187 145)" />
        <rect x={183.5} y={133} width={7} height={6} rx={1} fill="#9a95b2" transform="rotate(12 187 145)" />
      </g>

      {/* body (hoodie) */}
      <path d="M42,246 Q36,182 100,176 Q164,182 158,246 Z" fill={`url(#${id("hood")})`} />
      <path d="M70,182 Q100,198 130,182" fill="none" stroke="#2a1c5a" strokeWidth={3} strokeLinecap="round" opacity={0.6} />
      <g transform="translate(130,208) rotate(-8)">
        <rect x={-11} y={-7} width={22} height={14} rx={4} fill="#2a1c5a" stroke={hacking ? GREEN : "#9d86ee"} strokeWidth={1.2} strokeDasharray="2 1.5" />
        <text x={0} y={3.5} textAnchor="middle" fontFamily="JetBrains Mono, monospace" fontWeight={700} fontSize={8.5} fill={hacking ? GREEN : MINT}>{"</>"}</text>
      </g>
      {/* drawstrings */}
      {[88, 112].map((x, i) => (
        <g key={x} style={{ transformOrigin: `${x}px 186px`, transform: `rotate(${swing * (i ? 1.1 : 0.9)}deg)` }}>
          <line x1={x} y1={186} x2={x} y2={204} stroke="#f4eefe" strokeWidth={2.2} strokeLinecap="round" />
          <circle cx={x} cy={206} r={2.6} fill={PINK} />
        </g>
      ))}

      <g style={{ transformOrigin: "100px 160px", transform: `translateY(${-mouth * 3}px) rotate(${lookX * 7}deg)`, transition: "transform .12s ease-out" }}>
      {/* hood with felt ears */}
      {(["l", "r"] as const).map((s) => {
        const flip = s === "r" ? -1 : 1;
        const rot = (twitch === s ? -12 : 0) + perk;
        return (
          <g key={s} transform={`translate(100,0) scale(${flip},1) translate(-100,0)`}>
            <g style={{ transformOrigin: "60px 62px", transform: `rotate(${rot}deg)`, transition: "transform .18s cubic-bezier(.3,1.6,.5,1)" }}>
              <path d="M34,78 Q30,30 46,18 Q60,22 86,50 Z" fill={`url(#${id("hood")})`} />
              <path d="M44,62 Q42,36 50,30 Q60,36 72,52 Z" fill="#ffb8ec" />
            </g>
          </g>
        );
      })}
      <ellipse cx={100} cy={110} rx={80} ry={72} fill={`url(#${id("hood")})`} />
      <path d="M48,84 Q62,48 100,42" fill="none" stroke="#fff" strokeWidth={5} strokeLinecap="round" opacity={0.16} />
      {/* hood rim */}
      <rect x={44} y={62} width={112} height={94} rx={40} fill={`url(#${id("hoodDark")})`} />
      <rect x={52} y={70} width={96} height={78} rx={30} fill="none" stroke={face} strokeWidth={1.2} opacity={hacking ? 0.7 : 0.18} style={{ transition: "opacity .3s" }} />

      {/* face screen */}
      <rect x={52} y={70} width={96} height={78} rx={30} fill={`url(#${id("screen")})`} />
      <g clipPath={`url(#${id("screenClip")})`}>
        {(hacking || mood === "thinking") && <CodeRain color={GREEN} />}
        {/* glare sweep + static reflection (parallax) */}
        <rect x={40} y={60} width={18} height={100} fill="#fff" opacity={0.07} transform="skewX(-20)" style={{ animation: `glint-${uid} 5s ease-in-out infinite` }} />
        <g transform={`translate(${-ex * 0.4},${-ey * 0.4})`}>
          <ellipse cx={76} cy={82} rx={18} ry={7} transform="rotate(-20 76 82)" fill="#fff" opacity={0.14} filter={`url(#${id("soft")})`} />
        </g>

        <g filter={`url(#${id("glow")})`}>
          {mood === "thinking" ? (
            <g fill={face}>
              {[-14, 0, 14].map((x, i) => (
                <circle key={x} cx={100 + x} cy={108} r={5} style={{ animation: `dotbounce 0.9s ease-in-out infinite`, animationDelay: `${i * 0.15}s`, transformBox: "fill-box" }} />
              ))}
            </g>
          ) : (
            <g transform={`translate(${ex},${ey})`}>
              <g transform={`translate(79,${103 + browLift})`}>
                <Eye side="l" kind={eyeKind} closed={closed} mirrorBlink={mirror?.blinkL} big={big} color={face} />
              </g>
              <g transform={`translate(121,${103 + browLift})`}>
                <Eye side="r" kind={eyeKind} closed={closed} mirrorBlink={mirror?.blinkR} big={big} color={face} />
              </g>
              <path d="M97.2,118.5 h5.6 q1.2,0 0.5,1.1 l-2.3,2.6 q-0.9,0.9 -1.8,0 l-2.3,-2.6 q-0.7,-1.1 0.3,-1.1 z" fill={PINK} />
              <g transform="translate(100,128)">
                <Mouth mood={mood} mouth={mouth} round={mouthRound} mirrorJaw={mirror?.jaw} color={face} />
              </g>
            </g>
          )}
        </g>
        {/* blush */}
        <g opacity={blush ? 0.85 : 0.4} style={{ transition: "opacity .3s" }} transform={`translate(${ex},${ey})`}>
          <ellipse cx={66} cy={120} rx={8} ry={4.5} fill={PINK} filter={`url(#${id("soft")})`} />
          <ellipse cx={134} cy={120} rx={8} ry={4.5} fill={PINK} filter={`url(#${id("soft")})`} />
          {/* whiskers */}
          <g stroke={face} strokeWidth={1.6} strokeLinecap="round" opacity={0.5}>
            <path d="M56,116 L46,113 M56,121 L46,122" />
            <path d="M144,116 L154,113 M144,121 L154,122" />
          </g>
        </g>
        {mood === "cool" && (
          <g transform={`translate(${ex},${ey})`}>
            <path d="M62,98 h30 l-3,13 q-1,4 -5,4 h-14 q-5,0 -6,-5 z M108,98 h30 l-1,12 q-1,5 -6,5 h-14 q-4,0 -5,-4 z" fill="#050508" stroke="#3a3a48" strokeWidth={1.5} />
            <path d="M92,100 h16" stroke="#3a3a48" strokeWidth={3} />
            <path d="M67,101 l8,0 l-6,7 z M113,101 l8,0 l-6,7 z" fill="#fff" opacity={0.4} />
          </g>
        )}
      </g>

      {/* tiny headset mic on the hood */}
      <path d="M46,128 Q44,150 62,156" fill="none" stroke="#cfcbe0" strokeWidth={3} strokeLinecap="round" />
      <circle cx={64} cy={157} r={4.5} fill="#1b1b24" stroke="#cfcbe0" strokeWidth={1.5} />
      <circle cx={64} cy={157} r={2} fill={listeningLed ? GREEN : "#334"} filter={listeningLed ? `url(#${id("glow")})` : undefined}>
        {listeningLed && <animate attributeName="opacity" values="1;0.35;1" dur="1s" repeatCount="indefinite" />}
      </circle>
      </g>

      {/* tiny laptop hugged in front */}
      <g transform="translate(100,214)">
        <path d="M-34,-22 h68 a4,4 0 0 1 4,4 v20 h-76 v-20 a4,4 0 0 1 4,-4 z" fill={`url(#${id("laptop")})`} />
        <rect x={-44} y={2} width={88} height={7} rx={3.5} fill="#d6d2e6" />
        {/* lid sticker: paw */}
        <g transform="translate(0,-9)" fill={hacking ? GREEN : PINK} filter={hacking ? `url(#${id("glow")})` : undefined}>
          <ellipse rx={4.5} ry={3.8} cy={1.5} />
          <circle cx={-5} cy={-4} r={1.8} />
          <circle cx={-1.7} cy={-6.3} r={1.8} />
          <circle cx={1.7} cy={-6.3} r={1.8} />
          <circle cx={5} cy={-4} r={1.8} />
        </g>
      </g>
      {/* paws on the laptop */}
      {[-1, 1].map((d, i) => (
        <g
          key={d}
          style={{
            transformOrigin: `${100 + d * 30}px 196px`,
            animation: pawAnim === "type" ? `type-${uid} .22s ease-in-out infinite` : pawAnim === "wave" && d === 1 ? `wave-${uid} .5s ease-in-out infinite` : undefined,
            animationDelay: `${i * 0.11}s`,
          }}
        >
          <ellipse cx={100 + d * 30} cy={196} rx={11} ry={8.5} fill="#7b5cd6" />
          <ellipse cx={100 + d * 30} cy={198} rx={5} ry={3.5} fill="#ffb8ec" />
        </g>
      ))}
      </g>

      {/* mood particles */}
      {mood === "love" &&
        [0, 1, 2].map((i) => (
          <path key={i} d={heart} fill={PINK} transform={`translate(${70 + i * 30},40)`}
            style={{ ["--dx" as any]: `${(i - 1) * 10}px`, animation: `rise-${uid} 1.8s ease-out infinite`, animationDelay: `${i * 0.55}s`, transformBox: "fill-box", opacity: 0 }} />
        ))}
      {(mood === "happy" || mood === "dance" || excited) &&
        [[30, 60], [172, 70], [40, 150], [165, 135]].map(([x, y], i) => (
          <path key={i} d="M0,-6 L1.5,-1.5 L6,0 L1.5,1.5 L0,6 L-1.5,1.5 L-6,0 L-1.5,-1.5 Z" fill={i % 2 ? MINT : "#fff3a8"} transform={`translate(${x},${y})`}
            style={{ animation: `twinkle-${uid} 1.2s ease-in-out infinite`, animationDelay: `${i * 0.3}s`, transformBox: "fill-box", transformOrigin: "center" }} />
        ))}
      {mood === "sleepy" &&
        [0, 1].map((i) => (
          <text key={i} x={150 + i * 8} y={50} fill={MINT} fontFamily="Space Grotesk, sans-serif" fontWeight={700} fontSize={14 + i * 4}
            style={{ ["--dx" as any]: "12px", animation: `rise-${uid} 2.4s ease-out infinite`, animationDelay: `${i * 1.2}s`, opacity: 0 }}>z</text>
        ))}
    </svg>
  );
}

export const Mascot = memo(MascotImpl);
